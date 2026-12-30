/**
 * Restrictions — who may open a page, or a page and everything below it.
 *
 * A restriction only narrows what somebody could do anyway, and `can()` in
 * permissions.ts is the only place that applies it.
 */
import { SPACE_ROLES, isSpaceRole, isSpaceSubjectType, type SpaceMember, type SpaceRole } from './spaces.ts'

export const RESTRICTION_SCOPES = ['page', 'subtree'] as const
/** `page`: this page only. `subtree`: this page and everything below it. */
export type RestrictionScope = (typeof RESTRICTION_SCOPES)[number]

export interface PageRestriction {
  readonly path: string
  readonly scope: RestrictionScope
  /** The only people who get in, each with the most that they may do. */
  readonly members: readonly SpaceMember[]
}

/** By path. A move can bring a second restriction to a path, and then both hold. */
export type RestrictionMap = ReadonlyMap<string, readonly PageRestriction[]>

export const isRestrictionScope = (value: unknown): value is RestrictionScope =>
  RESTRICTION_SCOPES.includes(value as RestrictionScope)

export const restrictionMapOf = (restrictions: readonly PageRestriction[]): RestrictionMap =>
  Map.groupBy(restrictions, ({ path }) => path)

/** The restrictions that hold at a path: those of the pages above that cover what is below them, and its own. Outermost first. */
export const restrictionsAt = <T extends PageRestriction = PageRestriction>(
  path: string,
  restrictions: ReadonlyMap<string, readonly T[]> | undefined,
): T[] => {
  if (!restrictions?.size) return []
  const segments = path.split('/')
  return segments.flatMap((_, index) => {
    const isOwn = index === segments.length - 1
    return (restrictions.get(segments.slice(0, index + 1).join('/')) ?? []).filter(({ scope }) => isOwn || scope === 'subtree')
  })
}

const asMember = (value: unknown): SpaceMember[] => {
  const { subjectType, subjectId, role } = (value ?? {}) as Partial<Record<keyof SpaceMember, unknown>>
  if (!isSpaceSubjectType(subjectType) || !isSpaceRole(role)) return []
  if (subjectType === 'everyone') return [{ subjectType, subjectId: null, role }]
  return typeof subjectId === 'string' && subjectId ? [{ subjectType, subjectId, role }] : []
}

/**
 * Read stored or submitted members. What is not understood is left out, so a
 * restriction that cannot be read lets fewer people in, never more.
 */
export const cleanRestrictionMembers = (value: unknown): SpaceMember[] =>
  Array.isArray(value) ? value.flatMap(asMember) : []

export const parseRestrictionMembers = (json: string): SpaceMember[] => {
  try {
    return cleanRestrictionMembers(JSON.parse(json))
  } catch {
    return []
  }
}

export const lowestSpaceRole = (roles: readonly SpaceRole[]): SpaceRole | null =>
  SPACE_ROLES.find((role) => roles.includes(role)) ?? null
