import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { assets, assetTexts, pageAssetRefs, pages, users } from '../schema.ts'
import { excerptAround } from '../../services/search-support.ts'
import type { AttachmentSearchRepository } from '../../repositories/attachment-search.ts'

/** SQLite/libSQL implementation of the driver-neutral attachment search. */
export const createSqliteAttachmentSearchRepository = (db: DB): AttachmentSearchRepository => ({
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
      .all()
  },
  async containing(words, assetIds) {
    if (!words.length || !assetIds.length) return []
    const rows = db.$client.prepare(`
      SELECT asset_id AS assetId FROM asset_words
      WHERE asset_words MATCH ? AND asset_id IN (SELECT value FROM json_each(?))
    `).all(`words : "${words.join(' ')}" *`, JSON.stringify(assetIds)) as Array<{ assetId: string }>
    return rows.map((row) => row.assetId)
  },
  async excerpts(assetIds, term) {
    if (!assetIds.length) return new Map()
    const rows = db.select({ assetId: assetTexts.assetId, text: assetTexts.text }).from(assetTexts)
      .where(inArray(assetTexts.assetId, [...assetIds])).all()
    return new Map(rows.map((row) => [row.assetId, excerptAround(row.text, term)]))
  },
})
