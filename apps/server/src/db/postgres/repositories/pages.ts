import { spaceKeyOf } from '@kawaii-wiki/core'
import { and, asc, desc, eq, getTableColumns, inArray, isNull, like, lt, ne, or, sql } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { SearchIndexer } from '../../../services/search.ts'
import type { PostgresDb } from '../client.ts'
import {
  pageAnalytics,
  pageAssetRefs,
  pageCommentAnchors,
  pageCommentReplies,
  contentAttributions,
  pageComments,
  pageCommentSources,
  pageExternalReviews,
  pageRedirects,
  pageReviews,
  pageRevisions,
  pages,
  pageRestrictions,
  pageShareExclusions,
  pageShareOptions,
  pageShares,
  pageMetadataRevisions,
  pageTextAuthors,
  searchOutbox,
  users,
} from '../schema.ts'
import { endBaseRow, forgetPageInBases, insertBaseRow, touchBaseRow } from './bases.ts'
import { deleteReview, deleteRevision } from './revisions.ts'
import { endCoveredLinks } from './page-restrictions.ts'
import { newRevision } from './spaces.ts'
import { carriedRestrictions, isAtOrBelow, linkExclusionsFor } from '../../../repositories/page-restrictions.ts'
import type { MovePagesWrite } from '../../../repositories/pages.ts'
import {
  DuplicatePagePathError,
  StalePageWriteError,
  type PageReadRepository,
  type PageRecord,
  type PageRevisionRecord,
  type PageWriteRepository,
} from '../../../repositories/pages.ts'

type PgTx = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

const insertRevision = (tx: PgTx, revision: PageRevisionRecord): Promise<unknown> =>
  tx.insert(pageRevisions).values(revision)

const enqueueSearchOutbox = async (tx: PgTx, pageId: string, operation: 'index' | 'delete'): Promise<void> => {
  const now = Date.now()
  await tx.insert(searchOutbox).values({ pageId, operation, enqueuedAt: now, attempts: 0, nextAttemptAt: now, lastError: null })
}

export interface PostgresPageWriteOptions {
  readonly searchBackend?: 'fts5' | 'elasticsearch'
}

// SQLite tie-broke revision order on rowid; Postgres has none, so fall back to
// the revision id for a stable, deterministic secondary order.
const revisionOrder = [desc(pageRevisions.createdAt), desc(pageRevisions.id)] as const

/** PostgreSQL implementation of the driver-neutral page-read contract. */
export const createPostgresPageReadRepository = (db: PostgresDb): PageReadRepository => ({
  async listActive() {
    return db.select().from(pages).where(eq(pages.lifecycle, 'active')).orderBy(asc(pages.path))
  },

  async listActiveSummaries() {
    const { content: _content, renderedHtml: _renderedHtml, toc: _toc, ...summary } = getTableColumns(pages)
    return db.select(summary).from(pages).where(eq(pages.lifecycle, 'active')).orderBy(asc(pages.path))
  },

  async listInactive() {
    return db.select().from(pages).where(ne(pages.lifecycle, 'active')).orderBy(desc(pages.updatedAt))
  },

  async listRecentRevisions(before, limit) {
    const selection = {
      id: pageRevisions.id,
      pageId: pageRevisions.pageId,
      path: pageRevisions.path,
      title: pageRevisions.title,
      authorId: pageRevisions.authorId,
      authorName: users.name,
      action: pageRevisions.action,
      createdAt: pageRevisions.createdAt,
    }
    const base = db.select(selection).from(pageRevisions).leftJoin(users, eq(users.id, pageRevisions.authorId))
    const filtered = before === null ? base : base.where(lt(pageRevisions.createdAt, before))
    const rows = await filtered.orderBy(...revisionOrder).limit(limit)
    return rows.map((row) => ({ ...row, authorName: row.authorName ?? null }))
  },

  async listRedirects() {
    return db.select().from(pageRedirects).orderBy(asc(pageRedirects.fromPath))
  },

  async listRevisions(pageId) {
    const rows = await db
      .select({
        id: pageRevisions.id,
        pageId: pageRevisions.pageId,
        path: pageRevisions.path,
        title: pageRevisions.title,
        description: pageRevisions.description,
        content: pageRevisions.content,
        authorId: pageRevisions.authorId,
        authorName: users.name,
        action: pageRevisions.action,
        createdAt: pageRevisions.createdAt,
      })
      .from(pageRevisions)
      .leftJoin(users, eq(users.id, pageRevisions.authorId))
      .where(eq(pageRevisions.pageId, pageId))
      .orderBy(...revisionOrder)
    return rows.map((row) => ({ ...row, authorName: row.authorName ?? null }))
  },

  async revisionContributors(pageId) {
    const lastContributionAt = sql<number>`max(${pageRevisions.createdAt})`
    const rows = await db
      .select({
        authorId: pageRevisions.authorId,
        authorName: users.name,
        revisions: sql<number>`count(*)`,
        lastContributionAt,
      })
      .from(pageRevisions)
      .leftJoin(users, eq(users.id, pageRevisions.authorId))
      .where(eq(pageRevisions.pageId, pageId))
      .groupBy(pageRevisions.authorId, users.name)
      .orderBy(desc(lastContributionAt), asc(users.name))
    return rows.map((row) => ({
      ...row,
      revisions: Number(row.revisions),
      lastContributionAt: Number(row.lastContributionAt),
    }))
  },
})

