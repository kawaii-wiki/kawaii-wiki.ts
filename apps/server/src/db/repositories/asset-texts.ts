import { and, asc, count, desc, eq, inArray, isNull, lt, lte, ne, notLike, sql } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { assets, assetTexts } from '../schema.ts'
import type { AssetTextRepository, AssetTextSelection } from '../../repositories/asset-texts.ts'

const ENQUEUE_BATCH = 500

/** Files of personal spaces are in a folder of the space. Administrators do not learn about them. */
const isShared = notLike(assets.folder, '~%')

const selected = (selection: AssetTextSelection) =>
  'assetIds' in selection
    ? inArray(assetTexts.assetId, [...selection.assetIds])
    : inArray(assetTexts.state, [...selection.states])

const removeWords = (db: DB, assetId: string): void => {
  db.$client.prepare('DELETE FROM asset_words WHERE asset_words MATCH ? AND asset_id = ?')
    .run(`asset_id : "${assetId.replaceAll('"', '""')}"`, assetId)
}

/** SQLite/libSQL implementation of the driver-neutral attachment-text contract. */
export const createSqliteAssetTextRepository = (db: DB): AssetTextRepository => ({
  async enqueueMissing(mimes, extractor, now) {
    const missing = db.select({ id: assets.id }).from(assets)
      .leftJoin(assetTexts, eq(assetTexts.assetId, assets.id))
      .where(and(isNull(assets.deletedAt), inArray(assets.mime, [...mimes]), isNull(assetTexts.assetId)))
      .limit(ENQUEUE_BATCH)
      .all()
    if (missing.length) {
      db.insert(assetTexts).values(missing.map(({ id }) => ({
        assetId: id, state: 'pending' as const, extractor, text: '', characters: 0, truncated: false,
        attempts: 0, nextAttemptAt: now, updatedAt: now,
      }))).onConflictDoNothing().run()
    }
    const isOutdated = and(ne(assetTexts.state, 'pending'), lt(assetTexts.extractor, extractor))
    const outdated = db.select({ id: assetTexts.assetId }).from(assetTexts).where(isOutdated).limit(ENQUEUE_BATCH).all()
    if (outdated.length) {
      db.update(assetTexts).set({ state: 'pending', reason: null, attempts: 0, nextAttemptAt: now, claimId: null })
        .where(and(isOutdated, inArray(assetTexts.assetId, outdated.map(({ id }) => id)))).run()
    }
    if (missing.length || outdated.length) await db.$syncAfterWrite?.()
  },
  async listDue(now, limit) {
    return db.select({
      assetId: assets.id, storageName: assets.storageName, mime: assets.mime, size: assets.size, attempts: assetTexts.attempts,
    }).from(assetTexts)
      .innerJoin(assets, eq(assets.id, assetTexts.assetId))
      .where(and(eq(assetTexts.state, 'pending'), lte(assetTexts.nextAttemptAt, now), isNull(assets.deletedAt)))
      .orderBy(asc(assetTexts.nextAttemptAt), asc(assetTexts.assetId))
      .limit(limit)
      .all()
  },
  async claim(assetId, claimId, now, leaseUntil) {
    const claimed = db.update(assetTexts)
      .set({ claimId, attempts: sql`${assetTexts.attempts} + 1`, nextAttemptAt: leaseUntil })
      .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.state, 'pending'), lte(assetTexts.nextAttemptAt, now)))
      .returning({ assetId: assetTexts.assetId }).all()
    return claimed.length > 0
  },
  async finish(assetId, claimId, { words, finishedAt, ...result }) {
    const stored = db.transaction((tx) => {
      const finished = tx.update(assetTexts)
        .set({ ...result, characters: result.text.length, claimId: null, updatedAt: finishedAt })
        .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.claimId, claimId)))
        .returning({ assetId: assetTexts.assetId }).all()
      if (!finished.length) return false
      removeWords(db, assetId)
      if (words) db.$client.prepare('INSERT INTO asset_words(asset_id, words) VALUES (?, ?)').run(assetId, words)
      return true
    })
    await db.$syncAfterWrite?.()
    return stored
  },
  async postpone(assetId, claimId, reason, nextAttemptAt) {
    db.update(assetTexts).set({ reason, nextAttemptAt, claimId: null })
      .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.claimId, claimId))).run()
    await db.$syncAfterWrite?.()
  },
  async requeue(selection, now) {
    const requeued = db.update(assetTexts)
      .set({ state: 'pending', reason: null, attempts: 0, nextAttemptAt: now, claimId: null, updatedAt: now })
      .where(and(selected(selection), inArray(assetTexts.assetId, db.select({ id: assets.id }).from(assets).where(isShared))))
      .returning({ assetId: assetTexts.assetId }).all()
    await db.$syncAfterWrite?.()
    return requeued.length
  },
  async remove(assetId) {
    db.transaction((tx) => {
      tx.delete(assetTexts).where(eq(assetTexts.assetId, assetId)).run()
      removeWords(db, assetId)
    })
    await db.$syncAfterWrite?.()
  },
  async list(state, limit, offset) {
    return db.select({
      assetId: assets.id, filename: assets.filename, mime: assets.mime, size: assets.size,
      state: assetTexts.state, reason: assetTexts.reason, hash: assetTexts.hash, characters: assetTexts.characters,
      truncated: assetTexts.truncated, attempts: assetTexts.attempts, updatedAt: assetTexts.updatedAt,
    }).from(assetTexts)
      .innerJoin(assets, eq(assets.id, assetTexts.assetId))
      .where(and(isNull(assets.deletedAt), isShared, state && eq(assetTexts.state, state)))
      .orderBy(desc(assetTexts.updatedAt), asc(assetTexts.assetId))
      .limit(limit).offset(offset)
      .all()
  },
  async countByState() {
    const rows = db.select({ state: assetTexts.state, total: count() }).from(assetTexts)
      .innerJoin(assets, eq(assets.id, assetTexts.assetId))
      .where(and(isNull(assets.deletedAt), isShared))
      .groupBy(assetTexts.state)
      .all()
    return Object.fromEntries(rows.map(({ state, total }) => [state, Number(total)]))
  },
})
