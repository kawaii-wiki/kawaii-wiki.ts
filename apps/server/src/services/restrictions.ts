/**
 * Restrictions on pages: who may see and change them, and why somebody gets in.
 *
 * This service changes what `can()` in core decides from. It takes no decision
 * about a page itself.
 */
import {
  type AccessBasis,
  type AppError,
  type PageRestriction,
  type PermissionPolicy,
  type Principal,
  type RestrictionScope,
  type Result,
  type SpaceMember,
  type SpaceRole,
  type SpaceSubjectType,
  accessBasis,
  can,
  canOnSite,
  canRestrict,
  conflict,
  err,
  forbidden,
  isHidden,
  isHiddenBySpace,
  isPersonalPath,
  isRestrictionScope,
  isSpaceRole,
  isSpaceSubjectType,
  mayRestrictScope,
  normalizePath,
  notFound,
  ok,
  parseRestrictionMembers,
  restrictionMapOf,
  restrictionsAt,
  spaceKeyOf,
  spaceRoleAt,
  unauthorized,
  validationError,
} from '@kawaii-wiki/core'
import type { AdminRepository } from '../repositories/admin.ts'
import type { AuthzRepository } from '../repositories/authz.ts'
import {
  coversPath,
  isAtOrBelow,
  restrictionRecord,
  restrictionsNeededAt,
  type PageRestrictionRecord,
  type PageRestrictionRepository,
} from '../repositories/page-restrictions.ts'
import type { AuthzService } from './authz.ts'
import type { PageAccessService } from './page-access.ts'
import type { PageService } from './pages.ts'
import type { PageShareService } from './shares.ts'
import { isUserActive } from './users.ts'

export interface RestrictionMemberView {
  readonly subjectType: SpaceSubjectType
  readonly subjectId: string | null
  readonly role: SpaceRole
  /** Null for a person or group that no longer exists, and for everyone. */
  readonly name: string | null
  /** False for a person whose account is deactivated or gone, and for a group that is gone. */
  readonly active: boolean
}

export interface RestrictionView {
  readonly path: string
  /** What stands at this path itself. The members only for those who may change them. */
  readonly restriction: { readonly scope: RestrictionScope; readonly members: RestrictionMemberView[] | null } | null
  /** The restrictions of pages above that hold here, outermost first. */
  readonly inherited: ReadonlyArray<{ readonly path: string; readonly title: string | null; readonly members: RestrictionMemberView[] | null }>
  readonly canManage: boolean
}

export interface RestrictionInput {
  readonly scope: string
  readonly members: ReadonlyArray<{ readonly subjectType: string; readonly subjectId?: string | null; readonly role: string }>
}

/** What a change to the restriction of a path would do, before anybody makes it. */
export interface RestrictionImpact {
  /** What the person who asks would lose at this path. */
  readonly lockout: { readonly read: boolean; readonly edit: boolean; readonly manage: boolean }
  /** How many active people lose or win something at this path. */
  readonly loseReading: number
  readonly loseEditing: number
  readonly gainReading: number
  readonly gainEditing: number
  /** Public links that would end. */
  readonly endsLinks: number
  /** Whether visitors who are not signed in can read the page, as it is and with the change. */
  readonly publicBefore: boolean
  readonly publicAfter: boolean
}

export interface AccessCheckActions {
  readonly read: boolean
  readonly update: boolean
  readonly delete: boolean
  readonly move: boolean
  readonly comment: boolean
  readonly upload: boolean
  readonly restrict: boolean
}

/** Why somebody gets to do what at a path, for those who look after the access. */
export interface AccessCheck {
  readonly path: string
  /** Null for visitors who are not signed in. */
  readonly person: { readonly id: string; readonly name: string; readonly active: boolean } | null
  readonly basis: AccessBasis | null
  readonly actions: AccessCheckActions
  /** The paths of the public links that open this page to anybody who has them. */
  readonly publicLinks: string[]
}

export interface RestrictionSubjectView {
  readonly subjectType: SpaceSubjectType
  readonly subjectId: string | null
  readonly name: string
}

/** A restriction as a backup holds it. */
export interface RestrictionBackup {
  readonly path: string
  readonly scope: RestrictionScope
  readonly members: readonly SpaceMember[]
}

