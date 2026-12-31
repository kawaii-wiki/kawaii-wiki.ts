/** SQLite/libSQL implementation of the driver-neutral search in the values of Bases. */
import { and, asc, eq, inArray, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { DB } from '../client.ts'
import { baseCells, baseProperties, baseRows, bases, pages, users } from '../schema.ts'
import type { BaseSearchRepository } from '../../repositories/base-search.ts'
import { escapeLike } from '../../services/search-support.ts'

/** Statements have a limited number of parameters, and long lists are slow to plan. */
const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

/** SQLite folds the case of ASCII only. What else has two cases is left to the caller to find. */
const canFold = (needle: string): boolean => /^[\x00-\x7f]*$/.test(needle) || needle.toUpperCase() === needle.toLowerCase()

const holds = (column: SQLWrapper, needle: string): SQL | undefined =>
  canFold(needle) ? sql`lower(${column}) LIKE ${`%${escapeLike(needle.toLowerCase())}%`} ESCAPE '\\'` : undefined

/** `undefined` leaves the choice to the caller, so one needle like that opens it for all. */
const holdsAny = (column: SQLWrapper, needles: readonly string[]): SQL | undefined =>
  needles.every(canFold) ? or(...needles.map((needle) => holds(column, needle))) : undefined

export const createSqliteBaseSearchRepository = (db: DB): BaseSearchRepository => ({
  async properties(types) {
    return db.select().from(baseProperties).where(inArray(baseProperties.type, [...types]))
      .orderBy(asc(baseProperties.position), asc(baseProperties.id)).all()
  },
  async cellsHolding(propertyIds, needles) {
    if (!needles.length) return []
    const found = []
    for (const chunk of chunksOf(propertyIds)) {
      found.push(...db.select().from(baseCells).where(and(inArray(baseCells.propertyId, chunk), holdsAny(baseCells.value, needles))).all())
    }
    return found
  },
  async pagesTitled(needle) {
    return db.select({ id: pages.id, path: pages.path, title: pages.title }).from(pages)
      .where(and(eq(pages.lifecycle, 'active'), holds(pages.title, needle))).all()
  },
  async rows(rowIds) {
    const home = alias(pages, 'base_home')
    const found = []
    for (const chunk of chunksOf(rowIds)) {
      found.push(...db.select({
        id: baseRows.pageId, baseId: baseRows.baseId, basePath: home.path,
        path: pages.path, title: pages.title, icon: pages.icon, coverUrl: pages.coverUrl, coverPosition: pages.coverPosition,
        description: pages.description, labels: pages.labels, status: pages.status, spaceKey: pages.spaceKey, locale: pages.locale,
        authorId: pages.authorId, authorName: users.name, updatedAt: pages.updatedAt,
      }).from(baseRows)
        .innerJoin(pages, eq(pages.id, baseRows.pageId))
        .innerJoin(bases, eq(bases.id, baseRows.baseId))
        .innerJoin(home, eq(home.id, bases.pageId))
        .leftJoin(users, eq(users.id, pages.authorId))
        .where(and(inArray(baseRows.pageId, chunk), eq(pages.lifecycle, 'active'), eq(home.lifecycle, 'active'))).all())
    }
    return found
  },
  async textsHolding(pageIds, needle) {
    const found = []
    for (const chunk of chunksOf(pageIds)) {
      found.push(...db.select({ id: pages.id, content: pages.content }).from(pages)
        .where(and(inArray(pages.id, chunk), holds(pages.content, needle))).all())
    }
    return found
  },
})
