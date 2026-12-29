import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { baseCells, baseProperties, baseRows, baseViews, bases, pages } from '../schema.ts'
import { type BaseCell, type BasePropertyRecord, type BaseRecord, type BaseRepository, type BaseRowWrite, type BaseViewRecord, BaseChangedError } from '../../repositories/bases.ts'

type SqliteTx = Parameters<Parameters<DB['transaction']>[0]>[0]

/** Statements have a limited number of parameters, and long lists are slow to plan. */
const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

/** Takes the write lock before reading, so that another process cannot write in between. */
const IMMEDIATE = { behavior: 'immediate' } as const

const insertCells = (tx: SqliteTx, cells: readonly BaseCell[]): void => {
  for (const chunk of chunksOf(cells)) tx.insert(baseCells).values(chunk).run()
}

const sameCells = (one: readonly BaseCell[], other: readonly BaseCell[]): boolean => {
  const values = new Map(one.map(({ rowId, value }) => [rowId, value]))
  return one.length === other.length && other.every(({ rowId, value }) => values.get(rowId) === value)
}

const hasSchema = (tx: SqliteTx, baseId: string, version: number): boolean =>
  tx.select({ version: bases.schemaVersion }).from(bases).where(eq(bases.id, baseId)).get()?.version === version

/** Part of creating a page that is a row. */
export const insertBaseRow = (tx: SqliteTx, { row, cells, schemaVersion }: BaseRowWrite): void => {
  if (!hasSchema(tx, row.baseId, schemaVersion)) throw new BaseChangedError()
  tx.insert(baseRows).values(row).run()
  insertCells(tx, cells)
}

/** Part of saving a page: when it is a row, the row counts as edited too. */
export const touchBaseRow = (tx: SqliteTx, pageId: string, updatedBy: string | null, updatedAt: number): void => {
  tx.update(baseRows).set({ updatedBy, updatedAt }).where(eq(baseRows.pageId, pageId)).run()
}

const removeBase = (tx: SqliteTx, baseId: string): void => {
  tx.delete(baseCells).where(inArray(baseCells.propertyId, tx.select({ id: baseProperties.id }).from(baseProperties).where(eq(baseProperties.baseId, baseId)))).run()
  tx.delete(baseRows).where(eq(baseRows.baseId, baseId)).run()
  tx.delete(baseViews).where(eq(baseViews.baseId, baseId)).run()
  tx.delete(baseProperties).where(eq(baseProperties.baseId, baseId)).run()
  tx.delete(bases).where(eq(bases.id, baseId)).run()
}

const insertBase = (tx: SqliteTx, base: BaseRecord, properties: readonly BasePropertyRecord[], views: readonly BaseViewRecord[]): void => {
  tx.insert(bases).values(base).run()
  for (const chunk of chunksOf(properties)) tx.insert(baseProperties).values(chunk).run()
  for (const chunk of chunksOf(views)) tx.insert(baseViews).values(chunk).run()
}

const insertRows = (tx: SqliteTx, writes: readonly BaseRowWrite[]): void => {
  for (const chunk of chunksOf(writes.map(({ row }) => row))) tx.insert(baseRows).values(chunk).run()
  insertCells(tx, writes.flatMap(({ cells }) => cells))
}

/** Part of moving a page, and of releasing a row: the page is no longer a row. */
export const endBaseRow = (tx: SqliteTx, pageId: string): void => {
  tx.delete(baseCells).where(eq(baseCells.rowId, pageId)).run()
  tx.delete(baseRows).where(eq(baseRows.pageId, pageId)).run()
}

