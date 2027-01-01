import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { baseAutomationRuns, baseAutomations, baseCells, baseForms, baseLinks, baseProperties, baseRowLayouts, baseRows, baseSettings, baseTemplates, baseViews, bases, pages } from '../schema.ts'
import {
  type BaseCell, type BaseExtras, type BaseLink, type BaseLinkClear, type BasePropertyRecord, type BaseRecord, type BaseRepository, type BaseRowWrite, type BaseViewRecord, BaseChangedError,
} from '../../repositories/bases.ts'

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

const insertLinks = (tx: SqliteTx, links: readonly BaseLink[]): void => {
  for (const chunk of chunksOf(links)) tx.insert(baseLinks).values(chunk).onConflictDoNothing().run()
}

/** The links of a row in both directions. */
const linksOfRow = (rowId: string) => or(eq(baseLinks.rowId, rowId), eq(baseLinks.targetId, rowId))

const sameCells = (one: readonly BaseCell[], other: readonly BaseCell[]): boolean => {
  const values = new Map(one.map(({ rowId, value }) => [rowId, value]))
  return one.length === other.length && other.every(({ rowId, value }) => values.get(rowId) === value)
}

const hasSchema = (tx: SqliteTx, baseId: string, version: number): boolean =>
  tx.select({ version: bases.schemaVersion }).from(bases).where(eq(bases.id, baseId)).get()?.version === version

const clearLinks = (tx: SqliteTx, clear: readonly BaseLinkClear[]): void => {
  for (const cell of clear) {
    const which = cell.rowId === undefined ? eq(baseLinks.targetId, cell.targetId) : eq(baseLinks.rowId, cell.rowId)
    tx.delete(baseLinks).where(and(eq(baseLinks.propertyId, cell.propertyId), which)).run()
  }
}

/** Part of creating a page that is a row. */
export const insertBaseRow = (tx: SqliteTx, { row, cells, schemaVersion, links = [], clear = [] }: BaseRowWrite): void => {
  if (!hasSchema(tx, row.baseId, schemaVersion)) throw new BaseChangedError()
  tx.insert(baseRows).values(row).run()
  insertCells(tx, cells)
  clearLinks(tx, clear)
  insertLinks(tx, links)
}

/** Part of saving a page: when it is a row, the row counts as edited too. */
export const touchBaseRow = (tx: SqliteTx, pageId: string, updatedBy: string | null, updatedAt: number): void => {
  tx.update(baseRows).set({ updatedBy, updatedAt }).where(eq(baseRows.pageId, pageId)).run()
}

/** `keepIncoming`: the Base is written again, so what other Bases link to stays linked. */
const removeBase = (tx: SqliteTx, baseId: string, keepIncoming = false): void => {
  const properties = tx.select({ id: baseProperties.id }).from(baseProperties).where(eq(baseProperties.baseId, baseId))
  tx.delete(baseCells).where(inArray(baseCells.propertyId, properties)).run()
  tx.delete(baseLinks).where(inArray(baseLinks.propertyId, properties)).run()
  if (!keepIncoming) {
    tx.delete(baseLinks).where(inArray(baseLinks.targetId, tx.select({ id: baseRows.pageId }).from(baseRows).where(eq(baseRows.baseId, baseId)))).run()
  }
  tx.delete(baseRows).where(eq(baseRows.baseId, baseId)).run()
  tx.delete(baseViews).where(eq(baseViews.baseId, baseId)).run()
  tx.delete(baseSettings).where(eq(baseSettings.baseId, baseId)).run()
  tx.delete(baseRowLayouts).where(eq(baseRowLayouts.baseId, baseId)).run()
  tx.delete(baseTemplates).where(eq(baseTemplates.baseId, baseId)).run()
  // Which forms are open is no part of a backup: a Base that is written again has its forms closed.
  tx.delete(baseForms).where(eq(baseForms.baseId, baseId)).run()
  // Automations stay with a Base that is written again.
  if (!keepIncoming) {
    tx.delete(baseAutomationRuns).where(eq(baseAutomationRuns.baseId, baseId)).run()
    tx.delete(baseAutomations).where(eq(baseAutomations.baseId, baseId)).run()
  }
  tx.delete(baseProperties).where(eq(baseProperties.baseId, baseId)).run()
  tx.delete(bases).where(eq(bases.id, baseId)).run()
}

const insertBase = (tx: SqliteTx, base: BaseRecord, properties: readonly BasePropertyRecord[], views: readonly BaseViewRecord[]): void => {
  tx.insert(bases).values(base).run()
  for (const chunk of chunksOf(properties)) tx.insert(baseProperties).values(chunk).run()
  for (const chunk of chunksOf(views)) tx.insert(baseViews).values(chunk).run()
}

const insertExtras = (tx: SqliteTx, baseId: string, { settings, templates = [], rowLayout }: BaseExtras): void => {
  if (settings) tx.insert(baseSettings).values(settings).run()
  if (rowLayout) tx.insert(baseRowLayouts).values({ baseId, layout: rowLayout }).run()
  for (const chunk of chunksOf(templates)) tx.insert(baseTemplates).values(chunk).run()
}

const insertRows = (tx: SqliteTx, writes: readonly BaseRowWrite[]): void => {
  for (const chunk of chunksOf(writes.map(({ row }) => row))) tx.insert(baseRows).values(chunk).run()
  insertCells(tx, writes.flatMap(({ cells }) => cells))
  insertLinks(tx, writes.flatMap(({ links = [] }) => links))
}

