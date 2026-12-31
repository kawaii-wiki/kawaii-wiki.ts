/**
 * Which pages can be rows of which Base. Others may not learn from a Base that somebody has a personal
 * space, for example because a hidden row stands in the way. So a Base in a personal space and its rows
 * are all in that space, and a move that parts them ends the row.
 */
import { type BaseProperty, type Principal, can, isPersonalPath, spaceKeyOf } from '@kawaii-wiki/core'
import type { BaseRepository, BaseRowEntry } from '../repositories/bases.ts'
import { type LimitSource, limitedProperties } from './base-access.ts'
import type { PageAccessService } from './page-access.ts'

export const canBeRowOf = (homePath: string, rowPath: string): boolean =>
  !(isPersonalPath(homePath) || isPersonalPath(rowPath)) || spaceKeyOf(homePath) === spaceKeyOf(rowPath)

/**
 * Whether a new relation may lead from the Base of one page to the Base of another. A two-way relation puts a
 * property into the other Base, and a property that reaches into a personal space tells that the space is
 * there. So only a one-way relation may leave a personal space, and none may enter it.
 */
export const canRelate = (homePath: string, targetPath: string, twoWay: boolean): boolean =>
  canBeRowOf(homePath, targetPath) || (!twoWay && !isPersonalPath(targetPath))

/**
 * Whether two relations name each other, as the two sides of one do. `one` belongs to the Base `baseId`,
 * and `other` to the Base that `one` leads to. What is done to one side only reaches the other then.
 */
export const areSides = (baseId: string, one: BaseProperty, other: BaseProperty): boolean => {
  const mine = one.config.relation
  const theirs = other.config.relation
  if (one.type !== 'relation' || other.type !== 'relation' || !mine || theirs?.base !== baseId) return false
  return (mine.inverse === other.id && theirs.inverseOf === one.id) || (mine.inverseOf === other.id && theirs.inverse === one.id)
}

/** The Bases that a property leads to: what a relation links, and where a button adds rows. */
const leadsTo = ({ type, config }: BaseProperty): string[] => {
  if (type === 'relation') return config.relation ? [config.relation.base] : []
  if (type !== 'button') return []
  return (config.button?.actions ?? []).flatMap((action) => action.type === 'add_row' ? [action.base] : [])
}

interface ShownFrom {
  readonly repository: LimitSource
  readonly access: Pick<PageAccessService, 'canSee'>
  /** A backup of the whole site: it takes every column, also those that its maker is not to see. */
  readonly everything?: boolean
}

/**
 * The properties of a Base that a reader is told of. A relation only to whoever can see the Base that it
 * leads to, because the other side of a two-way relation is named after the Base it came from, and a button
 * that adds rows elsewhere only to whoever can see there. One that leads to no Base any more is for an
 * administrator to remove. `carried` names pages that the reader has anyway. A limited column, and what is
 * built on one, only to those it is limited to: `limited` are the ids that are left out for that.
 */
export const visibleProperties = async (
  principal: Principal | null,
  baseId: string,
  properties: readonly BaseProperty[],
  { repository, access, everything = false }: ShownFrom,
  carried: (pageId: string) => boolean = () => false,
): Promise<{ readonly properties: BaseProperty[]; readonly limited: ReadonlySet<string> }> => {
  const seen = new Map<string, Promise<boolean>>()
  const sees = (leadsToBase: string): Promise<boolean> => {
    let known = seen.get(leadsToBase)
    if (!known) {
      known = (async () => {
        const base = await repository.find(leadsToBase)
        if (!base) return can(principal, 'admin:access')
        if (carried(base.pageId)) return true
        const [home] = await repository.findPages([base.pageId])
        return home?.lifecycle === 'active' && await access.canSee(principal, home)
      })()
      seen.set(leadsToBase, known)
    }
    return known
  }
  const limited = everything ? new Set<string>() : await limitedProperties(principal, baseId, properties, repository)
  const shown = await Promise.all(properties.map(async (property) =>
    !limited.has(property.id) && (await Promise.all(leadsTo(property).map(sees))).every(Boolean)))
  return { properties: properties.filter((_, index) => shown[index]), limited }
}

export const everyRow = async (repository: Pick<BaseRepository, 'listRows'>, baseId: string): Promise<BaseRowEntry[]> => {
  const rows: BaseRowEntry[] = []
  for (;;) {
    const batch = await repository.listRows(baseId, rows.at(-1) ?? null, 1_000)
    rows.push(...batch)
    if (batch.length < 1_000) return rows
  }
}

export interface PlannedMove {
  readonly page: { readonly id: string; readonly path: string }
  readonly newPath: string
}

const isIntoOrOutOfPersonal = ({ page, newPath }: PlannedMove): boolean => !canBeRowOf(page.path, newPath)

/** The rows whose Base would be on the other side of a personal space after a move. */
export const rowsPartedBy = async (
  repository: Pick<BaseRepository, 'list' | 'listRows' | 'findRows' | 'findPages'>, moves: readonly PlannedMove[],
): Promise<BaseRowEntry[]> => {
  if (!moves.some(isIntoOrOutOfPersonal)) return []
  const newPaths = new Map(moves.map(({ page, newPath }) => [page.id, newPath]))
  const bases = await repository.list()
  const homes = new Map((await repository.findPages([...new Set(bases.map(({ pageId }) => pageId))])).map(({ id, path }) => [id, newPaths.get(id) ?? path]))
  const homeOf = new Map(bases.map(({ id, pageId }) => [id, homes.get(pageId)]))
  const rows = await repository.findRows([...newPaths.keys()])
  for (const { id, pageId } of bases) if (newPaths.has(pageId)) rows.push(...await everyRow(repository, id))
  return [...new Map(rows.map((row) => [row.id, row])).values()].filter(({ id, baseId, path }) => {
    const home = homeOf.get(baseId)
    return home !== undefined && !canBeRowOf(home, newPaths.get(id) ?? path)
  })
}
