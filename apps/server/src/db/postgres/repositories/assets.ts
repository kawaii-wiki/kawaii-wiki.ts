import { DIAGRAM_KINDS, spaceKeyOf } from '@kawaii-wiki/core'
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, or } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import {
  assets,
  baseCells,
  baseProperties,
  bases,
  pageAssetRefs,
  pageComments,
  pageRevisions,
  pages,
  pageTemplates,
  siteSettings,
  users,
} from '../schema.ts'
import { type AssetRepository, fileReferences } from '../../../repositories/assets.ts'

const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

/** What Bases use; with an id, only the cells that may name it. */
const baseReferences = async (db: PostgresDb, assetId?: string) => fileReferences(
  await db.select({ pageId: baseCells.rowId, value: baseCells.value }).from(baseCells)
    .innerJoin(baseProperties, eq(baseProperties.id, baseCells.propertyId))
    .where(and(eq(baseProperties.type, 'file'), assetId ? like(baseCells.value, `%"${assetId}"%`) : undefined)),
  await db.select({ pageId: bases.pageId, config: baseProperties.config }).from(baseProperties)
    .innerJoin(bases, eq(bases.id, baseProperties.baseId))
    .where(eq(baseProperties.type, 'file')),
)

const usesOf = async (db: PostgresDb, assetId: string): Promise<{ path: string; lifecycle: string }[]> => {
  const ids = new Set((await baseReferences(db, assetId)).filter((use) => use.assetId === assetId).map(({ pageId }) => pageId))
  for (const { pageId } of await db.select({ pageId: pageAssetRefs.pageId }).from(pageAssetRefs).where(eq(pageAssetRefs.assetId, assetId))) ids.add(pageId)
  const uses: { path: string; lifecycle: string }[] = []
  for (const chunk of chunksOf([...ids])) {
    uses.push(...await db.select({ path: pages.path, lifecycle: pages.lifecycle }).from(pages).where(inArray(pages.id, chunk)))
  }
  return uses
}

