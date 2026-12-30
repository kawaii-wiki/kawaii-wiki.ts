import { spaceKeyOf } from '@kawaii-wiki/core'
import { and, asc, desc, eq, getTableColumns, inArray, isNull, like, lt, ne, or, sql } from 'drizzle-orm'
import type { DB } from '../client.ts'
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
import { isUniqueConstraintError } from '../errors.ts'
import type { SearchIndexer } from '../../services/search.ts'
import { endBaseRow, forgetPageInBases, insertBaseRow, touchBaseRow } from './bases.ts'
import { deleteReview, deleteRevision } from './revisions.ts'
import { endCoveredLinks } from './page-restrictions.ts'
import { newRevision } from './spaces.ts'
import { carriedRestrictions, isAtOrBelow, linkExclusionsFor } from '../../repositories/page-restrictions.ts'
import type { MovePagesWrite } from '../../repositories/pages.ts'
import {
  DuplicatePagePathError,
  StalePageWriteError,
  type PageReadRepository,
  type PageRevisionRecord,
  type PageWriteRepository,
} from '../../repositories/pages.ts'

export const createSqlitePageReadRepository = (db: DB): PageReadRepository => ({
  async listActive() {
    return db.select().from(pages).where(eq(pages.lifecycle, 'active')).orderBy(asc(pages.path)).all()
  },
  async listActiveSummaries() {
    const { content: _content, renderedHtml: _renderedHtml, toc: _toc, ...summary } = getTableColumns(pages)
    return db.select(summary).from(pages).where(eq(pages.lifecycle, 'active')).orderBy(asc(pages.path)).all()
  },
  async listInactive() {
    return db.select().from(pages).where(ne(pages.lifecycle, 'active')).orderBy(desc(pages.updatedAt)).all()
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
    const query = db.select(selection).from(pageRevisions).leftJoin(users, eq(users.id, pageRevisions.authorId))
    const rows = before === null
      ? query.orderBy(desc(pageRevisions.createdAt), sql`page_revisions.rowid desc`).limit(limit).all()
      : query.where(lt(pageRevisions.createdAt, before)).orderBy(desc(pageRevisions.createdAt), sql`page_revisions.rowid desc`).limit(limit).all()
    return rows.map((row) => ({ ...row, authorName: row.authorName ?? null }))
  },
  async listRedirects() {
    return db.select().from(pageRedirects).orderBy(asc(pageRedirects.fromPath)).all()
  },
  async listRevisions(pageId) {
    return db.select({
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
    }).from(pageRevisions)
      .leftJoin(users, eq(users.id, pageRevisions.authorId))
      .where(eq(pageRevisions.pageId, pageId))
      .orderBy(desc(pageRevisions.createdAt), sql`page_revisions.rowid desc`)
      .all()
      .map((row) => ({ ...row, authorName: row.authorName ?? null }))
  },
  async revisionContributors(pageId) {
    const lastContributionAt = sql<number>`max(${pageRevisions.createdAt})`
    return db.select({
      authorId: pageRevisions.authorId,
      authorName: users.name,
      revisions: sql<number>`count(*)`,
      lastContributionAt,
    }).from(pageRevisions)
      .leftJoin(users, eq(users.id, pageRevisions.authorId))
      .where(eq(pageRevisions.pageId, pageId))
      .groupBy(pageRevisions.authorId, users.name)
      .orderBy(desc(lastContributionAt), asc(users.name))
      .all()
      .map((row) => ({
        ...row,
        revisions: Number(row.revisions),
        lastContributionAt: Number(row.lastContributionAt),
      }))
  },
})

const insertRevision = (tx: { insert: DB['insert'] }, revision: PageRevisionRecord): void => {
  tx.insert(pageRevisions).values(revision).run()
}

export interface SqlitePageWriteOptions {
  readonly searchBackend?: 'fts5' | 'elasticsearch'
}

