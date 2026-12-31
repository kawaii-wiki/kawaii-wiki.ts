import { and, asc, count, countDistinct, desc, eq, exists, getTableColumns, gt, gte, inArray, isNull, like, lt, lte, ne, or, sql, type Column, type SQL } from 'drizzle-orm'
import type { DB } from '../client.ts'
import {
  baseCells,
  baseRows,
  bases,
  contentOrigins,
  migrationItems,
  migrationJobs,
  migrationLog,
  pageComments,
  pageRedirects,
  pageReviews,
  pages,
  pageShares,
  pageTemplates,
} from '../schema.ts'
import type {
  ContentOriginRepository,
  MigrationItemFilter,
  MigrationJobGuard,
  MigrationRepository,
  PageUse,
} from '../../repositories/migrations.ts'

const { data: _data, previous: _previous, ...itemSummary } = getTableColumns(migrationItems)

const stillLooksLike = (id: string, guard: MigrationJobGuard): SQL | undefined =>
  and(
    eq(migrationJobs.id, id),
    guard.phase ? eq(migrationJobs.phase, guard.phase) : undefined,
    guard.status ? eq(migrationJobs.status, guard.status) : undefined,
    guard.claimId === null ? isNull(migrationJobs.claimId) : guard.claimId ? eq(migrationJobs.claimId, guard.claimId) : undefined,
    guard.sourceSize === undefined ? undefined : eq(migrationJobs.sourceSize, guard.sourceSize),
  )

const matching = (jobId: string, filter: MigrationItemFilter): SQL | undefined =>
  and(
    eq(migrationItems.jobId, jobId),
    filter.states ? inArray(migrationItems.state, [...filter.states]) : undefined,
    filter.kind ? eq(migrationItems.kind, filter.kind) : undefined,
    filter.action ? eq(migrationItems.action, filter.action) : undefined,
    filter.reason ? eq(migrationItems.reason, filter.reason) : undefined,
    filter.reasons ? inArray(migrationItems.reason, [...filter.reasons]) : undefined,
    filter.targetPath ? eq(migrationItems.targetPath, filter.targetPath) : undefined,
    filter.sourceHash ? eq(migrationItems.sourceHash, filter.sourceHash) : undefined,
    filter.withIssues ? gt(migrationItems.issueCount, 0) : undefined,
  )

