/**
 * Which pages can be rows of which Base. Others may not learn from a Base that somebody has a personal
 * space, for example because a hidden row stands in the way. So a Base in a personal space and its rows
 * are all in that space, and a move that parts them ends the row.
 */
import { isPersonalPath, spaceKeyOf } from '@kawaii-wiki/core'
import type { BaseRepository, BaseRowEntry } from '../repositories/bases.ts'

export const canBeRowOf = (homePath: string, rowPath: string): boolean =>
  !(isPersonalPath(homePath) || isPersonalPath(rowPath)) || spaceKeyOf(homePath) === spaceKeyOf(rowPath)

/**
 * Whether a new relation may lead from the Base of one page to the Base of another. A two-way relation puts a
 * property into the other Base, and a property that reaches into a personal space tells that the space is
 * there. So only a one-way relation may leave a personal space, and none may enter it.
 */
export const canRelate = (homePath: string, targetPath: string, twoWay: boolean): boolean =>
  canBeRowOf(homePath, targetPath) || (!twoWay && !isPersonalPath(targetPath))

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
