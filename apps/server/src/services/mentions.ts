/**
 * Whom a text mentions, and whom somebody may mention.
 *
 * This is always asked of the accounts, groups and rules as they are now. A
 * person who may not read the page is not offered, not named and not told.
 */
import {
  can,
  err,
  forbidden,
  isHiddenByRestriction,
  type AppError,
  type Principal,
  type RestrictionMap,
  mentionedHandles,
  mentionedUserIds,
  normalizePath,
  ok,
  type Result,
  unauthorized,
} from '@kawaii-wiki/core'
import type { AdminRepository } from '../repositories/admin.ts'
import type { PageReadRepository, PageRecord } from '../repositories/pages.ts'
import type { AuthzService } from './authz.ts'
import type { PageAccessService, PageVisibility } from './page-access.ts'
import { isUserActive } from './users.ts'

export interface MentionedUserView {
  readonly id: string
  readonly name: string
}

export interface MentionedPageView {
  readonly path: string
  readonly title: string
}

export interface MentionSuggestions {
  readonly users: MentionedUserView[]
  readonly pages: MentionedPageView[]
}

export interface MentionedPeople {
  /** Everybody the text means. */
  readonly ids: string[]
  /** Those who may be named to its readers. An account found by its address is not. */
  readonly named: MentionedUserView[]
}

export interface MentionDirectory {
  /** Whom a comment on the page means. */
  peopleIn(body: string, page: PageVisibility): Promise<MentionedPeople>
  /** Of these accounts, the active ones that may read the page. */
  readersAmong(ids: Iterable<string>, page: PageVisibility): Promise<string[]>
  /** Of these accounts, the ones that restrictions as they once were did not keep from the path. */
  admittedAmong(ids: Iterable<string>, path: string, restrictions: RestrictionMap | undefined): string[]
  /** Of these, the ones that may read its comments, too. */
  commentReadersAmong(ids: Iterable<string>, page: PageVisibility): Promise<string[]>
}

export interface MentionService {
  directory(): Promise<MentionDirectory>
  /** For somebody who writes at `path`, which need not have a page yet. */
  suggest(principal: Principal | null, request: MentionRequest): Promise<Result<MentionSuggestions, AppError>>
}

export interface MentionRequest {
  readonly path: string
  readonly query: string
  /** A comment reaches only people who may read the page now. The text of a draft is for its later readers. */
  readonly inComment: boolean
}

export interface MentionServiceOptions {
  readonly users: Pick<AdminRepository, 'listUsers' | 'listGroupMemberships'>
  readonly authz: Pick<AuthzService, 'principalsForUsers'>
  readonly access: Pick<PageAccessService, 'canSee' | 'canReadPath' | 'canReadComments' | 'readExact' | 'visible'>
  readonly pages: Pick<PageReadRepository, 'listActiveSummaries'>
}

const MAX_SUGGESTIONS = 8

/** `Ana Silva` is typed as `@ana.silva` or `@anasilva`. */
const handlesOf = (name: string): string[] => {
  const lower = name.toLowerCase()
  return [lower.replace(/\s+/g, '.'), lower.replace(/\s+/g, '')]
}

/** How a person is written after `@`. Some accounts have an address for a name, and that stays private. */
export const handleOf = (name: string): string | null => (name.includes('@') ? null : handlesOf(name)[0] ?? null)

const matching = <T>(items: readonly T[], query: string, textsOf: (item: T) => readonly string[]): T[] => {
  const rank = (item: T): number => {
    const texts = textsOf(item).map((text) => text.normalize('NFKC').toLowerCase())
    return texts.some((text) => text.startsWith(query)) ? 0 : texts.some((text) => text.includes(query)) ? 1 : 2
  }
  return items.map((item) => ({ item, rank: rank(item) }))
    .filter((entry) => entry.rank < 2)
    .sort((a, b) => a.rank - b.rank || textsOf(a.item)[0]!.localeCompare(textsOf(b.item)[0]!))
    .map(({ item }) => item)
}

