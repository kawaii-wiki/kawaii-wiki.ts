import { and, desc, eq, getTableColumns, gt, isNull, like, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { isUniqueConstraintError } from '../errors.ts'
import { pageRevisions, pageShareExclusions, pageShareOptions, pageShares, pages } from '../schema.ts'
import {
  DuplicatePageShareTokenError,
  type PageShareRecord,
  type PageShareRepository,
} from '../../repositories/page-shares.ts'

const treeColumns = {
  id: pages.id,
  path: pages.path,
  title: pages.title,
  icon: pages.icon,
  coverUrl: pages.coverUrl,
  status: pages.status,
  publishAt: pages.publishAt,
  navOrder: pages.navOrder,
}

/** SQLite/libSQL implementation of the driver-neutral page-share contract. */
export const createSqlitePageShareRepository = (db: DB): PageShareRepository => {
  const selectShares = (reader: Pick<DB, 'select'>) => reader
    .select({ ...getTableColumns(pageShares), includeSubpages: pageShareOptions.includeSubpages, allowIndexing: pageShareOptions.allowIndexing })
    .from(pageShares)
    .leftJoin(pageShareOptions, eq(pageShareOptions.token, pageShares.token))

  const record = <T extends { includeSubpages: boolean | null; allowIndexing: boolean | null }>(row: T) =>
    ({ ...row, includeSubpages: Boolean(row.includeSubpages), allowIndexing: Boolean(row.allowIndexing) })

  const isOpen = (now: number) => and(isNull(pageShares.revokedAt), or(isNull(pageShares.expiresAt), gt(pageShares.expiresAt, now)))

  const insertShare = (tx: Pick<DB, 'insert'>, { includeSubpages, allowIndexing, ...share }: PageShareRecord): void => {
    tx.insert(pageShares).values(share).run()
    tx.insert(pageShareOptions).values({ token: share.token, includeSubpages, allowIndexing }).run()
  }

  const findByToken = (reader: Pick<DB, 'select'>, token: string): PageShareRecord | undefined => {
    const row = selectShares(reader).where(eq(pageShares.token, token)).get()
    return row && record(row)
  }

  const asDuplicate = (error: unknown): unknown => isUniqueConstraintError(error) ? new DuplicatePageShareTokenError() : error

  return {
    async findActivePage(path) {
      return db.select().from(pages)
        .where(and(eq(pages.path, path), eq(pages.lifecycle, 'active')))
        .get()
    },

    async findActivePageById(id) {
      return db.select().from(pages)
        .where(and(eq(pages.id, id), eq(pages.lifecycle, 'active')))
        .get()
    },

    async listActivePagesBelow(path) {
      // The database compares less exactly than paths do, so what it finds is compared again.
      return db.select(treeColumns).from(pages)
        .where(and(like(pages.path, `${path}/%`), eq(pages.lifecycle, 'active')))
        .all()
        .filter((page) => page.path.startsWith(`${path}/`))
    },

    async findByToken(token) {
      return findByToken(db, token)
    },

    async findActiveForPath(path, now) {
      const row = selectShares(db)
        .where(and(eq(pageShares.path, path), isOpen(now)))
        .orderBy(desc(pageShares.createdAt))
        .get()
      return row && record(row)
    },

    async listActive(now) {
      return selectShares(db).where(isOpen(now)).all().map(record)
    },

    async insert(share) {
      try {
        db.transaction((tx) => insertShare(tx, share))
      } catch (error) {
        throw asDuplicate(error)
      }
      await db.$syncAfterWrite?.()
    },

    async update(token, { expiresAt, includeSubpages, allowIndexing, createdBy }, forgetExclusions) {
      const updated = db.transaction((tx) => {
        const share = findByToken(tx, token)
        if (!share) return undefined
        if (expiresAt !== undefined) tx.update(pageShares).set({ expiresAt }).where(eq(pageShares.token, token)).run()
        if (createdBy !== undefined) tx.update(pageShares).set({ createdBy }).where(eq(pageShares.token, token)).run()
        const options = {
          includeSubpages: includeSubpages ?? share.includeSubpages,
          allowIndexing: allowIndexing ?? share.allowIndexing,
        }
        tx.insert(pageShareOptions).values({ token, ...options })
          .onConflictDoUpdate({ target: pageShareOptions.token, set: options }).run()
        if (forgetExclusions) tx.delete(pageShareExclusions).where(eq(pageShareExclusions.token, token)).run()
        return findByToken(tx, token)
      })
      await db.$syncAfterWrite?.()
      return updated
    },

    async replace(token, share, revokedAt) {
      try {
        db.transaction((tx) => {
          tx.update(pageShares).set({ revokedAt }).where(and(eq(pageShares.token, token), isNull(pageShares.revokedAt))).run()
          insertShare(tx, share)
          const excluded = tx.select().from(pageShareExclusions).where(eq(pageShareExclusions.token, token)).all()
          if (excluded.length) {
            tx.insert(pageShareExclusions).values(excluded.map(({ pageId }) => ({ token: share.token, pageId }))).run()
          }
        })
      } catch (error) {
        throw asDuplicate(error)
      }
      await db.$syncAfterWrite?.()
    },

    async revoke(token, revokedAt) {
      const revoked = db.transaction((tx) => {
        const share = findByToken(tx, token)
        if (!share) return undefined
        if (share.revokedAt !== null) return share
        tx.update(pageShares).set({ revokedAt }).where(eq(pageShares.token, token)).run()
        return { ...share, revokedAt }
      })
      await db.$syncAfterWrite?.()
      return revoked
    },

    async revokeForPath(path, revokedAt) {
      db.update(pageShares).set({ revokedAt }).where(and(eq(pageShares.path, path), isNull(pageShares.revokedAt))).run()
      await db.$syncAfterWrite?.()
    },

    async listExcludedPageIds(token) {
      return db.select({ pageId: pageShareExclusions.pageId }).from(pageShareExclusions)
        .where(eq(pageShareExclusions.token, token)).all().map(({ pageId }) => pageId)
    },

    async exclude(exclusions) {
      if (!exclusions.length) return
      db.insert(pageShareExclusions).values([...exclusions]).onConflictDoNothing().run()
      await db.$syncAfterWrite?.()
    },

    async hasMovedSince(pageId, since) {
      return db.select({ id: pageRevisions.id }).from(pageRevisions)
        .where(and(eq(pageRevisions.pageId, pageId), eq(pageRevisions.action, 'moved'), gt(pageRevisions.createdAt, since)))
        .limit(1).get() !== undefined
    },
  }
}