export interface RestrictionService {
  view(principal: Principal | null, path: string): Promise<Result<RestrictionView, AppError>>
  preview(principal: Principal | null, path: string, input: RestrictionInput | null): Promise<Result<RestrictionImpact, AppError>>
  /** Without `confirm`, a change that takes something away from the person who makes it is refused. */
  set(principal: Principal | null, path: string, input: RestrictionInput, confirm?: boolean): Promise<Result<RestrictionView, AppError>>
  remove(principal: Principal | null, path: string, confirm?: boolean): Promise<Result<RestrictionView, AppError>>
  /** People and groups that a restriction can name. */
  candidates(principal: Principal | null, path: string): Promise<Result<RestrictionSubjectView[], AppError>>
  /** `userId` null asks about visitors who are not signed in. */
  explain(principal: Principal | null, path: string, userId: string | null): Promise<Result<AccessCheck, AppError>>
  /**
   * Put at `toPath` what holds at `fromPath`, for a page that is about to appear there again without
   * having been moved by the wiki, such as a file that Git has renamed.
   */
  keep(fromPath: string, toPath: string): Promise<void>
  /** What stands at exactly this path, for an import that sets restrictions by its source. */
  standingAt(path: string): Promise<PageRestrictionRecord[]>
  /** Everything that holds at this path, from above too. */
  holdingAt(path: string): Promise<PageRestrictionRecord[]>
  /**
   * Put these in the place of what stands at the path. Only for an import: it
   * decides by its source, only tightens, and takes back what it set itself.
   */
  place(path: string, restrictions: readonly PageRestrictionRecord[]): Promise<void>
  /** Whether a page or a version of one is left where a restriction of this scope at this path holds. */
  isInUse(path: string, scope: RestrictionScope, exceptPageId?: string): Promise<boolean>
  /** The restrictions on the paths that `includes` names. */
  backup(includes: (path: string) => boolean): Promise<RestrictionBackup[]>
  /**
   * Restore from a backup, before the pages, so that none of them is ever open. A person or group
   * that does not exist here is left out and named in the answer; the restriction stays either way.
   */
  restoreBackup(restrictions: readonly RestrictionBackup[], actorId: string | null): Promise<{ readonly restored: number; readonly skippedMembers: string[] }>
}

export interface RestrictionServiceOptions {
  readonly repository: PageRestrictionRepository
  readonly users: Pick<AdminRepository, 'listUsers' | 'listGroupMemberships'>
  readonly groups: Pick<AuthzRepository, 'listGroups'>
  readonly authz: Pick<AuthzService, 'policy' | 'accessChanged' | 'principalsForUsers'>
  readonly pages: Pick<PageService, 'findAny' | 'list'>
  readonly access: Pick<PageAccessService, 'canSee' | 'requireRead' | 'visible'>
  readonly shares: Pick<PageShareService, 'linksOpening' | 'activeLinkPaths'>
  /** A private wiki lets no visitor read, whatever its rules say. */
  readonly privateWiki: () => boolean
}

export const MAX_RESTRICTION_MEMBERS = 100
/** Anonymous readers. No restriction lets them in. */
const GUEST_GROUP = 'guests'

const memberKeys = (members: readonly SpaceMember[]): string =>
  members.map(({ subjectType, subjectId, role }) => `${subjectType}:${subjectId}:${role}`).sort().join('\n')

/** The policy with another restriction at one path, or none. */
const withRestriction = (policy: PermissionPolicy, path: string, restriction: PageRestriction | null): PermissionPolicy => ({
  ...policy,
  restrictions: restrictionMapOf([
    ...[...policy.restrictions?.values() ?? []].flat().filter((other) => other.path !== path),
    ...(restriction ? [restriction] : []),
  ]),
})