/** Part of moving a page, and of releasing a row: the page is no longer a row. */
export const endBaseRow = (tx: SqliteTx, pageId: string): void => {
  tx.delete(baseCells).where(eq(baseCells.rowId, pageId)).run()
  tx.delete(baseLinks).where(linksOfRow(pageId)).run()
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
  async replace(base, properties, views, rows, extras = {}) {
    db.transaction((tx) => {
      removeBase(tx, base.id, true)
      insertBase(tx, base, properties, views)
      insertExtras(tx, base.id, extras)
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
  async changeSchema({ baseId, expectedVersion, now, put = [], remove = [], refill, related = [], turn }) {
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
      if (turn) {
        const links = tx.select().from(baseLinks).where(eq(baseLinks.propertyId, turn.from)).all()
        tx.delete(baseLinks).where(eq(baseLinks.propertyId, turn.from)).run()
        insertLinks(tx, links.map(({ rowId, targetId }) => ({ propertyId: turn.to, rowId: targetId, targetId: rowId })))
      }
      if (remove.length) tx.delete(baseLinks).where(inArray(baseLinks.propertyId, [...remove])).run()
      for (const record of related) {
        tx.delete(baseProperties).where(eq(baseProperties.id, record.id)).run()
        tx.insert(baseProperties).values(record).run()
      }
      for (const other of new Set(related.map((record) => record.baseId))) {
        if (other !== baseId) tx.update(bases).set({ schemaVersion: sql`${bases.schemaVersion} + 1`, updatedAt: now }).where(eq(bases.id, other)).run()
      }
      return true
    }, IMMEDIATE)
    await db.$syncAfterWrite?.()
    return written
  },

  async findSettings(baseId) {
    return db.select().from(baseSettings).where(eq(baseSettings.baseId, baseId)).get()
  },
  async saveSettings(settings) {
    db.insert(baseSettings).values({ locked: false, defaultTemplate: null, ...settings }).onConflictDoUpdate({ target: baseSettings.baseId, set: settings }).run()
    await db.$syncAfterWrite?.()
  },
  async findRowLayout(baseId) {
    return db.select().from(baseRowLayouts).where(eq(baseRowLayouts.baseId, baseId)).get()?.layout
  },
  async saveRowLayout(baseId, layout) {
    if (layout === null) db.delete(baseRowLayouts).where(eq(baseRowLayouts.baseId, baseId)).run()
    else db.insert(baseRowLayouts).values({ baseId, layout }).onConflictDoUpdate({ target: baseRowLayouts.baseId, set: { layout } }).run()
    await db.$syncAfterWrite?.()
  },
  async listTemplates(baseId) {
    return db.select().from(baseTemplates).where(eq(baseTemplates.baseId, baseId)).orderBy(asc(baseTemplates.position), asc(baseTemplates.id)).all()
  },
  async saveTemplate(template) {
    db.insert(baseTemplates).values(template).onConflictDoUpdate({ target: baseTemplates.id, set: template }).run()
    await db.$syncAfterWrite?.()
  },
  async removeTemplate(id) {
    db.transaction((tx) => {
      tx.delete(baseTemplates).where(eq(baseTemplates.id, id)).run()
      tx.update(baseSettings).set({ defaultTemplate: null }).where(eq(baseSettings.defaultTemplate, id)).run()
    })
    await db.$syncAfterWrite?.()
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
      .where(eq(baseRows.baseId, baseId)).orderBy(desc(baseRows.position)).limit(1).get()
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
  async listLinks(propertyIds, rowIds) {
    if (!propertyIds.length) return []
    const properties = inArray(baseLinks.propertyId, [...propertyIds])
    if (rowIds === undefined) return db.select().from(baseLinks).where(properties).all()
    return chunksOf(rowIds).flatMap((chunk) => db.select().from(baseLinks).where(and(properties, inArray(baseLinks.rowId, chunk))).all())
  },
  async listBackLinks(propertyIds, targetIds) {
    if (!propertyIds.length) return []
    return chunksOf(targetIds).flatMap((chunk) =>
      db.select().from(baseLinks).where(and(inArray(baseLinks.propertyId, [...propertyIds]), inArray(baseLinks.targetId, chunk))).all())
  },
  async listPropertiesOfType(type) {
    return db.select().from(baseProperties).where(eq(baseProperties.type, type)).all()
  },
  async previousRow(baseId, place, skip) {
    const row = db.select({ position: baseRows.position, id: baseRows.pageId }).from(baseRows)
      .where(and(
        eq(baseRows.baseId, baseId),
        ne(baseRows.pageId, skip),
        or(lt(baseRows.position, place.position), and(eq(baseRows.position, place.position), lt(baseRows.pageId, place.id))),
      ))
      .orderBy(desc(baseRows.position), desc(baseRows.pageId))
      .limit(1)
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
  async changeRow({ rowId, base, expectedVersion, now, updatedBy, position, cells = [], links }) {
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
      if (links) {
        clearLinks(tx, links.clear ?? [])
        for (const link of links.remove) {
          tx.delete(baseLinks).where(and(eq(baseLinks.propertyId, link.propertyId), eq(baseLinks.rowId, link.rowId), eq(baseLinks.targetId, link.targetId))).run()
        }
        const ids = [...new Set(links.add.flatMap(({ rowId: from, targetId }) => [from, targetId]))]
        const rows = new Set(chunksOf(ids).flatMap((chunk) =>
          tx.select({ id: baseRows.pageId }).from(baseRows).where(inArray(baseRows.pageId, chunk)).all().map(({ id }) => id)))
        insertLinks(tx, links.add.filter((link) => rows.has(link.rowId) && rows.has(link.targetId)))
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