/** PostgreSQL implementation of the driver-neutral asset contract. */
export const createPostgresAssetRepository = (db: PostgresDb): AssetRepository => ({
  async listActive(folder) {
    const where = folder === undefined
      ? isNull(assets.deletedAt)
      : and(isNull(assets.deletedAt), eq(assets.folder, folder))
    return db.select().from(assets).where(where).orderBy(desc(assets.createdAt))
  },
  async listDeleted() {
    return db.select().from(assets).where(isNotNull(assets.deletedAt)).orderBy(desc(assets.deletedAt))
  },
  async findActive(id) {
    const [row] = await db.select().from(assets).where(and(eq(assets.id, id), isNull(assets.deletedAt))).limit(1)
    return row
  },
  async findDeleted(id) {
    const [row] = await db.select().from(assets).where(and(eq(assets.id, id), isNotNull(assets.deletedAt))).limit(1)
    return row
  },
  async findByStorageName(storageName) {
    const [row] = await db.select().from(assets).where(eq(assets.storageName, storageName)).limit(1)
    return row
  },
  async listActivePages() {
    return db
      .select({ id: pages.id, path: pages.path, title: pages.title, content: pages.content, status: pages.status, publishAt: pages.publishAt })
      .from(pages)
      .where(eq(pages.lifecycle, 'active'))
      .orderBy(asc(pages.path))
  },
  async listDiagramRevisions() {
    return (await db.select({ content: pageRevisions.content }).from(pageRevisions)
      .where(or(...DIAGRAM_KINDS.map((kind) => like(pageRevisions.content, `%.${kind}.png%`))))).map((row) => row.content)
  },
  async listReferences(pageIds) {
    if (!pageIds.length) return []
    const wanted = new Set(pageIds)
    const found = new Map((await baseReferences(db)).filter(({ pageId }) => wanted.has(pageId)).map((use) => [`${use.pageId} ${use.assetId}`, use]))
    for (const chunk of chunksOf(pageIds)) {
      for (const use of await db.select().from(pageAssetRefs).where(inArray(pageAssetRefs.pageId, chunk))) found.set(`${use.pageId} ${use.assetId}`, use)
    }
    return [...found.values()]
  },
  async listPagesOfAssets(assetIds) {
    if (!assetIds.length) return []
    const wanted = new Set(assetIds)
    const uses = (await baseReferences(db)).filter(({ assetId }) => wanted.has(assetId))
    for (const chunk of chunksOf(assetIds)) uses.push(...await db.select().from(pageAssetRefs).where(inArray(pageAssetRefs.assetId, chunk)))
    const found = new Map<string, { id: string; path: string; status: string; publishAt: number | null }>()
    for (const chunk of chunksOf([...new Set(uses.map(({ pageId }) => pageId))])) {
      const rows = await db.select({ id: pages.id, path: pages.path, status: pages.status, publishAt: pages.publishAt }).from(pages)
        .where(and(inArray(pages.id, chunk), eq(pages.lifecycle, 'active')))
      for (const page of rows) found.set(page.id, page)
    }
    return uses.flatMap(({ assetId, pageId }) => {
      const page = found.get(pageId)
      return page ? [{ assetId, page }] : []
    })
  },
  async insertReferences(pageIds, assetId) {
    if (!pageIds.length) return
    await db.insert(pageAssetRefs).values(pageIds.map((pageId) => ({ pageId, assetId }))).onConflictDoNothing()
  },
  async listAffectedPageIds(assetId) {
    const rows = await db.select({ id: pageAssetRefs.pageId }).from(pageAssetRefs).where(eq(pageAssetRefs.assetId, assetId))
    return rows.map((row) => row.id)
  },
  async listAccessPaths(storageName) {
    const [asset] = await db.select({ id: assets.id }).from(assets).where(eq(assets.storageName, storageName)).limit(1)
    return asset ? (await usesOf(db, asset.id)).filter(({ lifecycle }) => lifecycle === 'active').map(({ path }) => path) : []
  },
  async listUsePaths(assetId) {
    return (await usesOf(db, assetId)).map(({ path }) => path)
  },
  async listMentions(storageName) {
    const name = `%${storageName}%`
    const onPages = [
      ...await db.select({ path: pages.path }).from(pages).where(or(like(pages.content, name), like(pages.coverUrl, name))),
      ...await db.selectDistinct({ path: pages.path }).from(pageRevisions)
        .innerJoin(pages, eq(pages.id, pageRevisions.pageId)).where(like(pageRevisions.content, name)),
      ...await db.select({ path: pageComments.path }).from(pageComments).where(like(pageComments.body, name)),
      ...await db.select({ path: pages.path }).from(baseCells)
        .innerJoin(pages, eq(pages.id, baseCells.rowId)).where(like(baseCells.value, name)),
    ]
    const onSite = [
      ...await db.select({ id: pageTemplates.id }).from(pageTemplates).where(or(like(pageTemplates.content, name), like(pageTemplates.metadata, name))).limit(1),
      ...await db.select({ id: users.id }).from(users).where(like(users.profileCoverUrl, name)).limit(1),
      ...await db.select({ id: siteSettings.key }).from(siteSettings).where(like(siteSettings.value, name)).limit(1),
    ]
    return [...new Set([...onPages.map(({ path }) => path), ...onSite.map(() => '')])]
  },
  async listPageIdsIn(spaceKey) {
    const found = await db.select({ id: pages.id, path: pages.path }).from(pages).where(eq(pages.spaceKey, spaceKey))
    return found.filter(({ path }) => spaceKeyOf(path) === spaceKey).map(({ id }) => id)
  },
  async insert(record) {
    await db.insert(assets).values(record)
  },
  async update(id, changes) {
    await db.update(assets).set(changes).where(eq(assets.id, id))
  },
  async delete(id) {
    await db.delete(assets).where(eq(assets.id, id))
  },
})