/** SQLite/libSQL implementation of the driver-neutral migration contract. */
export const createSqliteMigrationRepository = (db: DB): MigrationRepository => {
  const synced = async <T>(result: T): Promise<T> => {
    await db.$syncAfterWrite?.()
    return result
  }
  const heldBy = (jobId: string, claimId: string) =>
    exists(db.select({ one: sql`1` }).from(migrationJobs)
      .where(and(eq(migrationJobs.id, jobId), eq(migrationJobs.claimId, claimId))))

  return {
    async insertJob(job) {
      db.insert(migrationJobs).values(job).run()
      await synced(undefined)
    },
    async findJob(id) {
      return db.select().from(migrationJobs).where(eq(migrationJobs.id, id)).get()
    },
    async listJobs(limit, offset) {
      return db.select().from(migrationJobs)
        .orderBy(desc(migrationJobs.createdAt), asc(migrationJobs.id)).limit(limit).offset(offset).all()
    },
    async countJobs() {
      return db.select({ total: count() }).from(migrationJobs).get()?.total ?? 0
    },
    async listByFingerprint(fingerprint) {
      return db.select().from(migrationJobs).where(eq(migrationJobs.fingerprint, fingerprint))
        .orderBy(desc(migrationJobs.createdAt), asc(migrationJobs.id)).all()
    },
    async changeJob(id, guard, changes) {
      const changed = db.update(migrationJobs).set(changes).where(stillLooksLike(id, guard))
        .returning({ id: migrationJobs.id }).all()
      return synced(changed.length > 0)
    },
    async listDue(now, limit) {
      return db.select().from(migrationJobs)
        .where(and(eq(migrationJobs.status, 'active'), lte(migrationJobs.nextAttemptAt, now)))
        .orderBy(asc(migrationJobs.nextAttemptAt), asc(migrationJobs.id)).limit(limit).all()
    },
    async claim(id, claimId, now, leaseUntil) {
      const claimed = db.update(migrationJobs)
        .set({ claimId, nextAttemptAt: leaseUntil, attempts: sql`${migrationJobs.attempts} + 1` })
        .where(and(eq(migrationJobs.id, id), eq(migrationJobs.status, 'active'), lte(migrationJobs.nextAttemptAt, now)))
        .returning({ id: migrationJobs.id }).all()
      return synced(claimed.length > 0)
    },
    async listIdle(before, limit) {
      return db.select().from(migrationJobs)
        .where(and(ne(migrationJobs.status, 'active'), isNull(migrationJobs.cleanedAt), lt(migrationJobs.updatedAt, before)))
        .orderBy(asc(migrationJobs.updatedAt)).limit(limit).all()
    },
    async removeJob(id) {
      db.transaction((tx) => {
        tx.delete(migrationItems).where(eq(migrationItems.jobId, id)).run()
        tx.delete(migrationLog).where(eq(migrationLog.jobId, id)).run()
        tx.delete(migrationJobs).where(eq(migrationJobs.id, id)).run()
      })
      await synced(undefined)
    },

    async addItems(jobId, claimId, items, changes) {
      const added = db.transaction((tx) => {
        const held = tx.update(migrationJobs).set(changes).where(stillLooksLike(jobId, { claimId }))
          .returning({ id: migrationJobs.id }).all()
        if (!held.length) return false
        for (const item of items) tx.insert(migrationItems).values(item).onConflictDoNothing().run()
        return true
      })
      return synced(added)
    },
    async changeItem(jobId, claimId, itemId, changes) {
      const changed = db.update(migrationItems).set(changes)
        .where(and(eq(migrationItems.id, itemId), eq(migrationItems.jobId, jobId), heldBy(jobId, claimId)))
        .returning({ id: migrationItems.id }).all()
      return synced(changed.length > 0)
    },
    async decideItem(jobId, itemId, changes) {
      const waiting = exists(db.select({ one: sql`1` }).from(migrationJobs)
        .where(stillLooksLike(jobId, { phase: 'stage', status: 'waiting' })))
      const changed = db.update(migrationItems).set(changes)
        .where(and(eq(migrationItems.id, itemId), eq(migrationItems.jobId, jobId), eq(migrationItems.state, 'staged'), waiting))
        .returning({ id: migrationItems.id }).all()
      return synced(changed.length > 0)
    },
    async retryItems(jobId, now) {
      const retried = db.update(migrationItems).set({ state: 'staged', reason: null, message: null, updatedAt: now })
        .where(and(
          eq(migrationItems.jobId, jobId),
          eq(migrationItems.state, 'failed'),
          eq(migrationItems.retryable, true),
          ne(migrationItems.action, 'none'),
        ))
        .returning({ id: migrationItems.id }).all()
      return synced(retried.length)
    },
    async clearItems(jobId) {
      db.update(migrationItems).set({ data: '', previous: null }).where(eq(migrationItems.jobId, jobId)).run()
      await synced(undefined)
    },
    async removeItems(jobId, claimId, position = 0) {
      const removed = db.transaction((tx) => {
        const held = tx.select({ id: migrationJobs.id }).from(migrationJobs).where(stillLooksLike(jobId, { claimId })).get()
        if (held) tx.delete(migrationItems).where(and(eq(migrationItems.jobId, jobId), gte(migrationItems.position, position))).run()
        return Boolean(held)
      })
      return synced(removed)
    },
    async findItem(id) {
      return db.select().from(migrationItems).where(eq(migrationItems.id, id)).get()
    },
    async findItems(ids) {
      return ids.length ? db.select(itemSummary).from(migrationItems).where(inArray(migrationItems.id, [...ids])).all() : []
    },
    async isPathTaken(jobId, path, exceptItemId) {
      return db.select({ id: migrationItems.id }).from(migrationItems).where(and(
        eq(migrationItems.jobId, jobId),
        eq(migrationItems.targetPath, path),
        eq(migrationItems.kind, 'page'),
        ne(migrationItems.id, exceptItemId),
      )).get() !== undefined
    },
    async listItems(jobId, filter, { after = -1, offset = 0, limit }) {
      return db.select(itemSummary).from(migrationItems)
        .where(and(matching(jobId, filter), gt(migrationItems.position, after)))
        .orderBy(asc(migrationItems.position)).limit(limit).offset(offset).all()
    },
    async countItems(jobId) {
      const { kind, state, action, fidelity, reason, retryable } = migrationItems
      return db.select({
        kind, state, action, fidelity, reason, retryable, items: count(), bytes: sql<number>`sum(${migrationItems.size})`,
      }).from(migrationItems)
        .where(eq(migrationItems.jobId, jobId))
        .groupBy(kind, state, action, fidelity, reason, retryable)
        .all()
    },

    async addLog(entry) {
      db.insert(migrationLog).values(entry).run()
      await synced(undefined)
    },
    async listLog(jobId, afterId, limit) {
      return db.select().from(migrationLog)
        .where(and(eq(migrationLog.jobId, jobId), gt(migrationLog.id, afterId)))
        .orderBy(asc(migrationLog.id)).limit(limit).all()
    },

    async usesOfPage(pageId, path) {
      const uses: PageUse[] = []
      if (db.select({ id: pageComments.id }).from(pageComments).where(eq(pageComments.pageId, pageId)).limit(1).get()) uses.push('comment')
      if (db.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.pageId, pageId)).limit(1).get()) uses.push('review')
      if (db.select({ path: pageShares.path }).from(pageShares).where(and(eq(pageShares.path, path), isNull(pageShares.revokedAt))).limit(1).get()) uses.push('share')
      if (db.select({ path: pageRedirects.toPath }).from(pageRedirects).where(eq(pageRedirects.toPath, path)).limit(1).get()) uses.push('redirect')
      if (db.select({ id: bases.id }).from(bases).where(eq(bases.pageId, pageId)).limit(1).get()
        || db.select({ id: baseRows.pageId }).from(baseRows).where(eq(baseRows.pageId, pageId)).limit(1).get()) uses.push('base')
      return uses
    },
    async isFileMentioned(assetId) {
      const names = (column: Column): SQL => like(column, `%${assetId}%`)
      return db.select({ id: pages.id }).from(pages)
        .where(or(names(pages.coverUrl), and(ne(pages.lifecycle, 'active'), names(pages.content)))).limit(1).get() !== undefined
        || db.select({ id: pageComments.id }).from(pageComments).where(names(pageComments.body)).limit(1).get() !== undefined
        || db.select({ id: pageTemplates.id }).from(pageTemplates).where(names(pageTemplates.content)).limit(1).get() !== undefined
        || db.select({ id: baseCells.rowId }).from(baseCells).where(names(baseCells.value)).limit(1).get() !== undefined
    },
  }
}