const enqueueSearchOutbox = (
  tx: { insert: DB['insert'] },
  pageId: string,
  operation: 'index' | 'delete',
): void => {
  const now = Date.now()
  tx.insert(searchOutbox).values({ pageId, operation, enqueuedAt: now, attempts: 0, nextAttemptAt: now, lastError: null }).run()
}

type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]

/** Call before the pages have their new paths. */
const carryRestrictions = (tx: Tx, { root, pages: moves }: MovePagesWrite): void => {
  const restrictions = tx.select().from(pageRestrictions).all()
  if (!restrictions.some(({ path }) => isAtOrBelow(path, root.from))) return
  // The database compares less exactly than paths do, so what it finds is compared again.
  const near = `${root.from}%`
  const movedIds = new Set(moves.map(({ pageId }) => pageId))
  const leftAt = [
    ...tx.select({ pageId: pages.id, path: pages.path }).from(pages).where(like(pages.path, near)).all(),
    ...tx.selectDistinct({ pageId: pageRevisions.pageId, path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, near)).all(),
  ].filter(({ pageId }) => !movedIds.has(pageId)).map(({ path }) => path)
  const carried = carriedRestrictions(restrictions, root, moves.map(({ oldPath }) => oldPath), leftAt)
  if (!carried.length) return
  for (const { restriction, toPath, stays } of carried) {
    if (stays) tx.insert(pageRestrictions).values({ ...restriction, id: crypto.randomUUID(), path: toPath }).run()
    else tx.update(pageRestrictions).set({ path: toPath }).where(eq(pageRestrictions.id, restriction.id)).run()
    endCoveredLinks(tx, { ...restriction, path: toPath }, Date.now())
  }
  newRevision(tx)
}

const excludeFromLinks = (tx: Tx, { pages: moves }: MovePagesWrite): void => {
  const links = tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares)
    .innerJoin(pageShareOptions, eq(pageShareOptions.token, pageShares.token))
    .where(and(isNull(pageShares.revokedAt), eq(pageShareOptions.includeSubpages, true))).all()
  const exclusions = linkExclusionsFor(links, moves)
  if (exclusions.length) tx.insert(pageShareExclusions).values(exclusions).onConflictDoNothing().run()
}

const deleteShares = (tx: Tx, tokens: readonly string[]): void => {
  if (!tokens.length) return
  tx.delete(pageShares).where(inArray(pageShares.token, [...tokens])).run()
  tx.delete(pageShareOptions).where(inArray(pageShareOptions.token, [...tokens])).run()
  tx.delete(pageShareExclusions).where(inArray(pageShareExclusions.token, [...tokens])).run()
}

/** A restriction stays as long as a page, or a version of one, is left where it holds. */
const dropEmptyRestrictions = (tx: Tx, paths: ReadonlySet<string>): void => {
  const empty = tx.select().from(pageRestrictions).all().filter(({ path }) => paths.has(path)).filter(({ path }) => ![
    ...tx.select({ path: pages.path }).from(pages).where(like(pages.path, `${path}%`)).all(),
    ...tx.selectDistinct({ path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, `${path}%`)).all(),
  ].some((left) => isAtOrBelow(left.path, path)))
  if (!empty.length) return
  tx.delete(pageRestrictions).where(inArray(pageRestrictions.id, empty.map(({ id }) => id))).run()
  newRevision(tx)
}