/** Call before the pages have their new paths. */
const carryRestrictions = async (tx: PgTx, { root, pages: moves }: MovePagesWrite): Promise<void> => {
  const restrictions = await tx.select().from(pageRestrictions)
  if (!restrictions.some(({ path }) => isAtOrBelow(path, root.from))) return
  // The database compares less exactly than paths do, so what it finds is compared again.
  const near = `${root.from}%`
  const movedIds = new Set(moves.map(({ pageId }) => pageId))
  const leftAt = [
    ...await tx.select({ pageId: pages.id, path: pages.path }).from(pages).where(like(pages.path, near)),
    ...await tx.selectDistinct({ pageId: pageRevisions.pageId, path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, near)),
  ].filter(({ pageId }) => !movedIds.has(pageId)).map(({ path }) => path)
  const carried = carriedRestrictions(restrictions, root, moves.map(({ oldPath }) => oldPath), leftAt)
  if (!carried.length) return
  for (const { restriction, toPath, stays } of carried) {
    if (stays) await tx.insert(pageRestrictions).values({ ...restriction, id: crypto.randomUUID(), path: toPath })
    else await tx.update(pageRestrictions).set({ path: toPath }).where(eq(pageRestrictions.id, restriction.id))
    await endCoveredLinks(tx, { ...restriction, path: toPath }, Date.now())
  }
  await newRevision(tx)
}

const excludeFromLinks = async (tx: PgTx, { pages: moves }: MovePagesWrite): Promise<void> => {
  const links = await tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares)
    .innerJoin(pageShareOptions, eq(pageShareOptions.token, pageShares.token))
    .where(and(isNull(pageShares.revokedAt), eq(pageShareOptions.includeSubpages, true)))
  const exclusions = linkExclusionsFor(links, moves)
  if (exclusions.length) await tx.insert(pageShareExclusions).values(exclusions).onConflictDoNothing()
}

const deleteShares = async (tx: PgTx, tokens: readonly string[]): Promise<void> => {
  if (!tokens.length) return
  await tx.delete(pageShares).where(inArray(pageShares.token, [...tokens]))
  await tx.delete(pageShareOptions).where(inArray(pageShareOptions.token, [...tokens]))
  await tx.delete(pageShareExclusions).where(inArray(pageShareExclusions.token, [...tokens]))
}

/** A restriction stays as long as a page, or a version of one, is left where it holds. */
const dropEmptyRestrictions = async (tx: PgTx, paths: ReadonlySet<string>): Promise<void> => {
  const empty: string[] = []
  for (const { id, path } of (await tx.select().from(pageRestrictions)).filter((restriction) => paths.has(restriction.path))) {
    const left = [
      ...await tx.select({ path: pages.path }).from(pages).where(like(pages.path, `${path}%`)),
      ...await tx.selectDistinct({ path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, `${path}%`)),
    ]
    if (!left.some((at) => isAtOrBelow(at.path, path))) empty.push(id)
  }
  if (!empty.length) return
  await tx.delete(pageRestrictions).where(inArray(pageRestrictions.id, empty))
  await newRevision(tx)
}

