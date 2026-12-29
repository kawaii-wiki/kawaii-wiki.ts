import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { assets, assetTexts, pageAssetRefs, pages, users } from '../schema.ts'
import { EXCERPT_BEFORE, EXCERPT_LENGTH } from '../../../services/search-support.ts'
import type { AttachmentSearchRepository } from '../../../repositories/attachment-search.ts'

/** PostgreSQL implementation of the driver-neutral attachment search. */
export const createPostgresAttachmentSearchRepository = (db: PostgresDb): AttachmentSearchRepository => ({
  async listUses() {
    return db.select({
      assetId: assets.id, filename: assets.filename, storageName: assets.storageName, mime: assets.mime,
      path: pages.path, title: pages.title, icon: pages.icon, coverUrl: pages.coverUrl, coverPosition: pages.coverPosition,
      labels: pages.labels, status: pages.status, spaceKey: pages.spaceKey, locale: pages.locale,
      authorId: pages.authorId, authorName: users.name, authorEmail: users.email, updatedAt: pages.updatedAt,
    }).from(pageAssetRefs)
      .innerJoin(assets, eq(assets.id, pageAssetRefs.assetId))
      .innerJoin(pages, eq(pages.id, pageAssetRefs.pageId))
      .leftJoin(users, eq(users.id, pages.authorId))
      .where(and(isNull(assets.deletedAt), eq(pages.lifecycle, 'active')))
  },
  async containing(words, assetIds) {
    if (!words.length || !assetIds.length) return []
    const lexemes = words.map((word, index) => (index === words.length - 1 ? `'${word}':*` : `'${word}'`)).join(' & ')
    const found = await db.execute(sql`
      SELECT asset_id AS "assetId" FROM asset_words
      WHERE asset_id IN (
          SELECT asset_id FROM asset_words WHERE lexemes @@ ${lexemes}::tsquery
          UNION ALL
          SELECT asset_id FROM asset_words WHERE lexemes IS NULL
        )
        AND asset_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(assetIds)}::text::jsonb))
        AND strpos(words, ${` ${words.join(' ')}`}) > 0
    `) as unknown as Array<{ assetId: string }>
    return found.map((row) => row.assetId)
  },
  async excerpts(assetIds, term) {
    if (!assetIds.length) return new Map()
    const rows = await db.select({
      assetId: assetTexts.assetId,
      excerpt: sql<string>`substr(${assetTexts.text}, greatest(strpos(lower(${assetTexts.text}), ${term}) - ${EXCERPT_BEFORE}::int, 1), ${EXCERPT_LENGTH}::int)`,
    }).from(assetTexts).where(inArray(assetTexts.assetId, [...assetIds]))
    return new Map(rows.map((row) => [row.assetId, row.excerpt]))
  },
})
