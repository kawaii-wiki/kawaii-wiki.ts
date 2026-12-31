import { and, asc, count, countDistinct, desc, eq, exists, getTableColumns, gt, gte, inArray, isNull, like, lt, lte, ne, or, sql, type Column, type SQL } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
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
} from '../../../repositories/migrations.ts'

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

/** PostgreSQL implementation of the driver-neutral migration contract. */
export const createPostgresMigrationRepository = (db: PostgresDb): MigrationRepository => {
  const heldBy = (jobId: string, claimId: string) =>
    exists(db.select({ one: sql`1` }).from(migrationJobs)
      .where(and(eq(migrationJobs.id, jobId), eq(migrationJobs.claimId, claimId))))

  return {
    async insertJob(job) {
      await db.insert(migrationJobs).values(job)
    },
    async findJob(id) {
      const [job] = await db.select().from(migrationJobs).where(eq(migrationJobs.id, id))
      return job
    },
    async listJobs(limit, offset) {
      return db.select().from(migrationJobs)
        .orderBy(desc(migrationJobs.createdAt), asc(migrationJobs.id)).limit(limit).offset(offset)
    },
    async countJobs() {
      const [row] = await db.select({ total: count() }).from(migrationJobs)
      return row?.total ?? 0
    },
    async listByFingerprint(fingerprint) {
      return db.select().from(migrationJobs).where(eq(migrationJobs.fingerprint, fingerprint))
        .orderBy(desc(migrationJobs.createdAt), asc(migrationJobs.id))
    },
    async changeJob(id, guard, changes) {
      const changed = await db.update(migrationJobs).set(changes).where(stillLooksLike(id, guard))
        .returning({ id: migrationJobs.id })
      return changed.length > 0
    },
    async listDue(now, limit) {
      return db.select().from(migrationJobs)
        .where(and(eq(migrationJobs.status, 'active'), lte(migrationJobs.nextAttemptAt, now)))
        .orderBy(asc(migrationJobs.nextAttemptAt), asc(migrationJobs.id)).limit(limit)
    },
    async claim(id, claimId, now, leaseUntil) {
      const claimed = await db.update(migrationJobs)
        .set({ claimId, nextAttemptAt: leaseUntil, attempts: sql`${migrationJobs.attempts} + 1` })
        .where(and(eq(migrationJobs.id, id), eq(migrationJobs.status, 'active'), lte(migrationJobs.nextAttemptAt, now)))
        .returning({ id: migrationJobs.id })
      return claimed.length > 0
    },
    async listIdle(before, limit) {
      return db.select().from(migrationJobs)
        .where(and(ne(migrationJobs.status, 'active'), isNull(migrationJobs.cleanedAt), lt(migrationJobs.updatedAt, before)))
        .orderBy(asc(migrationJobs.updatedAt)).limit(limit)
    },
    async removeJob(id) {
      await db.transaction(async (tx) => {
        await tx.delete(migrationItems).where(eq(migrationItems.jobId, id))
        await tx.delete(migrationLog).where(eq(migrationLog.jobId, id))
        await tx.delete(migrationJobs).where(eq(migrationJobs.id, id))
      })
    },

    async addItems(jobId, claimId, items, changes) {
      return db.transaction(async (tx) => {
        const held = await tx.update(migrationJobs).set(changes).where(stillLooksLike(jobId, { claimId }))
          .returning({ id: migrationJobs.id })
        if (!held.length) return false
        for (const item of items) await tx.insert(migrationItems).values(item).onConflictDoNothing()
        return true
      })
    },
    async changeItem(jobId, claimId, itemId, changes) {
      const changed = await db.update(migrationItems).set(changes)
        .where(and(eq(migrationItems.id, itemId), eq(migrationItems.jobId, jobId), heldBy(jobId, claimId)))
        .returning({ id: migrationItems.id })
      return changed.length > 0
    },
    async decideItem(jobId, itemId, changes) {
      const waiting = exists(db.select({ one: sql`1` }).from(migrationJobs)
        .where(stillLooksLike(jobId, { phase: 'stage', status: 'waiting' })))
      const changed = await db.update(migrationItems).set(changes)
        .where(and(eq(migrationItems.id, itemId), eq(migrationItems.jobId, jobId), eq(migrationItems.state, 'staged'), waiting))
        .returning({ id: migrationItems.id })
      return changed.length > 0
    },
    async retryItems(jobId, now) {
      const retried = await db.update(migrationItems).set({ state: 'staged', reason: null, message: null, updatedAt: now })
        .where(and(
          eq(migrationItems.jobId, jobId),
          eq(migrationItems.state, 'failed'),
          eq(migrationItems.retryable, true),
          ne(migrationItems.action, 'none'),
        ))
        .returning({ id: migrationItems.id })
      return retried.length
    },
    async clearItems(jobId) {
      await db.update(migrationItems).set({ data: '', previous: null }).where(eq(migrationItems.jobId, jobId))
    },
    async removeItems(jobId, claimId, position = 0) {
      return db.transaction(async (tx) => {
        const [held] = await tx.select({ id: migrationJobs.id }).from(migrationJobs)
          .where(stillLooksLike(jobId, { claimId })).for('update')
        if (held) await tx.delete(migrationItems).where(and(eq(migrationItems.jobId, jobId), gte(migrationItems.position, position)))
        return Boolean(held)
      })
    },
    async findItem(id) {
      const [item] = await db.select().from(migrationItems).where(eq(migrationItems.id, id))
      return item
    },
    async findItems(ids) {
      return ids.length ? db.select(itemSummary).from(migrationItems).where(inArray(migrationItems.id, [...ids])) : []
    },
    async isPathTaken(jobId, path, exceptItemId) {
      const taken = await db.select({ id: migrationItems.id }).from(migrationItems).where(and(
        eq(migrationItems.jobId, jobId),
        eq(migrationItems.targetPath, path),
        eq(migrationItems.kind, 'page'),
        ne(migrationItems.id, exceptItemId),
      )).limit(1)
      return taken.length > 0
    },
    async listItems(jobId, filter, { after = -1, offset = 0, limit }) {
      return db.select(itemSummary).from(migrationItems)
        .where(and(matching(jobId, filter), gt(migrationItems.position, after)))
        .orderBy(asc(migrationItems.position)).limit(limit).offset(offset)
    },
    async countItems(jobId) {
      const { kind, state, action, fidelity, reason, retryable } = migrationItems
      const rows = await db.select({
        kind, state, action, fidelity, reason, retryable, items: count(), bytes: sql<number>`sum(${migrationItems.size})`,
      }).from(migrationItems)
        .where(eq(migrationItems.jobId, jobId))
        .groupBy(kind, state, action, fidelity, reason, retryable)
      return rows.map((row) => ({ ...row, bytes: Number(row.bytes) }))
    },

    async addLog(entry) {
      await db.insert(migrationLog).values(entry)
    },
    async listLog(jobId, afterId, limit) {
      return db.select().from(migrationLog)
        .where(and(eq(migrationLog.jobId, jobId), gt(migrationLog.id, afterId)))
        .orderBy(asc(migrationLog.id)).limit(limit)
    },

    async usesOfPage(pageId, path) {
      const uses: PageUse[] = []
      if ((await db.select({ id: pageComments.id }).from(pageComments).where(eq(pageComments.pageId, pageId)).limit(1)).length) uses.push('comment')
      if ((await db.select({ id: pageReviews.id }).from(pageReviews).where(eq(pageReviews.pageId, pageId)).limit(1)).length) uses.push('review')
      if ((await db.select({ path: pageShares.path }).from(pageShares).where(and(eq(pageShares.path, path), isNull(pageShares.revokedAt))).limit(1)).length) uses.push('share')
      if ((await db.select({ path: pageRedirects.toPath }).from(pageRedirects).where(eq(pageRedirects.toPath, path)).limit(1)).length) uses.push('redirect')
      if ((await db.select({ id: bases.id }).from(bases).where(eq(bases.pageId, pageId)).limit(1)).length
        || (await db.select({ id: baseRows.pageId }).from(baseRows).where(eq(baseRows.pageId, pageId)).limit(1)).length) uses.push('base')
      return uses
    },
    async isFileMentioned(assetId) {
      const names = (column: Column): SQL => like(column, `%${assetId}%`)
      return (await db.select({ id: pages.id }).from(pages)
        .where(or(names(pages.coverUrl), and(ne(pages.lifecycle, 'active'), names(pages.content)))).limit(1)).length > 0
        || (await db.select({ id: pageComments.id }).from(pageComments).where(names(pageComments.body)).limit(1)).length > 0
        || (await db.select({ id: pageTemplates.id }).from(pageTemplates).where(names(pageTemplates.content)).limit(1)).length > 0
        || (await db.select({ id: baseCells.rowId }).from(baseCells).where(names(baseCells.value)).limit(1)).length > 0
    },
  }
}