/** Part of deleting a page for good: it is no longer a row, and the Bases that belong to it go. */
export const forgetPageInBases = (tx: SqliteTx, pageId: string): void => {
  for (const { id } of tx.select({ id: bases.id }).from(bases).where(eq(bases.pageId, pageId)).all()) removeBase(tx, id)
  endBaseRow(tx, pageId)
  tx.delete(baseViews).where(eq(baseViews.pageId, pageId)).run()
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

export const createSqliteBaseRepository = (db: DB): BaseRepository => ({
  async list() {
    return db.select().from(bases).orderBy(asc(bases.createdAt), asc(bases.id)).all()
  },
  async find(id) {
    const base = db.select().from(bases).where(eq(bases.id, id)).get()
    return base
  },
  async create(base, properties, views) {
    db.transaction((tx) => insertBase(tx, base, properties, views))
    await db.$syncAfterWrite?.()
  },
  async replace(base, properties, views, rows) {
    db.transaction((tx) => {
      removeBase(tx, base.id)
      insertBase(tx, base, properties, views)
      insertRows(tx, rows)
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
  },
  async update(id, changes) {
    db.update(bases).set(changes).where(eq(bases.id, id)).run()
    await db.$syncAfterWrite?.()
  },
  async remove(id) {
    db.transaction((tx) => removeBase(tx, id))
    await db.$syncAfterWrite?.()
  },

  async listProperties(baseId) {
    return db.select().from(baseProperties).where(eq(baseProperties.baseId, baseId)).orderBy(asc(baseProperties.position), asc(baseProperties.id)).all()
  },
  async changeSchema({ baseId, expectedVersion, now, put = [], remove = [], refill }) {
    const written = db.transaction((tx) => {
      const base = tx.select({ version: bases.schemaVersion }).from(bases).where(eq(bases.id, baseId)).get()
      if (base?.version !== expectedVersion) return false
      // A cell that was edited since it was read would be overwritten with what it said before.
      if (refill && !sameCells(refill.from, tx.select().from(baseCells).where(eq(baseCells.propertyId, refill.propertyId)).all())) return false
      tx.update(bases).set({ schemaVersion: expectedVersion + 1, updatedAt: now }).where(eq(bases.id, baseId)).run()
      const replaced = [...remove, ...put.map(({ id }) => id)]
      if (replaced.length) tx.delete(baseProperties).where(and(eq(baseProperties.baseId, baseId), inArray(baseProperties.id, replaced))).run()
      if (put.length) tx.insert(baseProperties).values([...put]).run()
      const emptied = refill ? [...remove, refill.propertyId] : [...remove]
      if (emptied.length) tx.delete(baseCells).where(inArray(baseCells.propertyId, emptied)).run()
      if (refill) insertCells(tx, refill.cells)
      return true
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return written
  },

  async listViews(baseId) {
    return db.select().from(baseViews).where(eq(baseViews.baseId, baseId)).orderBy(asc(baseViews.position), asc(baseViews.id)).all()
  },
  async findView(id) {
    const view = db.select().from(baseViews).where(eq(baseViews.id, id)).get()
    return view
  },
  async createView(view) {
    db.insert(baseViews).values(view).run()
    await db.$syncAfterWrite?.()
  },
  async updateView(id, expectedVersion, changes) {
    const written = db.transaction((tx) => {
      const view = tx.select({ version: baseViews.version }).from(baseViews).where(eq(baseViews.id, id)).get()
      if (view?.version !== expectedVersion) return false
      tx.update(baseViews).set({ ...changes, version: expectedVersion + 1 }).where(eq(baseViews.id, id)).run()
      return true
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return written
  },
  async removeView(id) {
    const removed = db.transaction((tx) => {
      const view = tx.select({ baseId: baseViews.baseId, pageId: baseViews.pageId }).from(baseViews).where(eq(baseViews.id, id)).get()
      if (view && view.pageId === null
        && tx.select({ id: baseViews.id }).from(baseViews).where(and(eq(baseViews.baseId, view.baseId), isNull(baseViews.pageId))).all().length < 2) return false
      tx.delete(baseViews).where(eq(baseViews.id, id)).run()
      return true
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return removed
  },

  async listRows(baseId, after, limit) {
    return db.select(rowEntry).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId))
      .where(and(
        eq(baseRows.baseId, baseId),
        after ? or(gt(baseRows.position, after.position), and(eq(baseRows.position, after.position), gt(baseRows.pageId, after.id))) : undefined,
      ))
      .orderBy(asc(baseRows.position), asc(baseRows.pageId))
      .limit(limit)
      .all()
  },
  async findRows(ids) {
    return chunksOf(ids).flatMap((chunk) =>
      db.select(rowEntry).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId)).where(inArray(baseRows.pageId, chunk)).all())
  },
  async lastPosition(baseId) {
    const row = db.select({ position: baseRows.position }).from(baseRows)
      .where(eq(baseRows.baseId, baseId)).orderBy(desc(baseRows.position)).get()
    return row?.position ?? null
  },
  async cellsOfRows(rowIds) {
    return chunksOf(rowIds).flatMap((chunk) =>
      db.select().from(baseCells).where(inArray(baseCells.rowId, chunk)).all())
  },
  async cellsOfProperties(propertyIds) {
    if (!propertyIds.length) return []
    return db.select().from(baseCells).where(inArray(baseCells.propertyId, [...propertyIds])).all()
  },
  async previousRow(baseId, place, skip) {
    const row = db.select({ position: baseRows.position, id: baseRows.pageId }).from(baseRows)
      .where(and(
        eq(baseRows.baseId, baseId),
        ne(baseRows.pageId, skip),
        or(lt(baseRows.position, place.position), and(eq(baseRows.position, place.position), lt(baseRows.pageId, place.id))),
      ))
      .orderBy(desc(baseRows.position), desc(baseRows.pageId))
      .get()
    return row ?? null
  },
  async listRowPaths(baseIds) {
    return chunksOf(baseIds).flatMap((chunk) =>
      db.select({ path: pages.path }).from(baseRows).innerJoin(pages, eq(pages.id, baseRows.pageId))
        .where(inArray(baseRows.baseId, chunk)).all().map(({ path }) => path))
  },
  async addRows(writes) {
    const written = db.transaction((tx) => {
      if (!writes.every(({ row, schemaVersion }) => hasSchema(tx, row.baseId, schemaVersion))) return false
      insertRows(tx, writes)
      return true
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return written
  },
  async changeRow({ rowId, base, expectedVersion, now, updatedBy, position, cells = [] }) {
    const written = db.transaction((tx) => {
      if (!hasSchema(tx, base.id, base.schemaVersion)) return null
      const row = tx.select({ version: baseRows.version }).from(baseRows).where(eq(baseRows.pageId, rowId)).get()
      if (!row || (expectedVersion !== undefined && row.version !== expectedVersion)) return null
      const version = row.version + 1
      tx.update(baseRows).set({ version, updatedAt: now, updatedBy, ...(position === undefined ? {} : { position }) }).where(eq(baseRows.pageId, rowId)).run()
      if (cells.length) {
        tx.delete(baseCells).where(and(eq(baseCells.rowId, rowId), inArray(baseCells.propertyId, cells.map(({ propertyId }) => propertyId)))).run()
        insertCells(tx, cells.flatMap(({ propertyId, value }) => value === null ? [] : [{ rowId, propertyId, value }]))
      }
      return version
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return written
  },
  async setPositions(places) {
    db.transaction((tx) => {
      for (const { id, position } of places) tx.update(baseRows).set({ position }).where(eq(baseRows.pageId, id)).run()
    })
    await db.$syncAfterWrite?.()
  },
  async findPages(ids) {
    return chunksOf(ids).flatMap((chunk) => db.select(linkedPage).from(pages).where(inArray(pages.id, chunk)).all())
  },
  async removeRow(pageId) {
    db.transaction((tx) => endBaseRow(tx, pageId))
    await db.$syncAfterWrite?.()
  },
})