export const createSqlitePageWriteRepository = (
  db: DB,
  searchIndexer: SearchIndexer,
  options: SqlitePageWriteOptions = {},
): PageWriteRepository => {
  const externalSearch = options.searchBackend === 'elasticsearch'
  return ({
  async findByPath(path) {
    return db.select().from(pages).where(eq(pages.path, path)).get()
  },
  async findById(id) {
    return db.select().from(pages).where(eq(pages.id, id)).get()
  },
  async findRevision(id) {
    return db.select().from(pageRevisions).where(eq(pageRevisions.id, id)).get()
  },
  async findRedirect(path) {
    return db.select().from(pageRedirects).where(eq(pageRedirects.fromPath, path)).get()?.toPath ?? null
  },
  async writeExisting(input) {
    const page = db.transaction((tx) => {
      if (input.expectedUpdatedAt !== undefined) {
        const current = tx.select({ id: pages.id }).from(pages)
          .where(and(eq(pages.id, input.pageId), eq(pages.updatedAt, input.expectedUpdatedAt))).get()
        if (!current) throw new StalePageWriteError()
      }
      if (input.revision) insertRevision(tx, input.revision)
      if (input.revision && input.keepsText) {
        tx.insert(pageMetadataRevisions).values({ revisionId: input.revision.id, pageId: input.pageId }).run()
      }
      const changedAt = input.changes.updatedAt ?? Date.now()
      for (const userId of input.textAuthorIds ?? []) {
        tx.insert(pageTextAuthors).values({ pageId: input.pageId, userId, changedAt })
          .onConflictDoUpdate({ target: [pageTextAuthors.pageId, pageTextAuthors.userId], set: { changedAt } }).run()
      }
      tx.update(pages).set(input.changes).where(eq(pages.id, input.pageId)).run()
      if (input.editorId !== undefined) touchBaseRow(tx, input.pageId, input.editorId, input.changes.updatedAt ?? Date.now())
      const updated = tx.select().from(pages).where(eq(pages.id, input.pageId)).get()
      if (updated && externalSearch) enqueueSearchOutbox(tx, updated.id, 'index')
      else if (updated && !db.$syncAfterWrite) searchIndexer.indexPage(updated)
      return updated
    })
    if (page && db.$syncAfterWrite && !externalSearch) searchIndexer.indexPage(page)
    await db.$syncAfterWrite?.()
    return page
  },
  async create(page, revision, asRow) {
    return (await this.createAll([{ page, revision, asRow }]))[0]
  },
  async createAll(entries) {
    try {
      const created = db.transaction((tx) => entries.flatMap(({ page, revision, asRow, restrictions }) => {
        tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, page.path)).run()
        if (restrictions?.length) {
          tx.insert(pageRestrictions).values([...restrictions]).run()
          for (const restriction of restrictions) endCoveredLinks(tx, restriction, Date.now())
          newRevision(tx)
        }
        tx.insert(pages).values(page).run()
        insertRevision(tx, revision)
        if (asRow) insertBaseRow(tx, asRow)
        if (externalSearch) enqueueSearchOutbox(tx, page.id, 'index')
        else if (!db.$syncAfterWrite) searchIndexer.indexPage(page)
        return tx.select().from(pages).where(eq(pages.id, page.id)).get() ?? []
      }))
      if (db.$syncAfterWrite && !externalSearch) for (const page of created) searchIndexer.indexPage(page)
      await db.$syncAfterWrite?.()
      return created
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicatePagePathError()
      throw error
    }
  },
  async createRedirect(record) {
    db.insert(pageRedirects).values(record).run()
    await db.$syncAfterWrite?.()
  },
  async deleteRedirect(fromPath) {
    db.delete(pageRedirects).where(eq(pageRedirects.fromPath, fromPath)).run()
    await db.$syncAfterWrite?.()
  },
  async setLifecycle(input) {
    const page = db.transaction((tx) => {
      insertRevision(tx, input.revision)
      tx.update(pages).set({ lifecycle: input.lifecycle, updatedAt: input.updatedAt })
        .where(eq(pages.id, input.pageId)).run()
      const updated = tx.select().from(pages).where(eq(pages.id, input.pageId)).get()
      if (externalSearch) {
        enqueueSearchOutbox(tx, input.pageId, input.index ? 'index' : 'delete')
      } else if (!db.$syncAfterWrite) {
        if (input.index && updated) searchIndexer.indexPage(updated)
        else searchIndexer.removePage(input.pageId)
      }
      return updated
    })
    if (db.$syncAfterWrite && !externalSearch) {
      if (input.index && page) searchIndexer.indexPage(page)
      else searchIndexer.removePage(input.pageId)
    }
    await db.$syncAfterWrite?.()
    return page
  },
  async move(input) {
    const movedIds = new Set(input.pages.map(({ pageId }) => pageId))
    const changedIds = new Set([...movedIds, ...input.rewrittenPages.map(({ pageId }) => pageId)])
    try {
      const changed = db.transaction((tx) => {
        carryRestrictions(tx, input)
        excludeFromLinks(tx, input)
        for (const { pageId, oldPath, newPath, spaceKey, updatedAt, revision } of input.pages) {
          insertRevision(tx, revision)
          tx.update(pages).set({ path: newPath, spaceKey, updatedAt }).where(eq(pages.id, pageId)).run()
          tx.update(pageComments).set({ path: newPath, updatedAt }).where(eq(pageComments.pageId, pageId)).run()
          tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, newPath)).run()
          if (input.leaveRedirects) {
            tx.update(pageRedirects).set({ toPath: newPath }).where(eq(pageRedirects.toPath, oldPath)).run()
            tx.insert(pageRedirects).values({ fromPath: oldPath, toPath: newPath, createdAt: updatedAt })
              .onConflictDoUpdate({ target: pageRedirects.fromPath, set: { toPath: newPath, createdAt: updatedAt } }).run()
          } else {
            tx.delete(pageRedirects).where(or(eq(pageRedirects.toPath, oldPath), eq(pageRedirects.fromPath, oldPath))).run()
          }
          tx.update(pageShares).set({ revokedAt: updatedAt })
            .where(and(inArray(pageShares.path, [oldPath, newPath]), isNull(pageShares.revokedAt))).run()
        }
        for (const id of input.endedRows) endBaseRow(tx, id)
        for (const { pageId, revision, content, renderedHtml, toc, updatedAt } of input.rewrittenPages) {
          insertRevision(tx, revision)
          tx.update(pages).set({ content, renderedHtml, toc, updatedAt }).where(eq(pages.id, pageId)).run()
        }
        const rows = [...changedIds].flatMap((id) => tx.select().from(pages).where(eq(pages.id, id)).get() ?? [])
        for (const page of rows) {
          if (externalSearch) enqueueSearchOutbox(tx, page.id, 'index')
          else if (!db.$syncAfterWrite) searchIndexer.indexPage(page)
        }
        return rows
      })
      if (db.$syncAfterWrite && !externalSearch) for (const page of changed) searchIndexer.indexPage(page)
      await db.$syncAfterWrite?.()
      return changed.filter(({ id }) => movedIds.has(id))
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicatePagePathError()
      throw error
    }
  },
  async remove(input) {
    const page = db.transaction((tx) => {
      insertRevision(tx, input.revision)
      tx.update(pages).set({ lifecycle: 'deleted', updatedAt: input.updatedAt })
        .where(eq(pages.id, input.pageId)).run()
      tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, input.path)).run()
      tx.delete(pageRedirects).where(eq(pageRedirects.toPath, input.path)).run()
      if (externalSearch) enqueueSearchOutbox(tx, input.pageId, 'delete')
      else if (!db.$syncAfterWrite) searchIndexer.removePage(input.pageId)
      return tx.select().from(pages).where(eq(pages.id, input.pageId)).get()
    })
    if (db.$syncAfterWrite && !externalSearch) searchIndexer.removePage(input.pageId)
    await db.$syncAfterWrite?.()
    return page
  },
  async purge(pageId, path, expectedUpdatedAt) {
    db.transaction((tx) => {
      if (expectedUpdatedAt !== undefined) {
        const current = tx.select({ updatedAt: pages.updatedAt }).from(pages).where(eq(pages.id, pageId)).get()
        if (current?.updatedAt !== expectedUpdatedAt) throw new StalePageWriteError()
      }
      const paths = new Set<string>([path])
      for (const row of tx.select({ path: pageRevisions.path }).from(pageRevisions).where(eq(pageRevisions.pageId, pageId)).all()) {
        paths.add(row.path)
      }
      for (const row of tx.select({ path: pageComments.path }).from(pageComments).where(eq(pageComments.pageId, pageId)).all()) {
        paths.add(row.path)
      }
      for (const pagePath of paths) {
        tx.delete(pageAnalytics).where(eq(pageAnalytics.path, pagePath)).run()
        tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, pagePath)).run()
        tx.delete(pageRedirects).where(eq(pageRedirects.toPath, pagePath)).run()
      }
      deleteShares(tx, tx.select({ token: pageShares.token }).from(pageShares).where(eq(pageShares.path, path)).all().map(({ token }) => token))
      tx.delete(pageShareExclusions).where(eq(pageShareExclusions.pageId, pageId)).run()
      forgetPageInBases(tx, pageId)
      tx.delete(pageAssetRefs).where(eq(pageAssetRefs.pageId, pageId)).run()
      tx.delete(pageComments).where(eq(pageComments.pageId, pageId)).run()
      tx.delete(pageCommentAnchors).where(eq(pageCommentAnchors.pageId, pageId)).run()
      tx.delete(pageCommentReplies).where(eq(pageCommentReplies.pageId, pageId)).run()
      tx.delete(pageCommentSources).where(eq(pageCommentSources.pageId, pageId)).run()
      tx.delete(contentAttributions).where(eq(contentAttributions.pageId, pageId)).run()
      for (const { id } of tx.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.pageId, pageId)).all()) deleteReview(tx, id)
      tx.delete(pageExternalReviews).where(eq(pageExternalReviews.pageId, pageId)).run()
      tx.delete(pageTextAuthors).where(eq(pageTextAuthors.pageId, pageId)).run()
      tx.delete(pageMetadataRevisions).where(eq(pageMetadataRevisions.pageId, pageId)).run()
      tx.delete(pageRevisions).where(eq(pageRevisions.pageId, pageId)).run()
      tx.delete(pages).where(eq(pages.id, pageId)).run()
      dropEmptyRestrictions(tx, paths)
      if (externalSearch) enqueueSearchOutbox(tx, pageId, 'delete')
      else if (!db.$syncAfterWrite) searchIndexer.removePage(pageId)
    })
    if (db.$syncAfterWrite && !externalSearch) searchIndexer.removePage(pageId)
    await db.$syncAfterWrite?.()
  },
  async forgetSpace(key) {
    // The database compares less exactly than the keys do, so what it finds is compared again.
    const near = `${key}%`
    const isInside = (path: string): boolean => spaceKeyOf(path) === key
    db.transaction((tx) => {
      const versions = tx.select({ id: pageRevisions.id, path: pageRevisions.path }).from(pageRevisions).where(like(pageRevisions.path, near)).all()
      for (const { id } of versions.filter(({ path }) => isInside(path))) {
        for (const review of tx.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.revisionId, id)).all()) deleteReview(tx, review.id)
        deleteRevision(tx, id)
      }
      for (const { fromPath, toPath } of tx.select().from(pageRedirects).where(or(like(pageRedirects.fromPath, near), like(pageRedirects.toPath, near))).all()) {
        if (isInside(fromPath) || isInside(toPath)) tx.delete(pageRedirects).where(eq(pageRedirects.fromPath, fromPath)).run()
      }
      deleteShares(tx, tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares).where(like(pageShares.path, near)).all()
        .filter(({ path }) => isInside(path)).map(({ token }) => token))
      const restrictions = tx.select({ id: pageRestrictions.id, path: pageRestrictions.path }).from(pageRestrictions)
        .where(like(pageRestrictions.path, near)).all().filter(({ path }) => isInside(path))
      if (restrictions.length) {
        tx.delete(pageRestrictions).where(inArray(pageRestrictions.id, restrictions.map(({ id }) => id))).run()
        newRevision(tx)
      }
      for (const { path } of tx.select({ path: pageAnalytics.path }).from(pageAnalytics).where(like(pageAnalytics.path, near)).all()) {
        if (isInside(path)) tx.delete(pageAnalytics).where(eq(pageAnalytics.path, path)).run()
      }
    })
    await db.$syncAfterWrite?.()
  },
  })
}
