import { type PageRestriction, type RestrictionMap, type RestrictionScope, restrictionMapOf, restrictionsAt } from '@kawaii-wiki/core'

export interface PageRestrictionRecord {
  readonly id: string
  readonly path: string
  readonly scope: RestrictionScope
  /** JSON, read with `parseRestrictionMembers` of core. */
  readonly members: string
  readonly createdBy: string | null
  readonly createdAt: number
}

/** Every write gives the installation a new access revision in the same transaction. */
export interface PageRestrictionRepository {
  list(): Promise<PageRestrictionRecord[]>
  /**
   * Put `restriction` in the place of everything that stands at `path`, or nothing with null.
   * Public links whose page a new restriction covers end at `at`.
   */
  replace(path: string, restriction: PageRestrictionRecord | readonly PageRestrictionRecord[] | null, at: number): Promise<void>
  /**
   * Whether a page or a version of one is left where a restriction of this scope at
   * this path holds, the page `exceptPageId` and its versions not counted.
   */
  isInUse(path: string, scope: RestrictionScope, exceptPageId?: string): Promise<boolean>
  /** Add to what there is, for a restored backup. Public links that they cover end at `at`. */
  insert(restrictions: readonly PageRestrictionRecord[], at: number): Promise<void>
}

export const isAtOrBelow = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`)

/** Whether the restriction holds at this path. */
export const coversPath = (restriction: Pick<PageRestrictionRecord, 'path' | 'scope'>, path: string): boolean =>
  restriction.scope === 'subtree' ? isAtOrBelow(path, restriction.path) : path === restriction.path

export interface CarriedRestriction<T> {
  readonly restriction: T
  readonly toPath: string
  /** Something is left at or below the old path, so the restriction holds there as well. */
  readonly stays: boolean
}

/**
 * The restrictions that go along when the pages below `root.from` move to `root.to`. One goes along
 * with the pages at or below it, and also stays where a page that does not move, or a version of one,
 * is left. A restriction with nothing that moves stays as it is.
 */
export const carriedRestrictions = <T extends Pick<PageRestrictionRecord, 'path'>>(
  restrictions: readonly T[],
  root: { readonly from: string; readonly to: string },
  movedFrom: readonly string[],
  leftAt: readonly string[],
): Array<CarriedRestriction<T>> =>
  restrictions.flatMap((restriction) => {
    const { path } = restriction
    if (!isAtOrBelow(path, root.from) || !movedFrom.some((moved) => isAtOrBelow(moved, path))) return []
    return [{ restriction, toPath: `${root.to}${path.slice(root.from.length)}`, stays: leftAt.some((left) => isAtOrBelow(left, path)) }]
  })

/**
 * The pages that a link with subpages must not open after they moved: whether into the
 * pages below it, out of them or among them, a moved page is no longer the one that was shared.
 */
export const linkExclusionsFor = (
  links: ReadonlyArray<{ readonly token: string; readonly path: string }>,
  moves: ReadonlyArray<{ readonly pageId: string; readonly oldPath: string; readonly newPath: string }>,
): Array<{ token: string; pageId: string }> =>
  links.flatMap(({ token, path }) => moves
    .filter(({ oldPath, newPath }) => [oldPath, newPath].some((place) => place.startsWith(`${path}/`)))
    .map(({ pageId }) => ({ token, pageId })))

/** A new row for a restriction. */
export const restrictionRecord = (restriction: PageRestriction, createdBy: string | null, createdAt: number): PageRestrictionRecord => ({
  id: crypto.randomUUID(),
  path: restriction.path,
  scope: restriction.scope,
  members: JSON.stringify(restriction.members.map(({ subjectType, subjectId, role }) => ({ subjectType, subjectId, role }))),
  createdBy,
  createdAt,
})

/** The restrictions as they will be after a move, to say beforehand who gets in then. */
export const restrictionsAfterMove = (
  restrictions: RestrictionMap | undefined,
  root: { readonly from: string; readonly to: string },
  movedFrom: readonly string[],
  leftAt: readonly string[],
): RestrictionMap => {
  const all = [...restrictions?.values() ?? []].flat()
  const carried = carriedRestrictions(all, root, movedFrom, leftAt)
  const gone = new Set(carried.filter(({ stays }) => !stays).map(({ restriction }) => restriction))
  return restrictionMapOf([
    ...all.filter((restriction) => !gone.has(restriction)),
    ...carried.map(({ restriction, toPath }) => ({ ...restriction, path: toPath })),
  ])
}

const keyOf = ({ path, scope, members }: PageRestriction): string => JSON.stringify([path, scope, members])

/**
 * The restrictions that pages need at their new paths, so that nobody reads there what they
 * could not read at the old one: for a copy, and for a page that Git has renamed. What already
 * holds at a new path is left out. A restriction from above what goes along is put at `root.to`,
 * where it covers everything that came with it.
 */
export const restrictionsNeededAt = (
  restrictions: RestrictionMap | undefined,
  root: { readonly from: string; readonly to: string },
  pages: ReadonlyArray<{ readonly from: string; readonly to: string }>,
): PageRestriction[] => {
  const needed = new Map<string, PageRestriction>()
  for (const { from, to } of pages) {
    const there = new Set(restrictionsAt(to, restrictions))
    for (const restriction of restrictionsAt(from, restrictions)) {
      if (there.has(restriction)) continue
      const goesAlong = isAtOrBelow(restriction.path, root.from)
      const wanted: PageRestriction = goesAlong
        ? { ...restriction, path: `${root.to}${restriction.path.slice(root.from.length)}` }
        : { ...restriction, path: root.to, scope: 'subtree' }
      needed.set(keyOf(wanted), wanted)
    }
  }
  return [...needed.values()]
}

/** Whether a restriction that held at this path before no longer does: it was taken along, or dropped. */
export const wasLiftedAt = (before: RestrictionMap | undefined, now: RestrictionMap | undefined, path: string): boolean => {
  const still = new Set(restrictionsAt(path, now).map(keyOf))
  return restrictionsAt(path, before).some((restriction) => !still.has(keyOf(restriction)))
}
