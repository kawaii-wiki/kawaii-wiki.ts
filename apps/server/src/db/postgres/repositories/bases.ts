import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { baseCells, baseProperties, baseRows, baseViews, bases, pages } from '../schema.ts'
import { type BaseCell, type BasePropertyRecord, type BaseRecord, type BaseRepository, type BaseRowWrite, type BaseViewRecord, BaseChangedError } from '../../../repositories/bases.ts'

type PostgresTx = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

/** Statements have a limited number of parameters, and long lists are slow to plan. */
const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

const insertCells = async (tx: PostgresTx, cells: readonly BaseCell[]): Promise<void> => {
  for (const chunk of chunksOf(cells)) await tx.insert(baseCells).values(chunk)
}

const sameCells = (one: readonly BaseCell[], other: readonly BaseCell[]): boolean => {
  const values = new Map(one.map(({ rowId, value }) => [rowId, value]))
  return one.length === other.length && other.every(({ rowId, value }) => values.get(rowId) === value)
}

/**
 * Whether the properties are still the given ones. The lock is shared, so rows can be written side by
 * side, but not while the properties change or the Base is deleted.
 */
const hasSchema = async (tx: PostgresTx, baseId: string, version: number): Promise<boolean> => {
  const [base] = await tx.select({ version: bases.schemaVersion }).from(bases).where(eq(bases.id, baseId)).limit(1).for('share')
  return base?.version === version
}

/** Part of creating a page that is a row. */
export const insertBaseRow = async (tx: PostgresTx, { row, cells, schemaVersion }: BaseRowWrite): Promise<void> => {
  if (!await hasSchema(tx, row.baseId, schemaVersion)) throw new BaseChangedError()
  await tx.insert(baseRows).values(row)
  await insertCells(tx, cells)
}

/** Part of saving a page: when it is a row, the row counts as edited too. */
export const touchBaseRow = async (tx: PostgresTx, pageId: string, updatedBy: string | null, updatedAt: number): Promise<void> => {
  await tx.update(baseRows).set({ updatedBy, updatedAt }).where(eq(baseRows.pageId, pageId))
}

const removeBase = async (tx: PostgresTx, baseId: string): Promise<void> => {
  // Waits for rows that are being written, so that neither waits for the other's locks.
  await tx.select({ id: bases.id }).from(bases).where(eq(bases.id, baseId)).for('update')
  await tx.delete(baseCells).where(inArray(baseCells.propertyId, tx.select({ id: baseProperties.id }).from(baseProperties).where(eq(baseProperties.baseId, baseId))))
  await tx.delete(baseRows).where(eq(baseRows.baseId, baseId))
  await tx.delete(baseViews).where(eq(baseViews.baseId, baseId))
  await tx.delete(baseProperties).where(eq(baseProperties.baseId, baseId))
  await tx.delete(bases).where(eq(bases.id, baseId))
}

const insertBase = async (tx: PostgresTx, base: BaseRecord, properties: readonly BasePropertyRecord[], views: readonly BaseViewRecord[]): Promise<void> => {
  await tx.insert(bases).values(base)
  for (const chunk of chunksOf(properties)) await tx.insert(baseProperties).values(chunk)
  for (const chunk of chunksOf(views)) await tx.insert(baseViews).values(chunk)
}

const insertRows = async (tx: PostgresTx, writes: readonly BaseRowWrite[]): Promise<void> => {
  for (const chunk of chunksOf(writes.map(({ row }) => row))) await tx.insert(baseRows).values(chunk)
  await insertCells(tx, writes.flatMap(({ cells }) => cells))
}

/** Part of moving a page, and of releasing a row: the page is no longer a row. */
export const endBaseRow = async (tx: PostgresTx, pageId: string): Promise<void> => {
  await tx.delete(baseCells).where(eq(baseCells.rowId, pageId))
  await tx.delete(baseRows).where(eq(baseRows.pageId, pageId))
}

/** Part of deleting a page for good: it is no longer a row, and the Bases that belong to it go. */
export const forgetPageInBases = async (tx: PostgresTx, pageId: string): Promise<void> => {
  for (const { id } of await tx.select({ id: bases.id }).from(bases).where(eq(bases.pageId, pageId))) await removeBase(tx, id)
  await endBaseRow(tx, pageId)
  await tx.delete(baseViews).where(eq(baseViews.pageId, pageId))
}

