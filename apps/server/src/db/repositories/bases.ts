import { and, asc, desc, eq, gt, inArray, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { baseCells, baseProperties, baseRows, baseViews, bases, pages } from '../schema.ts'
import type { BaseCell, BaseRepository, BaseRowWrite } from '../../repositories/bases.ts'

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

/** Part of creating a page that is a row. */
export const insertBaseRow = (tx: SqliteTx, { row, cells }: BaseRowWrite): void => {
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

/** Part of deleting a page for good: it is no longer a row, and the Bases that belong to it go. */
export const forgetPageInBases = (tx: SqliteTx, pageId: string): void => {
  for (const { id } of tx.select({ id: bases.id }).from(bases).where(eq(bases.pageId, pageId)).all()) removeBase(tx, id)
  tx.delete(baseCells).where(eq(baseCells.rowId, pageId)).run()
  tx.delete(baseRows).where(eq(baseRows.pageId, pageId)).run()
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
    db.transaction((tx) => {
      tx.insert(bases).values(base).run()
      if (properties.length) tx.insert(baseProperties).values([...properties]).run()
      if (views.length) tx.insert(baseViews).values([...views]).run()
    })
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
    db.delete(baseViews).where(eq(baseViews.id, id)).run()
    await db.$syncAfterWrite?.()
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
  async addRows(writes) {
    db.transaction((tx) => {
      for (const chunk of chunksOf(writes.map(({ row }) => row))) tx.insert(baseRows).values(chunk).run()
      insertCells(tx, writes.flatMap(({ cells }) => cells))
    })
    await db.$syncAfterWrite?.()
  },
  async changeRow({ rowId, expectedVersion, now, updatedBy, position, cells = [] }) {
    const written = db.transaction((tx) => {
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
    db.transaction((tx) => {
      tx.delete(baseCells).where(eq(baseCells.rowId, pageId)).run()
      tx.delete(baseRows).where(eq(baseRows.pageId, pageId)).run()
    })
    await db.$syncAfterWrite?.()
  },
})
