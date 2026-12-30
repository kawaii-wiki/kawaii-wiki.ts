/**
 * What the view and edit restrictions of a source become here: restrictions of
 * this wiki on the paths of the imported pages. Only people and groups that an
 * administrator has connected count, and what cannot be said exactly lets fewer
 * in, never more.
 */
import { SPACE_ROLES, parseRestrictionMembers, type RestrictionScope, type SpaceMember, type SpaceRole } from '@kawaii-wiki/core'
import type { PageRestrictionRecord } from '../repositories/page-restrictions.ts'

/** As many as a restriction of this wiki names. */
const MAX_MEMBERS = 100

/** A restriction that has to stand at a path before the page there is written. */
export interface WantedRestriction {
  readonly path: string
  readonly scope: RestrictionScope
  readonly members: readonly SpaceMember[]
}

/** One restriction, and the item of the job whose path it stands at. */
export interface RestrictionStep {
  readonly itemId: string
  readonly wanted: WantedRestriction
}

/** Why the restrictions of a page cannot be carried over. */
export type Unmapped = 'unknown' | 'nobody' | 'too-many'

export type PageAccess =
  /** Neither viewing nor editing is restricted. */
  | { readonly kind: 'open' }
  | {
    readonly kind: 'unmapped'
    readonly why: Unmapped
    /** As far as the source says them: whom each view restriction lets in. */
    readonly views: ReadonlyArray<readonly SpaceMember[]>
    readonly missing: readonly string[]
  }
  | {
    readonly kind: 'restrict'
    /** Outermost first, the page itself last. */
    readonly steps: readonly RestrictionStep[]
    /** Whom each view restriction that holds for the page lets in. Empty when anybody may view it. */
    readonly views: ReadonlyArray<readonly SpaceMember[]>
    /** Names of the source that are connected to nobody here, and are left out. */
    readonly missing: readonly string[]
  }

/** What a job noted of the restriction it put at the path of an item, so that a rollback can take back that and no more. */
export interface RestrictionChange {
  readonly path: string
  /** What stands there since. */
  readonly records: readonly PageRestrictionRecord[]
  /** What stood there before the job. */
  readonly previous: readonly PageRestrictionRecord[]
}

const subjectOf = ({ subjectType, subjectId }: Pick<SpaceMember, 'subjectType' | 'subjectId'>): string => `${subjectType}:${subjectId ?? ''}`
const rank = (role: SpaceRole): number => SPACE_ROLES.indexOf(role)

/**
 * The role that a list gives a subject. A person is not looked for in the groups
 * that the list names: who is in a group changes, and guessing could let more in.
 */
const roleIn = (members: readonly SpaceMember[], subject: SpaceMember): SpaceRole | null =>
  members.filter((member) => member.subjectType === 'everyone' || subjectOf(member) === subjectOf(subject))
    .reduce<SpaceRole | null>((best, { role }) => (best === null || rank(role) > rank(best) ? role : best), null)

/** Those whom all of the lists let in, each with the least of the roles. Never more than the lists together leave. */
export const meetMembers = (lists: ReadonlyArray<readonly SpaceMember[]>): SpaceMember[] => {
  const subjects = new Map(lists.flat().map((member) => [subjectOf(member), member]))
  return [...subjects.values()].flatMap((subject) => {
    const roles = lists.map((list) => roleIn(list, subject))
    if (!roles.length || roles.some((role) => role === null)) return []
    const role = (roles as SpaceRole[]).reduce((least, next) => (rank(next) < rank(least) ? next : least))
    return [{ subjectType: subject.subjectType, subjectId: subject.subjectId, role }]
  })
}

/** Whether nobody gets in by `members` whom `limit` leaves out, whatever they may do there. */
export const viewsWithin = (members: readonly SpaceMember[], limit: readonly SpaceMember[]): boolean =>
  members.every((member) => roleIn(limit, member) !== null)

/** Whether nobody gets in, or may do more, by `members` than by `limit`. */
const within = (members: readonly SpaceMember[], limit: readonly SpaceMember[]): boolean =>
  members.every((member) => {
    const role = roleIn(limit, member)
    return role !== null && rank(member.role) <= rank(role)
  })

/**
 * The members of the restriction of a page: `views` are the view restrictions
 * that it has to carry itself, `edit` its own edit restriction. Null when
 * nothing has to be set.
 */
export const restrictionOfPage = (
  views: ReadonlyArray<readonly SpaceMember[]>, edit: readonly SpaceMember[] | null,
): { readonly scope: RestrictionScope; readonly members: SpaceMember[] } | { readonly why: Unmapped } | null => {
  if (views.length) {
    const viewers = meetMembers(views)
    if (!viewers.length) return { why: 'nobody' }
    if (viewers.length > MAX_MEMBERS) return { why: 'too-many' }
    // Who may edit must be able to view: one who only the edit restriction names stays out.
    return {
      scope: 'subtree',
      members: viewers.map((member) => ({ ...member, role: edit && roleIn(edit, member) ? 'editor' : 'viewer' })),
    }
  }
  if (!edit) return null
  // Everyone signed in still reads, and only those named edit. Where they do not fit, nobody does.
  const editors = edit.length < MAX_MEMBERS ? edit.map((member): SpaceMember => ({ ...member, role: 'editor' })) : []
  return { scope: 'page', members: [...editors, { subjectType: 'everyone', subjectId: null, role: 'viewer' }] }
}

const membersOf = (record: PageRestrictionRecord): SpaceMember[] => parseRestrictionMembers(record.members)

/**
 * Whether what stands at a path already is as tight as what is wanted. Every
 * restriction there holds at once, so one that is tight enough will do.
 */
export const isTightEnough = (standing: readonly PageRestrictionRecord[], wanted: WantedRestriction): boolean =>
  standing.some((record) => (wanted.scope === 'page' || record.scope === 'subtree') && within(membersOf(record), wanted.members))

/**
 * One restriction in the place of what stands at a path and what is wanted
 * there: it lets in nobody whom either leaves out.
 */
export const tightened = (standing: readonly PageRestrictionRecord[], wanted: WantedRestriction): WantedRestriction =>
  standing.length
    ? {
      path: wanted.path,
      scope: wanted.scope === 'subtree' || standing.some(({ scope }) => scope === 'subtree') ? 'subtree' : 'page',
      members: meetMembers([...standing.map(membersOf), wanted.members]).slice(0, MAX_MEMBERS),
    }
    : wanted

/** Whether the restrictions that hold at a path let in only those whom every view restriction of the source lets in. */
export const isCovered = (holding: readonly PageRestrictionRecord[], views: ReadonlyArray<readonly SpaceMember[]>): boolean =>
  views.every((view) => holding.some((record) => viewsWithin(membersOf(record), view)))

/** Those whom what holds at a path and every view restriction of the source let in, which may be nobody. */
export const narrowed = (holding: readonly PageRestrictionRecord[], views: ReadonlyArray<readonly SpaceMember[]>): SpaceMember[] =>
  meetMembers([...holding.map(membersOf), ...views]).slice(0, MAX_MEMBERS)

export const sameRestrictions = (left: readonly PageRestrictionRecord[], right: readonly PageRestrictionRecord[]): boolean => {
  const keys = (records: readonly PageRestrictionRecord[]): string =>
    JSON.stringify(records.map(({ id, scope, members }) => [id, scope, members]).sort())
  return keys(left) === keys(right)
}
