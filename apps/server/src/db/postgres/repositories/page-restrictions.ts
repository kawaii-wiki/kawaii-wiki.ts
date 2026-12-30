import { and, asc, eq, inArray, isNull, like } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { pageRestrictions, pageRevisions, pageShares, pages } from '../schema.ts'
import { newRevision } from './spaces.ts'
import { coversPath, type PageRestrictionRecord, type PageRestrictionRepository } from '../../../repositories/page-restrictions.ts'

type Tx = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

/** A public link never opens a restricted page, so the links of these pages are over. */
export const endCoveredLinks = async (tx: Tx, restriction: Pick<PageRestrictionRecord, 'path' | 'scope'>, at: number): Promise<void> => {
  const covered = (await tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares)
    .where(and(like(pageShares.path, `${restriction.path}%`), isNull(pageShares.revokedAt))))
    .filter(({ path }) => coversPath(restriction, path))
  if (covered.length) await tx.update(pageShares).set({ revokedAt: at }).where(inArray(pageShares.token, covered.map(({ token }) => token)))
}

/** PostgreSQL implementation of the driver-neutral restriction contract. */
export const createPostgresPageRestrictionRepository = (db: PostgresDb): PageRestrictionRepository => ({
  async list() {
    return await db.select().from(pageRestrictions).orderBy(asc(pageRestrictions.path), asc(pageRestrictions.createdAt), asc(pageRestrictions.id))
  },

  async replace(path, restriction, at) {
    await db.transaction(async (tx) => {
      await tx.delete(pageRestrictions).where(eq(pageRestrictions.path, path))
      for (const record of [restriction ?? []].flat()) {
        await tx.insert(pageRestrictions).values(record)
        await endCoveredLinks(tx, record, at)
      }
      await newRevision(tx)
    })
  },

  async isInUse(path, scope, exceptPageId) {
    const near = `${path}%`
    const found = [
      ...await db.select({ id: pages.id, path: pages.path }).from(pages).where(like(pages.path, near)),
      ...await db.selectDistinct({ id: pageRevisions.pageId, path: pageRevisions.path }).from(pageRevisions)
        .where(like(pageRevisions.path, near)),
    ]
    // The database compares less exactly than the paths do, so what it finds is compared again.
    return found.some((other) => other.id !== exceptPageId && coversPath({ path, scope }, other.path))
  },

  async insert(restrictions, at) {
    if (!restrictions.length) return
    await db.transaction(async (tx) => {
      await tx.insert(pageRestrictions).values([...restrictions])
      for (const restriction of restrictions) await endCoveredLinks(tx, restriction, at)
      await newRevision(tx)
    })
  },
})