export const createRestrictionService = ({
  repository, users, groups, authz, pages, access, shares, privateWiki,
}: RestrictionServiceOptions): RestrictionService => {
  const directory = async () => {
    const [accounts, groupRows] = await Promise.all([users.listUsers(), groups.listGroups()])
    return {
      accounts: new Map(accounts.map((account) => [account.id, account])),
      groups: new Map(groupRows.filter(({ key }) => key !== GUEST_GROUP).map(({ key, name }) => [key, name])),
    }
  }

  const memberViews = async (restrictions: readonly PageRestriction[]): Promise<RestrictionMemberView[]> => {
    const known = await directory()
    return restrictions.flatMap(({ members }) => members).map(({ subjectType, subjectId, role }) => {
      const account = subjectType === 'user' ? known.accounts.get(subjectId ?? '') : undefined
      const group = subjectType === 'group' ? known.groups.get(subjectId ?? '') : undefined
      return {
        subjectType,
        subjectId,
        role,
        name: account?.name ?? group ?? null,
        active: subjectType === 'everyone' || group !== undefined || isUserActive(account),
      }
    })
  }

  /** The policy of the principal with the restrictions of now, which a change in the same request may have made. */
  const policyFor = async (principal: Principal): Promise<PermissionPolicy> => {
    const { spaces, restrictions } = await authz.policy()
    return { ...principal.policy, spaces, restrictions }
  }

  const missing = (path: string): AppError => notFound(`No page at "${path}"`)

  /** There is something at or below the path that this person can see, or a restriction on it already. */
  const hasContent = async (principal: Principal, path: string): Promise<boolean> =>
    (await access.visible(principal, (await pages.list()).filter((page) => isAtOrBelow(page.path, path)))).length > 0

  const requireRestrict = async (
    principal: Principal | null,
    path: string,
    scope: RestrictionScope,
  ): Promise<Result<{ principal: Principal; policy: PermissionPolicy }, AppError>> => {
    if (!principal) return err(unauthorized())
    if (!path) return err(validationError('A path is required', 'path'))
    const policy = await policyFor(principal)
    if (isHidden(principal, path, policy)) return err(missing(path))
    if (isPersonalPath(path)) return err(conflict('A personal space has no restrictions'))
    if (!canRestrict(principal, path, policy)) return err(forbidden('You do not have permission to change who can open this page'))
    if (!policy.restrictions?.has(path) && !await hasContent(principal, path)) return err(missing(path))
    if (!mayRestrictScope(principal, path, scope, policy)) {
      return err(forbidden('Only people who manage the space can restrict all of it'))
    }
    return ok({ principal, policy })
  }

  const cleanMembers = async (input: RestrictionInput['members']): Promise<Result<SpaceMember[], AppError>> => {
    const known = await directory()
    const members = new Map<string, SpaceMember>()
    for (const { subjectType, subjectId, role } of input) {
      if (!isSpaceSubjectType(subjectType)) return err(validationError('Unknown member type', 'subjectType'))
      if (!isSpaceRole(role)) return err(validationError('Unknown role', 'role'))
      if (subjectType === 'everyone' && role === 'full') return err(validationError('Everyone can have the editor role at most', 'role'))
      const id = subjectType === 'everyone' ? null : subjectId ?? ''
      if (subjectType === 'user' && !known.accounts.has(id ?? '')) return err(validationError('Unknown person or group', 'subjectId'))
      if (subjectType === 'group' && !known.groups.has(id ?? '')) return err(validationError('Unknown person or group', 'subjectId'))
      members.set(`${subjectType}:${id}`, { subjectType, subjectId: id, role })
    }
    if (!members.size) return err(validationError('A restriction needs at least one person or group', 'members'))
    if (members.size > MAX_RESTRICTION_MEMBERS) return err(validationError('A restriction can name 100 people and groups at most', 'members'))
    return ok([...members.values()])
  }

  const cleanRestriction = async (path: string, input: RestrictionInput): Promise<Result<PageRestriction, AppError>> => {
    if (!isRestrictionScope(input.scope)) return err(validationError('Unknown restriction scope', 'scope'))
    const members = await cleanMembers(input.members)
    return members.ok ? ok({ path, scope: input.scope, members: members.value }) : members
  }

  const impactOf = async (
    principal: Principal,
    path: string,
    before: PermissionPolicy,
    restriction: PageRestriction | null,
  ): Promise<RestrictionImpact> => {
    const after = withRestriction(before, path, restriction)
    const lost = (now: boolean, then: boolean): boolean => now && !then
    const people = await authz.principalsForUsers((await users.listUsers()).filter(isUserActive), await users.listGroupMemberships())
    const count = (action: 'page:read' | 'page:update', wins: boolean): number => people.filter((person) =>
      can(person, action, { path }, { ...person.policy, restrictions: before.restrictions }) !== wins
      && can(person, action, { path }, { ...person.policy, restrictions: after.restrictions }) === wins).length
    const linkPaths = restriction ? await shares.activeLinkPaths() : []
    const site = await authz.policy()
    const openToVisitors = (policy: PermissionPolicy): boolean => !privateWiki() && can(null, 'page:read', { path }, policy)
    return {
      lockout: {
        read: lost(can(principal, 'page:read', { path }, before), can(principal, 'page:read', { path }, after)),
        edit: lost(can(principal, 'page:update', { path }, before), can(principal, 'page:update', { path }, after)),
        manage: lost(canRestrict(principal, path, before), canRestrict(principal, path, after)),
      },
      loseReading: count('page:read', false),
      loseEditing: count('page:update', false),
      gainReading: count('page:read', true),
      gainEditing: count('page:update', true),
      // A link that this person must not know of is not counted for them.
      endsLinks: linkPaths.filter((link) => restriction && coversPath(restriction, link) && !isHidden(principal, link, before)).length,
      publicBefore: openToVisitors(site),
      publicAfter: openToVisitors(withRestriction(site, path, restriction)),
    }
  }

  const view = async (principal: Principal, path: string): Promise<RestrictionView> => {
    const policy = await policyFor(principal)
    const canManage = canRestrict(principal, path, policy)
    const own = policy.restrictions?.get(path) ?? []
    const above = restrictionsAt(path, policy.restrictions).filter((restriction) => restriction.path !== path)
    const inherited = await Promise.all([...Map.groupBy(above, (restriction) => restriction.path)].map(async ([at, restrictions]) => {
      const page = await pages.findAny(at)
      return {
        path: at,
        title: page && await access.canSee(principal, page) ? page.title : null,
        members: canManage ? await memberViews(restrictions) : null,
      }
    }))
    return {
      path,
      // After a move more than one can stand at a path. All of them hold, and a change replaces them.
      restriction: own.length
        ? { scope: own.some(({ scope }) => scope === 'subtree') ? 'subtree' : 'page', members: canManage ? await memberViews(own) : null }
        : null,
      inherited,
      canManage,
    }
  }

  const requireReadable = async (principal: Principal | null, raw: string): Promise<Result<{ principal: Principal; path: string }, AppError>> => {
    if (!principal) return err(unauthorized())
    const path = normalizePath(raw)
    const allowed = await access.requireRead(principal, path)
    if (!allowed.ok) return allowed
    const page = await pages.findAny(path)
    // A path without a page answers like a hidden one, unless a restriction was left there.
    const isThere = page
      ? await access.canSee(principal, page)
      : (await authz.policy()).restrictions?.has(path) === true
    return isThere ? ok({ principal, path }) : err(missing(path))
  }

  const actionsOf = (principal: Principal | null, path: string, policy: PermissionPolicy): AccessCheckActions => ({
    read: can(principal, 'page:read', { path }, policy),
    update: can(principal, 'page:update', { path }, policy),
    delete: can(principal, 'page:delete', { path }, policy),
    move: can(principal, 'page:move', { path }, policy),
    comment: can(principal, 'comment:write', { path }, policy),
    upload: can(principal, 'asset:write', { path }, policy),
    restrict: canRestrict(principal, path, policy),
  })

  return {
    async view(principal, raw) {
      const found = await requireReadable(principal, raw)
      return found.ok ? ok(await view(found.value.principal, found.value.path)) : found
    },

    async preview(principal, raw, input) {
      const path = normalizePath(raw)
      const allowed = await requireRestrict(principal, path, input?.scope === 'subtree' ? 'subtree' : 'page')
      if (!allowed.ok) return allowed
      const restriction = input ? await cleanRestriction(path, input) : ok(null)
      if (!restriction.ok) return restriction
      return ok(await impactOf(allowed.value.principal, path, allowed.value.policy, restriction.value))
    },

    async set(principal, raw, input, confirm = false) {
      const path = normalizePath(raw)
      const allowed = await requireRestrict(principal, path, input.scope === 'subtree' ? 'subtree' : 'page')
      if (!allowed.ok) return allowed
      const { principal: actor, policy } = allowed.value
      const restriction = await cleanRestriction(path, input)
      if (!restriction.ok) return restriction
      if (!confirm) {
        const { lockout } = await impactOf(actor, path, policy, restriction.value)
        if (lockout.read || lockout.edit || lockout.manage) {
          return err(conflict('This change takes away some of your own access; confirm it to go on'))
        }
      }
      const now = Date.now()
      await repository.replace(path, restrictionRecord(restriction.value, actor.id, now), now)
      await authz.accessChanged()
      return ok(await view(actor, path))
    },

    async remove(principal, raw, confirm = false) {
      const path = normalizePath(raw)
      const allowed = await requireRestrict(principal, path, 'page')
      if (!allowed.ok) return allowed
      const { principal: actor, policy } = allowed.value
      const existing = policy.restrictions?.get(path)
      if (!existing) return err(notFound('This page has no restriction of its own'))
      // Taking away a restriction on a tree opens it again, which needs what setting one needs.
      if (existing.some(({ scope }) => scope === 'subtree')) {
        const tree = await requireRestrict(principal, path, 'subtree')
        if (!tree.ok) return tree
      }
      if (!confirm) {
        const { lockout } = await impactOf(actor, path, policy, null)
        if (lockout.read || lockout.edit || lockout.manage) {
          return err(conflict('This change takes away some of your own access; confirm it to go on'))
        }
      }
      await repository.replace(path, null, Date.now())
      await authz.accessChanged()
      return ok(await view(actor, path))
    },

    async candidates(principal, raw) {
      const allowed = await requireRestrict(principal, normalizePath(raw), 'page')
      if (!allowed.ok) return allowed
      const known = await directory()
      return ok([
        ...[...known.groups].map(([key, name]) => ({ subjectType: 'group' as const, subjectId: key, name })),
        ...[...known.accounts.values()].filter(isUserActive)
          .map(({ id, name }) => ({ subjectType: 'user' as const, subjectId: id, name })),
      ].sort((a, b) => a.name.localeCompare(b.name)))
    },

    async explain(principal, raw, userId) {
      if (!principal) return err(unauthorized())
      const path = normalizePath(raw)
      const policy = await policyFor(principal)
      if (isHiddenBySpace(principal, path, policy)) return err(missing(path))
      if (!canOnSite(principal, 'admin:access') && spaceRoleAt(principal, spaceKeyOf(path), policy) !== 'full') {
        return err(forbidden())
      }
      const publicLinks = await shares.linksOpening(path)
      if (userId === null) {
        const everyone = await authz.policy()
        return ok({ path, person: null, basis: null, actions: actionsOf(null, path, everyone), publicLinks })
      }
      const account = (await users.listUsers()).find(({ id }) => id === userId)
      if (!account) return err(notFound('User not found'))
      const [person] = await authz.principalsForUsers([account], await users.listGroupMemberships())
      const active = isUserActive(account)
      const none: AccessCheckActions = { read: false, update: false, delete: false, move: false, comment: false, upload: false, restrict: false }
      return ok({
        path,
        person: { id: account.id, name: account.name, active },
        basis: accessBasis(person!, path),
        actions: active ? actionsOf(person!, path, person!.policy!) : none,
        publicLinks,
      })
    },

    async keep(fromPath, toPath) {
      const from = normalizePath(fromPath)
      const to = normalizePath(toPath)
      const { restrictions } = await authz.policy()
      const needed = restrictionsNeededAt(restrictions, { from, to }, [{ from, to }])
      if (!needed.length) return
      const now = Date.now()
      await repository.insert(needed.map((restriction) => restrictionRecord(restriction, null, now)), now)
      await authz.accessChanged()
    },

    async standingAt(path) {
      return (await repository.list()).filter((restriction) => restriction.path === path)
    },

    async holdingAt(path) {
      return (await repository.list()).filter((restriction) => coversPath(restriction, path))
    },

    async place(path, restrictions) {
      await repository.replace(path, restrictions, Date.now())
      await authz.accessChanged()
    },

    async isInUse(path, scope, exceptPageId) {
      return await repository.isInUse(path, scope, exceptPageId)
    },

    async backup(includes) {
      return (await repository.list())
        .filter(({ path }) => includes(path))
        .map(({ path, scope, members }) => ({ path, scope, members: parseRestrictionMembers(members) }))
    },

    async restoreBackup(restrictions, actorId) {
      const known = await directory()
      const { restrictions: existing } = await authz.policy()
      const skippedMembers = new Set<string>()
      const now = Date.now()
      const records = restrictions.flatMap(({ path, scope, members }) => {
        const at = normalizePath(path)
        if (!at || isPersonalPath(at) || !isRestrictionScope(scope)) return []
        const here = members.filter(({ subjectType, subjectId }) => {
          const exists = subjectType === 'everyone'
            || (subjectType === 'user' ? known.accounts.has(subjectId ?? '') : known.groups.has(subjectId ?? ''))
          if (!exists) skippedMembers.add(`${subjectType}:${subjectId}`)
          return exists
        })
        const wanted = { path: at, scope, members: here }
        // Restoring a backup twice changes nothing.
        const isThere = existing?.get(at)?.some((other) => other.scope === scope && memberKeys(other.members) === memberKeys(here))
        return isThere ? [] : [restrictionRecord(wanted, actorId, now)]
      })
      await repository.insert(records, now)
      if (records.length) await authz.accessChanged()
      return { restored: records.length, skippedMembers: [...skippedMembers] }
    },
  }
}
