/** PostgreSQL implementation of the driver-neutral search in the values of Bases. */
import { and, asc, eq, gt, inArray, lte, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { PostgresDb } from '../client.ts'
import { baseCells, baseProperties, baseRows, bases, pages, users } from '../schema.ts'
import type { BaseSearchRepository } from '../../../repositories/base-search.ts'
import { escapeLike } from '../../../services/search-support.ts'

/** Statements have a limited number of parameters, and long lists are slow to plan. */
const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

const holds = (column: SQLWrapper, needle: string): SQL => sql`lower(${column}) LIKE ${`%${escapeLike(needle.toLowerCase())}%`}`

const holdsAny = (column: SQLWrapper, needles: readonly string[]): SQL | undefined => or(...needles.map((needle) => holds(column, needle)))

export const createPostgresBaseSearchRepository = (db: PostgresDb): BaseSearchRepository => ({
  async properties(types) {
    return db.select().from(baseProperties).where(inArray(baseProperties.type, [...types]))
      .orderBy(asc(baseProperties.position), asc(baseProperties.id))
  },
  async rowsAfter(after, limit) {
    return db.select({ id: baseRows.pageId, baseId: baseRows.baseId }).from(baseRows)
      .where(gt(baseRows.pageId, after)).orderBy(asc(baseRows.pageId)).limit(limit)
  },
  async cellsBetween(after, upto, needles) {
    return db.select().from(baseCells)
      .where(and(gt(baseCells.rowId, after), lte(baseCells.rowId, upto), holdsAny(baseCells.value, needles)))
  },
  async pagesAfter(after, limit) {
    return db.select({ id: pages.id, path: pages.path, title: pages.title, lifecycle: pages.lifecycle }).from(pages)
      .where(gt(pages.id, after)).orderBy(asc(pages.id)).limit(limit)
  },
  async rows(rowIds) {
    const home = alias(pages, 'base_home')
    const found = []
    for (const chunk of chunksOf(rowIds)) {
      found.push(...await db.select({
        id: baseRows.pageId, baseId: baseRows.baseId, basePath: home.path,
        path: pages.path, title: pages.title, icon: pages.icon, coverUrl: pages.coverUrl, coverPosition: pages.coverPosition,
        description: pages.description, labels: pages.labels, status: pages.status, spaceKey: pages.spaceKey, locale: pages.locale,
        authorId: pages.authorId, authorName: users.name, updatedAt: pages.updatedAt,
      }).from(baseRows)
        .innerJoin(pages, eq(pages.id, baseRows.pageId))
        .innerJoin(bases, eq(bases.id, baseRows.baseId))
        .innerJoin(home, eq(home.id, bases.pageId))
        .leftJoin(users, eq(users.id, pages.authorId))
        .where(and(inArray(baseRows.pageId, chunk), eq(pages.lifecycle, 'active'), eq(home.lifecycle, 'active'))))
    }
    return found
  },
  async textsHolding(pageIds, needles) {
    const found = []
    for (const chunk of chunksOf(pageIds)) {
      found.push(...await db.select({ id: pages.id, content: pages.content }).from(pages)
        .where(and(inArray(pages.id, chunk), holdsAny(pages.content, needles))))
    }
    return found
  },
})