/**
 * PostgreSQL implementation of the driver-neutral page-write contract.
 *
 * Unlike the libSQL embedded replica, Postgres writes are immediately visible,
 * so there is no `$syncAfterWrite` dance: each mutation runs in a transaction
 * and the built-in search index is updated once after commit. Elasticsearch
 * mode instead writes its outbox operation inside the same transaction.
 */
export const createPostgresPageWriteRepository = (
  db: PostgresDb,
  searchIndexer: SearchIndexer,
  options: PostgresPageWriteOptions = {},
): PageWriteRepository => {
  const externalSearch = options.searchBackend === 'elasticsearch'
  return {
  async findByPath(path) {
    const [row] = await db.select().from(pages).where(eq(pages.path, path)).limit(1)
    return row
  },

  async findById(id) {
    const [row] = await db.select().from(pages).where(eq(pages.id, id)).limit(1)
    return row
  },

  async findRevision(id) {
    const [row] = await db.select().from(pageRevisions).where(eq(pageRevisions.id, id)).limit(1)
    return row
  },

  async findRedirect(path) {
    const [row] = await db.select().from(pageRedirects).where(eq(pageRedirects.fromPath, path)).limit(1)
    return row?.toPath ?? null
  },

  async writeExisting(input) {
    const page = await db.transaction(async (tx) => {
      if (input.expectedUpdatedAt !== undefined) {
        // The row lock makes a concurrent writer wait, and then see the new version.
        const [current] = await tx.select({ updatedAt: pages.updatedAt }).from(pages)
          .where(eq(pages.id, input.pageId)).limit(1).for('update')
        if (current?.updatedAt !== input.expectedUpdatedAt) throw new StalePageWriteError()
      }
      if (input.revision) await insertRevision(tx, input.revision)
      if (input.revision && input.keepsText) {
        await tx.insert(pageMetadataRevisions).values({ revisionId: input.revision.id, pageId: input.pageId })
      }
      const changedAt = input.changes.updatedAt ?? Date.now()
      for (const userId of input.textAuthorIds ?? []) {
        await tx.insert(pageTextAuthors).values({ pageId: input.pageId, userId, changedAt })
          .onConflictDoUpdate({ target: [pageTextAuthors.pageId, pageTextAuthors.userId], set: { changedAt } })
      }
      await tx.update(pages).set(input.changes).where(eq(pages.id, input.pageId))
      if (input.editorId !== undefined) await touchBaseRow(tx, input.pageId, input.editorId, input.changes.updatedAt ?? Date.now())
      const [updated] = await tx.select().from(pages).where(eq(pages.id, input.pageId)).limit(1)
      if (updated && externalSearch) await enqueueSearchOutbox(tx, updated.id, 'index')
      return updated
    })
    if (page && !externalSearch) await searchIndexer.indexPage(page)
    return page
  },

  async create(page, revision, asRow) {
    return (await this.createAll([{ page, revision, asRow }]))[0]
  },

  async createAll(entries) {
    try {
      const created = await db.transaction(async (tx) => {
        const rows: PageRecord[] = []
        for (const { page, revision, asRow, restrictions } of entries) {
          await tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, page.path))
          if (restrictions?.length) {
            await tx.insert(pageRestrictions).values([...restrictions])
            for (const restriction of restrictions) await endCoveredLinks(tx, restriction, Date.now())
            await newRevision(tx)
          }
          await tx.insert(pages).values(page)
          await insertRevision(tx, revision)
          if (asRow) await insertBaseRow(tx, asRow)
          const [row] = await tx.select().from(pages).where(eq(pages.id, page.id)).limit(1)
          if (!row) continue
          rows.push(row)
          if (externalSearch) await enqueueSearchOutbox(tx, row.id, 'index')
        }
        return rows
      })
      if (!externalSearch) for (const page of created) await searchIndexer.indexPage(page)
      return created
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicatePagePathError()
      throw error
    }
  },

  async createRedirect(record) {
    await db.insert(pageRedirects).values(record)
  },

  async deleteRedirect(fromPath) {
    await db.delete(pageRedirects).where(eq(pageRedirects.fromPath, fromPath))
  },

  async setLifecycle(input) {
    const page = await db.transaction(async (tx) => {
      await insertRevision(tx, input.revision)
      await tx.update(pages).set({ lifecycle: input.lifecycle, updatedAt: input.updatedAt }).where(eq(pages.id, input.pageId))
      const [updated] = await tx.select().from(pages).where(eq(pages.id, input.pageId)).limit(1)
      if (externalSearch) await enqueueSearchOutbox(tx, input.pageId, input.index ? 'index' : 'delete')
      return updated
    })
    if (!externalSearch) {
      if (input.index && page) await searchIndexer.indexPage(page)
      else await searchIndexer.removePage(input.pageId)
    }
    return page
  },

  async move(input) {
    const movedIds = new Set(input.pages.map(({ pageId }) => pageId))
    const changedIds = new Set([...movedIds, ...input.rewrittenPages.map(({ pageId }) => pageId)])
    try {
      const changed = await db.transaction(async (tx) => {
        await carryRestrictions(tx, input)
        await excludeFromLinks(tx, input)
        for (const { pageId, oldPath, newPath, spaceKey, updatedAt, revision } of input.pages) {
          await insertRevision(tx, revision)
          await tx.update(pages).set({ path: newPath, spaceKey, updatedAt }).where(eq(pages.id, pageId))
          await tx.update(pageComments).set({ path: newPath, updatedAt }).where(eq(pageComments.pageId, pageId))
          await tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, newPath))
          if (input.leaveRedirects) {
            await tx.update(pageRedirects).set({ toPath: newPath }).where(eq(pageRedirects.toPath, oldPath))
            await tx.insert(pageRedirects).values({ fromPath: oldPath, toPath: newPath, createdAt: updatedAt })
              .onConflictDoUpdate({ target: pageRedirects.fromPath, set: { toPath: newPath, createdAt: updatedAt } })
          } else {
            await tx.delete(pageRedirects).where(or(eq(pageRedirects.toPath, oldPath), eq(pageRedirects.fromPath, oldPath)))
          }
          await tx.update(pageShares).set({ revokedAt: updatedAt })
            .where(and(inArray(pageShares.path, [oldPath, newPath]), isNull(pageShares.revokedAt)))
        }
        for (const id of input.endedRows) await endBaseRow(tx, id)
        for (const { pageId, revision, content, renderedHtml, toc, updatedAt } of input.rewrittenPages) {
          await insertRevision(tx, revision)
          await tx.update(pages).set({ content, renderedHtml, toc, updatedAt }).where(eq(pages.id, pageId))
        }
        const rows: PageRecord[] = []
        for (const id of changedIds) {
          const [page] = await tx.select().from(pages).where(eq(pages.id, id)).limit(1)
          if (!page) continue
          rows.push(page)
          if (externalSearch) await enqueueSearchOutbox(tx, page.id, 'index')
        }
        return rows
      })
      if (!externalSearch) for (const page of changed) await searchIndexer.indexPage(page)
      return changed.filter(({ id }) => movedIds.has(id))
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicatePagePathError()
      throw error
    }
  },

  async remove(input) {
    const page = await db.transaction(async (tx) => {
      await insertRevision(tx, input.revision)
      await tx.update(pages).set({ lifecycle: 'deleted', updatedAt: input.updatedAt }).where(eq(pages.id, input.pageId))
      await tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, input.path))
      await tx.delete(pageRedirects).where(eq(pageRedirects.toPath, input.path))
      const [updated] = await tx.select().from(pages).where(eq(pages.id, input.pageId)).limit(1)
      if (externalSearch) await enqueueSearchOutbox(tx, input.pageId, 'delete')
      return updated
    })
    if (!externalSearch) await searchIndexer.removePage(input.pageId)
    return page
  },

  async purge(pageId, path, expectedUpdatedAt) {
    await db.transaction(async (tx) => {
      if (expectedUpdatedAt !== undefined) {
        const [current] = await tx.select({ updatedAt: pages.updatedAt }).from(pages)
          .where(eq(pages.id, pageId)).limit(1).for('update')
        if (current?.updatedAt !== expectedUpdatedAt) throw new StalePageWriteError()
      }
      const paths = new Set<string>([path])
      for (const row of await tx.select({ path: pageRevisions.path }).from(pageRevisions).where(eq(pageRevisions.pageId, pageId))) {
        paths.add(row.path)
      }
      for (const row of await tx.select({ path: pageComments.path }).from(pageComments).where(eq(pageComments.pageId, pageId))) {
        paths.add(row.path)
      }
      for (const pagePath of paths) {
        await tx.delete(pageAnalytics).where(eq(pageAnalytics.path, pagePath))
        await tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, pagePath))
        await tx.delete(pageRedirects).where(eq(pageRedirects.toPath, pagePath))
      }
      await deleteShares(tx, (await tx.select({ token: pageShares.token }).from(pageShares).where(eq(pageShares.path, path))).map(({ token }) => token))
      await tx.delete(pageShareExclusions).where(eq(pageShareExclusions.pageId, pageId))
      await forgetPageInBases(tx, pageId)
      await tx.delete(pageAssetRefs).where(eq(pageAssetRefs.pageId, pageId))
      await tx.delete(pageComments).where(eq(pageComments.pageId, pageId))
      await tx.delete(pageCommentAnchors).where(eq(pageCommentAnchors.pageId, pageId))
      await tx.delete(pageCommentReplies).where(eq(pageCommentReplies.pageId, pageId))
      await tx.delete(pageCommentSources).where(eq(pageCommentSources.pageId, pageId))
      await tx.delete(contentAttributions).where(eq(contentAttributions.pageId, pageId))
      for (const { id } of await tx.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.pageId, pageId))) await deleteReview(tx, id)
      await tx.delete(pageExternalReviews).where(eq(pageExternalReviews.pageId, pageId))
      await tx.delete(pageTextAuthors).where(eq(pageTextAuthors.pageId, pageId))
      await tx.delete(pageMetadataRevisions).where(eq(pageMetadataRevisions.pageId, pageId))
      await tx.delete(pageRevisions).where(eq(pageRevisions.pageId, pageId))
      await tx.delete(pages).where(eq(pages.id, pageId))
      await dropEmptyRestrictions(tx, paths)
      if (externalSearch) await enqueueSearchOutbox(tx, pageId, 'delete')
    })
    if (!externalSearch) await searchIndexer.removePage(pageId)
  },
  async forgetSpace(key) {
    // The database compares less exactly than the keys do, so what it finds is compared again.
    const near = `${key}%`
    const isInside = (path: string): boolean => spaceKeyOf(path) === key
    await db.transaction(async (tx) => {
      const versions = await tx.select({ id: pageRevisions.id, path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, near))
      for (const { id } of versions.filter(({ path }) => isInside(path))) {
        for (const review of await tx.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.revisionId, id))) await deleteReview(tx, review.id)
        await deleteRevision(tx, id)
      }
      for (const { fromPath, toPath } of await tx.select().from(pageRedirects).where(or(like(pageRedirects.fromPath, near), like(pageRedirects.toPath, near)))) {
        if (isInside(fromPath) || isInside(toPath)) await tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, fromPath))
      }
      await deleteShares(tx, (await tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares).where(like(pageShares.path, near)))
        .filter(({ path }) => isInside(path)).map(({ token }) => token))
      const restrictions = (await tx.select({ id: pageRestrictions.id, path: pageRestrictions.path }).from(pageRestrictions)
        .where(like(pageRestrictions.path, near))).filter(({ path }) => isInside(path))
      if (restrictions.length) {
        await tx.delete(pageRestrictions).where(inArray(pageRestrictions.id, restrictions.map(({ id }) => id)))
        await newRevision(tx)
      }
      for (const { path } of await tx.select({ path: pageAnalytics.path }).from(pageAnalytics).where(like(pageAnalytics.path, near))) {
        if (isInside(path)) await tx.delete(pageAnalytics).where(eq(pageAnalytics.path, path))
      }
    })
  },
  }
}
