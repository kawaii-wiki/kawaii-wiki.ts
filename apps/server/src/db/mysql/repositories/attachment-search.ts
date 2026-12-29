import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { MysqlDb } from '../client.ts'
import { assets, assetTexts, pageAssetRefs, pages, users } from '../schema.ts'
import { EXCERPT_BEFORE, EXCERPT_LENGTH } from '../../../services/search-support.ts'
import type { AttachmentSearchRepository } from '../../../repositories/attachment-search.ts'

const WORD_PREFIX = 'w_'
/** Words in the form of the `asset_words` table: none is too short or a stop word for MySQL. */
export const storedWords = (words: readonly string[]): string => words.map((word) => ` ${WORD_PREFIX}${word}`).join('')

/** MySQL does not count characters beyond the basic plane as part of a word. */
const isIndexed = (word: string): boolean => !/[\u{10000}-\u{10ffff}]/u.test(word)

const booleanQuery = (words: readonly string[]): string =>
  words
    .map((word, index) => `+${WORD_PREFIX}${word}${index === words.length - 1 ? '*' : ''}`)
    .filter((_, index) => isIndexed(words[index]!))
    .join(' ')

/** MySQL implementation of the driver-neutral attachment search. */
export const createMysqlAttachmentSearchRepository = (db: MysqlDb): AttachmentSearchRepository => ({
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
    const query = booleanQuery(words)
    const [rows] = await db.execute(sql`
      SELECT asset_id AS assetId FROM asset_words
      WHERE ${query ? sql`MATCH(words) AGAINST(${query} IN BOOLEAN MODE)` : sql`TRUE`}
        AND asset_id IN (${sql.join(assetIds.map((id) => sql`${id}`), sql`, `)})
        AND LOCATE(${storedWords(words)}, words) > 0
    `)
    return (rows as unknown as Array<{ assetId: string }>).map((row) => row.assetId)
  },
  async excerpts(assetIds, term) {
    if (!assetIds.length) return new Map()
    const rows = await db.select({
      assetId: assetTexts.assetId,
      excerpt: sql<string>`SUBSTRING(${assetTexts.text}, GREATEST(LOCATE(${term}, ${assetTexts.text}) - ${EXCERPT_BEFORE}, 1), ${EXCERPT_LENGTH})`,
    }).from(assetTexts).where(inArray(assetTexts.assetId, [...assetIds]))
    return new Map(rows.map((row) => [row.assetId, row.excerpt]))
  },
})
