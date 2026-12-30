import { and, asc, count, desc, eq, inArray, isNull, lt, lte, ne, notLike, sql } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { assets, assetTexts } from '../schema.ts'
import type { AssetTextRepository, AssetTextSelection } from '../../../repositories/asset-texts.ts'

const ENQUEUE_BATCH = 500
/** A tsvector holds less than 1 MiB. Longer word lists are searched without it. */
const MAX_LEXEME_BYTES = 1_000_000

/** Files of personal spaces are in a folder of the space. Administrators do not learn about them. */
const isShared = notLike(assets.folder, '~%')

const selected = (selection: AssetTextSelection) =>
  'assetIds' in selection
    ? inArray(assetTexts.assetId, [...selection.assetIds])
    : inArray(assetTexts.state, [...selection.states])

/** PostgreSQL implementation of the driver-neutral attachment-text contract. */
export const createPostgresAssetTextRepository = (db: PostgresDb): AssetTextRepository => ({
  async enqueueMissing(mimes, extractor, now) {
    const missing = await db.select({ id: assets.id }).from(assets)
      .leftJoin(assetTexts, eq(assetTexts.assetId, assets.id))
      .where(and(isNull(assets.deletedAt), inArray(assets.mime, [...mimes]), isNull(assetTexts.assetId)))
      .limit(ENQUEUE_BATCH)
    if (missing.length) {
      await db.insert(assetTexts).values(missing.map(({ id }) => ({
        assetId: id, state: 'pending' as const, extractor, text: '', characters: 0, truncated: false,
        attempts: 0, nextAttemptAt: now, updatedAt: now,
      }))).onConflictDoNothing()
    }
    const isOutdated = and(ne(assetTexts.state, 'pending'), lt(assetTexts.extractor, extractor))
    const outdated = await db.select({ id: assetTexts.assetId }).from(assetTexts).where(isOutdated).limit(ENQUEUE_BATCH)
    if (outdated.length) {
      await db.update(assetTexts).set({ state: 'pending', reason: null, attempts: 0, nextAttemptAt: now, claimId: null })
        .where(and(isOutdated, inArray(assetTexts.assetId, outdated.map(({ id }) => id))))
    }
  },
  async listDue(now, limit) {
    return db.select({
      assetId: assets.id, storageName: assets.storageName, mime: assets.mime, size: assets.size, attempts: assetTexts.attempts,
    }).from(assetTexts)
      .innerJoin(assets, eq(assets.id, assetTexts.assetId))
      .where(and(eq(assetTexts.state, 'pending'), lte(assetTexts.nextAttemptAt, now), isNull(assets.deletedAt)))
      .orderBy(asc(assetTexts.nextAttemptAt), asc(assetTexts.assetId))
      .limit(limit)
  },
  async claim(assetId, claimId, now, leaseUntil) {
    const claimed = await db.update(assetTexts)
      .set({ claimId, attempts: sql`${assetTexts.attempts} + 1`, nextAttemptAt: leaseUntil })
      .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.state, 'pending'), lte(assetTexts.nextAttemptAt, now)))
      .returning({ assetId: assetTexts.assetId })
    return claimed.length > 0
  },
  async finish(assetId, claimId, { words, finishedAt, ...result }) {
    return db.transaction(async (tx) => {
      const finished = await tx.update(assetTexts)
        .set({ ...result, characters: result.text.length, claimId: null, updatedAt: finishedAt })
        .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.claimId, claimId)))
        .returning({ assetId: assetTexts.assetId })
      if (!finished.length) return false
      await tx.execute(sql`DELETE FROM asset_words WHERE asset_id = ${assetId}`)
      if (words) {
        await tx.execute(sql`
          WITH lexeme AS (SELECT DISTINCT word FROM unnest(string_to_array(${words}::text, ' ')) AS word)
          INSERT INTO asset_words (asset_id, words, lexemes)
          SELECT ${assetId}, ${` ${words}`}, CASE
            WHEN (SELECT sum(octet_length(word)) FROM lexeme) <= ${MAX_LEXEME_BYTES}
            THEN (SELECT array_to_tsvector(array_agg(word)) FROM lexeme)
          END
        `)
      }
      return true
    })
  },
  async postpone(assetId, claimId, reason, nextAttemptAt) {
    await db.update(assetTexts).set({ reason, nextAttemptAt, claimId: null })
      .where(and(eq(assetTexts.assetId, assetId), eq(assetTexts.claimId, claimId)))
  },
  async requeue(selection, now) {
    const requeued = await db.update(assetTexts)
      .set({ state: 'pending', reason: null, attempts: 0, nextAttemptAt: now, claimId: null, updatedAt: now })
      .where(and(selected(selection), inArray(assetTexts.assetId, db.select({ id: assets.id }).from(assets).where(isShared))))
      .returning({ assetId: assetTexts.assetId })
    return requeued.length
  },
  async remove(assetId) {
    await db.transaction(async (tx) => {
      await tx.delete(assetTexts).where(eq(assetTexts.assetId, assetId))
      await tx.execute(sql`DELETE FROM asset_words WHERE asset_id = ${assetId}`)
    })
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
  },
  async countByState() {
    const rows = await db.select({ state: assetTexts.state, total: count() }).from(assetTexts)
      .innerJoin(assets, eq(assets.id, assetTexts.assetId))
      .where(and(isNull(assets.deletedAt), isShared))
      .groupBy(assetTexts.state)
    return Object.fromEntries(rows.map(({ state, total }) => [state, Number(total)]))
  },
})