/** SQLite/libSQL implementation of the driver-neutral origin contract. */
export const createSqliteContentOriginRepository = (db: DB): ContentOriginRepository => ({
  async find(ids) {
    return ids.length ? db.select().from(contentOrigins).where(inArray(contentOrigins.id, [...ids])).all() : []
  },
  async listByTargets(targetIds) {
    return targetIds.length
      ? db.select().from(contentOrigins).where(inArray(contentOrigins.targetId, [...targetIds])).orderBy(asc(contentOrigins.id)).all()
      : []
  },
  async listSources() {
    const { source, kind, importedAt, targetId } = contentOrigins
    return db.select({ source, kind, items: countDistinct(targetId), importedAt: sql<number>`max(${importedAt})` }).from(contentOrigins).groupBy(source, kind).all()
  },
  async listBySource(source, kind) {
    return db.select().from(contentOrigins).where(and(eq(contentOrigins.source, source), eq(contentOrigins.kind, kind)))
      .orderBy(asc(contentOrigins.id)).all()
  },
  async save(record) {
    const { id: _id, ...changes } = record
    db.insert(contentOrigins).values(record).onConflictDoUpdate({ target: contentOrigins.id, set: changes }).run()
    await db.$syncAfterWrite?.()
  },
  async remove(id) {
    db.delete(contentOrigins).where(eq(contentOrigins.id, id)).run()
    await db.$syncAfterWrite?.()
  },
})