/** PostgreSQL implementation of the driver-neutral origin contract. */
export const createPostgresContentOriginRepository = (db: PostgresDb): ContentOriginRepository => ({
  async find(ids) {
    return ids.length ? db.select().from(contentOrigins).where(inArray(contentOrigins.id, [...ids])) : []
  },
  async listByTargets(targetIds) {
    return targetIds.length
      ? db.select().from(contentOrigins).where(inArray(contentOrigins.targetId, [...targetIds])).orderBy(asc(contentOrigins.id))
      : []
  },
  async listSources() {
    const { source, kind, importedAt, targetId } = contentOrigins
    const rows = await db.select({ source, kind, items: countDistinct(targetId), importedAt: sql<number>`max(${importedAt})` }).from(contentOrigins).groupBy(source, kind)
    return rows.map((row) => ({ ...row, importedAt: Number(row.importedAt) }))
  },
  async listBySource(source, kind) {
    return db.select().from(contentOrigins).where(and(eq(contentOrigins.source, source), eq(contentOrigins.kind, kind)))
      .orderBy(asc(contentOrigins.id))
  },
  async save(record) {
    const { id: _id, ...changes } = record
    await db.insert(contentOrigins).values(record).onConflictDoUpdate({ target: contentOrigins.id, set: changes })
  },
  async remove(id) {
    await db.delete(contentOrigins).where(eq(contentOrigins.id, id))
  },
})
