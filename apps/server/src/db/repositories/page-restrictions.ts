import { and, asc, eq, inArray, isNull, like } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { pageRestrictions, pageRevisions, pageShares, pages } from '../schema.ts'
import { newRevision } from './spaces.ts'
import { coversPath, type PageRestrictionRecord, type PageRestrictionRepository } from '../../repositories/page-restrictions.ts'

type Tx = Parameters<Parameters<DB['transaction']>[0]>[0]

/** A public link never opens a restricted page, so the links of these pages are over. */
export const endCoveredLinks = (tx: Tx, restriction: Pick<PageRestrictionRecord, 'path' | 'scope'>, at: number): void => {
  const covered = tx.select({ token: pageShares.token, path: pageShares.path }).from(pageShares)
    .where(and(like(pageShares.path, `${restriction.path}%`), isNull(pageShares.revokedAt))).all()
    .filter(({ path }) => coversPath(restriction, path))
  if (covered.length) tx.update(pageShares).set({ revokedAt: at }).where(inArray(pageShares.token, covered.map(({ token }) => token))).run()
}

/** SQLite/libSQL implementation of the driver-neutral restriction contract. */
export const createSqlitePageRestrictionRepository = (db: DB): PageRestrictionRepository => ({
  async list() {
    return db.select().from(pageRestrictions).orderBy(asc(pageRestrictions.path), asc(pageRestrictions.createdAt), asc(pageRestrictions.id)).all()
  },

  async replace(path, restriction, at) {
    db.transaction((tx) => {
      tx.delete(pageRestrictions).where(eq(pageRestrictions.path, path)).run()
      for (const record of [restriction ?? []].flat()) {
        tx.insert(pageRestrictions).values(record).run()
        endCoveredLinks(tx, record, at)
      }
      newRevision(tx)
    })
    await db.$syncAfterWrite?.()
  },

  async isInUse(path, scope, exceptPageId) {
    const near = `${path}%`
    const found = [
      ...await db.select({ id: pages.id, path: pages.path }).from(pages).where(like(pages.path, near)).all(),
      ...await db.selectDistinct({ id: pageRevisions.pageId, path: pageRevisions.path }).from(pageRevisions)
        .where(like(pageRevisions.path, near)).all(),
    ]
    // The database compares less exactly than the paths do, so what it finds is compared again.
    return found.some((other) => other.id !== exceptPageId && coversPath({ path, scope }, other.path))
  },

  async insert(restrictions, at) {
    if (!restrictions.length) return
    db.transaction((tx) => {
      tx.insert(pageRestrictions).values([...restrictions]).run()
      for (const restriction of restrictions) endCoveredLinks(tx, restriction, at)
      newRevision(tx)
    })
    await db.$syncAfterWrite?.()
  },
})