export const createMentionService = ({ users, authz, access, pages }: MentionServiceOptions): MentionService => {
  const load = async () => {
    const [accounts, memberships] = await Promise.all([users.listUsers(), users.listGroupMemberships()])
    const active = accounts.filter(isUserActive)
    const principals = new Map((await authz.principalsForUsers(active, memberships)).map((principal) => [principal.id, principal]))
    return { active, principals }
  }

  const canSeeComments = async (principal: Principal, page: PageVisibility): Promise<boolean> =>
    await access.canSee(principal, page) && await access.canReadComments(principal, page.path)

  const directory = async (): Promise<MentionDirectory> => {
    const { active, principals } = await load()
    const among = (allows: typeof access.canSee): MentionDirectory['readersAmong'] => async (ids, page) => {
      const known = [...new Set(ids)].filter((id) => principals.has(id))
      const allowed = await Promise.all(known.map((id) => allows(principals.get(id)!, page)))
      return known.filter((_, index) => allowed[index])
    }
    const commentReadersAmong = among(canSeeComments)
    /** A typed name counts only when it means one reader of the comments. */
    const onlyReader = async (accounts: typeof active, page: PageVisibility): Promise<string | null> => {
      const readers = await commentReadersAmong(accounts.map(({ id }) => id), page)
      return readers.length === 1 ? readers[0]! : null
    }
    return {
      readersAmong: among(access.canSee),
      admittedAmong: (ids, path, restrictions) => [...ids].filter((id) => {
        const principal = principals.get(id)
        return principal !== undefined && !isHiddenByRestriction(principal, path, { ...principal.policy!, restrictions })
      }),
      commentReadersAmong,
      async peopleIn(body, page) {
        const named = new Set(await commentReadersAmong(mentionedUserIds(body), page))
        const unnamed = new Set<string>()
        for (const handle of mentionedHandles(body)) {
          const byName = active.filter(({ name }) => handlesOf(name).includes(handle))
          const reader = await onlyReader(byName, page)
          if (reader) named.add(reader)
          if (byName.length) continue
          const byAddress = await onlyReader(active.filter(({ email }) => email.split('@')[0]?.toLowerCase() === handle), page)
          if (byAddress) unnamed.add(byAddress)
        }
        return {
          ids: [...new Set([...named, ...unnamed])],
          named: active.filter(({ id }) => named.has(id)).map(({ id, name }) => ({ id, name })),
        }
      },
    }
  }

  /** Whether they write there: a comment, or the page itself. */
  const requireWriter = async (principal: Principal, path: string): Promise<Result<PageRecord | null, AppError>> => {
    const at = { path }
    const page = await access.readExact(principal, path)
    if (!page.ok) return can(principal, 'page:create', at) ? ok(null) : page
    return can(principal, 'comment:write', at) || can(principal, 'page:update', at) ? page : err(forbidden())
  }

  return {
    directory,

    async suggest(principal, request) {
      if (!principal) return err(unauthorized())
      const path = normalizePath(request.path)
      const allowed = await requireWriter(principal, path)
      if (!allowed.ok) return allowed
      const page = allowed.value
      const query = request.query.normalize('NFKC').trim().toLowerCase()
      if (!query) return ok({ users: [], pages: [] })

      const { active, principals } = await load()
      const people = matching(active, query, ({ name }) => [name, ...handlesOf(name), ...name.split(/\s+/)])
      const readers = await Promise.all(people.map(({ id }) => request.inComment && page
        ? canSeeComments(principals.get(id)!, page)
        : access.canReadPath(principals.get(id)!, path)))
      const found = matching(await pages.listActiveSummaries(), query, ({ title, path: at }) => [title, at, ...at.split('/')])
      return ok({
        users: people.filter((_, index) => readers[index]).slice(0, MAX_SUGGESTIONS).map(({ id, name }) => ({ id, name })),
        pages: (await access.visible(principal, found)).slice(0, MAX_SUGGESTIONS).map(({ path: at, title }) => ({ path: at, title })),
      })
    },
  }
}
