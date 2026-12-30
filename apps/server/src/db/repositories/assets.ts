import { DIAGRAM_KINDS, spaceKeyOf } from '@kawaii-wiki/core'
import { and, asc, desc, eq, inArray, isNotNull, isNull, like, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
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
import { type AssetRepository, fileReferences } from '../../repositories/assets.ts'

const CHUNK = 500
const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, index) => items.slice(index * CHUNK, (index + 1) * CHUNK))

/** What Bases use; with an id, only the cells that may name it. */
const baseReferences = async (db: DB, assetId?: string) => fileReferences(
  await db.select({ pageId: baseCells.rowId, value: baseCells.value }).from(baseCells)
    .innerJoin(baseProperties, eq(baseProperties.id, baseCells.propertyId))
    .where(and(eq(baseProperties.type, 'file'), assetId ? like(baseCells.value, `%"${assetId}"%`) : undefined)).all(),
  await db.select({ pageId: bases.pageId, config: baseProperties.config }).from(baseProperties)
    .innerJoin(bases, eq(bases.id, baseProperties.baseId))
    .where(eq(baseProperties.type, 'file')).all(),
)

const usesOf = async (db: DB, assetId: string): Promise<{ path: string; lifecycle: string }[]> => {
  const ids = new Set((await baseReferences(db, assetId)).filter((use) => use.assetId === assetId).map(({ pageId }) => pageId))
  for (const { pageId } of await db.select({ pageId: pageAssetRefs.pageId }).from(pageAssetRefs).where(eq(pageAssetRefs.assetId, assetId)).all()) ids.add(pageId)
  const uses: { path: string; lifecycle: string }[] = []
  for (const chunk of chunksOf([...ids])) {
    uses.push(...await db.select({ path: pages.path, lifecycle: pages.lifecycle }).from(pages).where(inArray(pages.id, chunk)).all())
  }
  return uses
}

export const createSqliteAssetRepository = (db: DB): AssetRepository => ({
  async listActive(folder) {
    const where = folder === undefined
      ? isNull(assets.deletedAt)
      : and(isNull(assets.deletedAt), eq(assets.folder, folder))
    return db.select().from(assets).where(where).orderBy(desc(assets.createdAt)).all()
  },
  async listDeleted() {
    return db.select().from(assets).where(isNotNull(assets.deletedAt)).orderBy(desc(assets.deletedAt)).all()
  },
  async findActive(id) {
    return db.select().from(assets).where(and(eq(assets.id, id), isNull(assets.deletedAt))).get()
  },
  async findDeleted(id) {
    return db.select().from(assets).where(and(eq(assets.id, id), isNotNull(assets.deletedAt))).get()
  },
  async findByStorageName(storageName) {
    return db.select().from(assets).where(eq(assets.storageName, storageName)).get()
  },
  async listActivePages() {
    return db.select({ id: pages.id, path: pages.path, title: pages.title, content: pages.content, status: pages.status, publishAt: pages.publishAt })
      .from(pages).where(eq(pages.lifecycle, 'active')).orderBy(asc(pages.path)).all()
  },
  async listDiagramRevisions() {
    return db.select({ content: pageRevisions.content }).from(pageRevisions)
      .where(or(...DIAGRAM_KINDS.map((kind) => like(pageRevisions.content, `%.${kind}.png%`)))).all().map((row) => row.content)
  },
  async listReferences(pageIds) {
    if (!pageIds.length) return []
    const wanted = new Set(pageIds)
    const found = new Map((await baseReferences(db)).filter(({ pageId }) => wanted.has(pageId)).map((use) => [`${use.pageId} ${use.assetId}`, use]))
    for (const chunk of chunksOf(pageIds)) {
      for (const use of db.select().from(pageAssetRefs).where(inArray(pageAssetRefs.pageId, chunk)).all()) found.set(`${use.pageId} ${use.assetId}`, use)
    }
    return [...found.values()]
  },
  async listPagesOfAssets(assetIds) {
    if (!assetIds.length) return []
    const wanted = new Set(assetIds)
    const uses = (await baseReferences(db)).filter(({ assetId }) => wanted.has(assetId))
    for (const chunk of chunksOf(assetIds)) uses.push(...db.select().from(pageAssetRefs).where(inArray(pageAssetRefs.assetId, chunk)).all())
    const found = new Map<string, { id: string; path: string; status: string; publishAt: number | null }>()
    for (const chunk of chunksOf([...new Set(uses.map(({ pageId }) => pageId))])) {
      const rows = await db.select({ id: pages.id, path: pages.path, status: pages.status, publishAt: pages.publishAt }).from(pages)
        .where(and(inArray(pages.id, chunk), eq(pages.lifecycle, 'active'))).all()
      for (const page of rows) found.set(page.id, page)
    }
    return uses.flatMap(({ assetId, pageId }) => {
      const page = found.get(pageId)
      return page ? [{ assetId, page }] : []
    })
  },
  async insertReferences(pageIds, assetId) {
    if (!pageIds.length) return
    db.insert(pageAssetRefs).values(pageIds.map((pageId) => ({ pageId, assetId }))).onConflictDoNothing().run()
  },
  async listAffectedPageIds(assetId) {
    return db.select({ id: pageAssetRefs.pageId }).from(pageAssetRefs)
      .where(eq(pageAssetRefs.assetId, assetId)).all().map((row) => row.id)
  },
  async listAccessPaths(storageName) {
    const asset = db.select({ id: assets.id }).from(assets).where(eq(assets.storageName, storageName)).get()
    return asset ? (await usesOf(db, asset.id)).filter(({ lifecycle }) => lifecycle === 'active').map(({ path }) => path) : []
  },
  async listUsePaths(assetId) {
    return (await usesOf(db, assetId)).map(({ path }) => path)
  },
  async listMentions(storageName) {
    const name = `%${storageName}%`
    const onPages = [
      ...await db.select({ path: pages.path }).from(pages).where(or(like(pages.content, name), like(pages.coverUrl, name))).all(),
      ...await db.selectDistinct({ path: pages.path }).from(pageRevisions)
        .innerJoin(pages, eq(pages.id, pageRevisions.pageId)).where(like(pageRevisions.content, name)).all(),
      ...await db.select({ path: pageComments.path }).from(pageComments).where(like(pageComments.body, name)).all(),
      ...await db.select({ path: pages.path }).from(baseCells)
        .innerJoin(pages, eq(pages.id, baseCells.rowId)).where(like(baseCells.value, name)).all(),
    ]
    const onSite = [
      ...await db.select({ id: pageTemplates.id }).from(pageTemplates).where(or(like(pageTemplates.content, name), like(pageTemplates.metadata, name))).limit(1).all(),
      ...await db.select({ id: users.id }).from(users).where(like(users.profileCoverUrl, name)).limit(1).all(),
      ...await db.select({ id: siteSettings.key }).from(siteSettings).where(like(siteSettings.value, name)).limit(1).all(),
    ]
    return [...new Set([...onPages.map(({ path }) => path), ...onSite.map(() => '')])]
  },
  async listPageIdsIn(spaceKey) {
    const found = await db.select({ id: pages.id, path: pages.path }).from(pages).where(eq(pages.spaceKey, spaceKey)).all()
    return found.filter(({ path }) => spaceKeyOf(path) === spaceKey).map(({ id }) => id)
  },
  async insert(record) {
    db.insert(assets).values(record).run()
  },
  async update(id, changes) {
    db.update(assets).set(changes).where(eq(assets.id, id)).run()
  },
  async delete(id) {
    db.delete(assets).where(eq(assets.id, id)).run()
  },
})