const linkedPage = {
  id: pages.id,
  path: pages.path,
  title: pages.title,
  icon: pages.icon,
  status: pages.status,
  publishAt: pages.publishAt,
  lifecycle: pages.lifecycle,
}

const rowEntry = {
  id: baseRows.pageId,
  baseId: baseRows.baseId,
  position: baseRows.position,
  version: baseRows.version,
  updatedBy: baseRows.updatedBy,
  updatedAt: baseRows.updatedAt,
  path: pages.path,
  title: pages.title,
  icon: pages.icon,
  status: pages.status,
  publishAt: pages.publishAt,
  lifecycle: pages.lifecycle,
  authorId: pages.authorId,
  pageCreatedAt: pages.createdAt,
  pageUpdatedAt: pages.updatedAt,
}

export const createPostgresBaseRepository = (db: PostgresDb): BaseRepository => ({
  async list() {
    return db.select().from(bases).orderBy(asc(bases.createdAt), asc(bases.id))
  },
  async find(id) {
    const [base] = await db.select().from(bases).where(eq(bases.id, id)).limit(1)
    return base
  },
  async create(base, properties, views) {
    await db.transaction((tx) => insertBase(tx, base, properties, views))
  },
  async replace(base, properties, views, rows) {
    await db.transaction(async (tx) => {
      await removeBase(tx, base.id)
      await insertBase(tx, base, properties, views)
      await insertRows(tx, rows)
    })
  },
  async update(id, changes) {
    await db.update(bases).set(changes).where(eq(bases.id, id))
  },
  async remove(id) {
    await db.transaction((tx) => removeBase(tx, id))
  },

  async listProperties(baseId) {
    return db.select().from(baseProperties).where(eq(baseProperties.baseId, baseId)).orderBy(asc(baseProperties.position), asc(baseProperties.id))
  },
  async changeSchema({ baseId, expectedVersion, now, put = [], remove = [], refill }) {
    return db.transaction(async (tx) => {
      // The lock makes a second editor wait, and then see that the version has moved on.
      const [base] = await tx.select({ version: bases.schemaVersion }).from(bases).where(eq(bases.id, baseId)).limit(1).for('update')
      if (base?.version !== expectedVersion) return false
      // A cell that was edited since it was read would be overwritten with what it said before.
      if (refill && !sameCells(refill.from, await tx.select().from(baseCells).where(eq(baseCells.propertyId, refill.propertyId)))) return false
      await tx.update(bases).set({ schemaVersion: expectedVersion + 1, updatedAt: now }).where(eq(bases.id, baseId))
      const replaced = [...remove, ...put.map(({ id }) => id)]
      if (replaced.length) await tx.delete(baseProperties).where(and(eq(baseProperties.baseId, baseId), inArray(baseProperties.id, replaced)))
      if (put.length) await tx.insert(baseProperties).values([...put])
      const emptied = refill ? [...remove, refill.propertyId] : [...remove]
      if (emptied.length) await tx.delete(baseCells).where(inArray(baseCells.propertyId, emptied))
      if (refill) await insertCells(tx, refill.cells)
      return true
    })
  },

  async listViews(baseId) {
    return db.select().from(baseViews).where(eq(baseViews.baseId, baseId)).orderBy(asc(baseViews.position), asc(baseViews.id))
  },
  async findView(id) {
    const [view] = await db.select().from(baseViews).where(eq(baseViews.id, id)).limit(1)
    return view
  },
  async createView(view) {
    await db.insert(baseViews).values(view)
  },
  async updateView(id, expectedVersion, changes) {
    return db.transaction(async (tx) => {
      const [view] = await tx.select({ version: baseViews.version }).from(baseViews).where(eq(baseViews.id, id)).limit(1).for('update')
      if (view?.version !== expectedVersion) return false
      await tx.update(baseViews).set({ ...changes, version: expectedVersion + 1 }).where(eq(baseViews.id, id))
      return true
    })
  },
  async removeView(id) {
    return db.transaction(async (tx) => {
      const [view] = await tx.select({ baseId: baseViews.baseId, pageId: baseViews.pageId }).from(baseViews).where(eq(baseViews.id, id)).limit(1)
      if (view && view.pageId === null) {
        // Two people who delete the last two views at once go one after the other.
        await tx.select({ id: bases.id }).from(bases).where(eq(bases.id, view.baseId)).for('update')
        const own = await tx.select({ id: baseViews.id }).from(baseViews).where(and(eq(baseViews.baseId, view.baseId), isNull(baseViews.pageId))).for('update')
        if (own.length < 2) return false
      }
      await tx.delete(baseViews).where(eq(baseViews.id, id))
      return true
    })
  },

  async listRows(baseId, after, limit) {
    return db.select(rowEntry).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId))
      .where(and(
        eq(baseRows.baseId, baseId),
        after ? or(gt(baseRows.position, after.position), and(eq(baseRows.position, after.position), gt(baseRows.pageId, after.id))) : undefined,
      ))
      .orderBy(asc(baseRows.position), asc(baseRows.pageId))
      .limit(limit)
  },
  async findRows(ids) {
    const found = await Promise.all(chunksOf(ids).map((chunk) =>
      db.select(rowEntry).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId)).where(inArray(baseRows.pageId, chunk))))
    return found.flat()
  },
  async lastPosition(baseId) {
    const [row] = await db.select({ position: baseRows.position }).from(baseRows)
      .where(eq(baseRows.baseId, baseId)).orderBy(desc(baseRows.position)).limit(1)
    return row?.position ?? null
  },
  async cellsOfRows(rowIds) {
    const found = await Promise.all(chunksOf(rowIds).map((chunk) => db.select().from(baseCells).where(inArray(baseCells.rowId, chunk))))
    return found.flat()
  },
  async cellsOfProperties(propertyIds) {
    if (!propertyIds.length) return []
    return db.select().from(baseCells).where(inArray(baseCells.propertyId, [...propertyIds]))
  },
  async previousRow(baseId, place, skip) {
    const [row] = await db.select({ position: baseRows.position, id: baseRows.pageId }).from(baseRows)
      .where(and(
        eq(baseRows.baseId, baseId),
        ne(baseRows.pageId, skip),
        or(lt(baseRows.position, place.position), and(eq(baseRows.position, place.position), lt(baseRows.pageId, place.id))),
      ))
      .orderBy(desc(baseRows.position), desc(baseRows.pageId))
      .limit(1)
    return row ?? null
  },
  async listRowPaths(baseIds) {
    const found = await Promise.all(chunksOf(baseIds).map((chunk) =>
      db.select({ path: pages.path }).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId)).where(inArray(baseRows.baseId, chunk))))
    return found.flat().map(({ path }) => path)
  },
  async addRows(writes) {
    return db.transaction(async (tx) => {
      for (const { row, schemaVersion } of writes) if (!await hasSchema(tx, row.baseId, schemaVersion)) return false
      await insertRows(tx, writes)
      return true
    })
  },
  async changeRow({ rowId, base, expectedVersion, now, updatedBy, position, cells = [] }) {
    return db.transaction(async (tx) => {
      if (!await hasSchema(tx, base.id, base.schemaVersion)) return null
      const [row] = await tx.select({ version: baseRows.version }).from(baseRows).where(eq(baseRows.pageId, rowId)).limit(1).for('update')
      if (!row || (expectedVersion !== undefined && row.version !== expectedVersion)) return null
      const version = row.version + 1
      await tx.update(baseRows).set({ version, updatedAt: now, updatedBy, ...(position === undefined ? {} : { position }) }).where(eq(baseRows.pageId, rowId))
      if (cells.length) {
        await tx.delete(baseCells).where(and(eq(baseCells.rowId, rowId), inArray(baseCells.propertyId, cells.map(({ propertyId }) => propertyId))))
        await insertCells(tx, cells.flatMap(({ propertyId, value }) => value === null ? [] : [{ rowId, propertyId, value }]))
      }
      return version
    })
  },
  async setPositions(places) {
    await db.transaction(async (tx) => {
      for (const { id, position } of places) await tx.update(baseRows).set({ position }).where(eq(baseRows.pageId, id))
    })
  },
  async findPages(ids) {
    const found = await Promise.all(chunksOf(ids).map((chunk) => db.select(linkedPage).from(pages).where(inArray(pages.id, chunk))))
    return found.flat()
  },
  async removeRow(pageId) {
    await db.transaction((tx) => endBaseRow(tx, pageId))
  },
})
