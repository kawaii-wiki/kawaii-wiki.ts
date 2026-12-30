import { and, desc, eq, getTableColumns, gt, isNull, like, or } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { PostgresDb } from '../client.ts'
import { pageRevisions, pageShareExclusions, pageShareOptions, pageShares, pages } from '../schema.ts'
import {
  DuplicatePageShareTokenError,
  type PageShareRecord,
  type PageShareRepository,
} from '../../../repositories/page-shares.ts'

type Tx = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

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

/** PostgreSQL implementation of the driver-neutral page-share contract. */
export const createPostgresPageShareRepository = (db: PostgresDb): PageShareRepository => {
  const selectShares = (reader: PostgresDb | Tx) => reader
    .select({ ...getTableColumns(pageShares), includeSubpages: pageShareOptions.includeSubpages, allowIndexing: pageShareOptions.allowIndexing })
    .from(pageShares)
    .leftJoin(pageShareOptions, eq(pageShareOptions.token, pageShares.token))

  const record = <T extends { includeSubpages: boolean | null; allowIndexing: boolean | null }>(row: T) =>
    ({ ...row, includeSubpages: Boolean(row.includeSubpages), allowIndexing: Boolean(row.allowIndexing) })

  const isOpen = (now: number) => and(isNull(pageShares.revokedAt), or(isNull(pageShares.expiresAt), gt(pageShares.expiresAt, now)))

  const insertShare = async (tx: Tx, { includeSubpages, allowIndexing, ...share }: PageShareRecord): Promise<void> => {
    await tx.insert(pageShares).values(share)
    await tx.insert(pageShareOptions).values({ token: share.token, includeSubpages, allowIndexing })
  }

  const findByToken = async (reader: PostgresDb | Tx, token: string): Promise<PageShareRecord | undefined> => {
    const [row] = await selectShares(reader).where(eq(pageShares.token, token)).limit(1)
    return row && record(row)
  }

  const asDuplicate = (error: unknown): unknown => isUniqueConstraintError(error) ? new DuplicatePageShareTokenError() : error

  return {
    async findActivePage(path) {
      const [row] = await db.select().from(pages).where(and(eq(pages.path, path), eq(pages.lifecycle, 'active'))).limit(1)
      return row
    },

    async findActivePageById(id) {
      const [row] = await db.select().from(pages).where(and(eq(pages.id, id), eq(pages.lifecycle, 'active'))).limit(1)
      return row
    },

    async listActivePagesBelow(path) {
      // The database compares less exactly than paths do, so what it finds is compared again.
      const rows = await db.select(treeColumns).from(pages).where(and(like(pages.path, `${path}/%`), eq(pages.lifecycle, 'active')))
      return rows.filter((page) => page.path.startsWith(`${path}/`))
    },

    async findByToken(token) {
      return await findByToken(db, token)
    },

    async findActiveForPath(path, now) {
      const [row] = await selectShares(db)
        .where(and(eq(pageShares.path, path), isOpen(now)))
        .orderBy(desc(pageShares.createdAt))
        .limit(1)
      return row && record(row)
    },

    async listActive(now) {
      return (await selectShares(db).where(isOpen(now))).map(record)
    },

    async insert(share) {
      try {
        await db.transaction((tx) => insertShare(tx, share))
      } catch (error) {
        throw asDuplicate(error)
      }
    },

    async update(token, { expiresAt, includeSubpages, allowIndexing, createdBy }, forgetExclusions) {
      return await db.transaction(async (tx) => {
        const share = await findByToken(tx, token)
        if (!share) return undefined
        if (expiresAt !== undefined) await tx.update(pageShares).set({ expiresAt }).where(eq(pageShares.token, token))
        if (createdBy !== undefined) await tx.update(pageShares).set({ createdBy }).where(eq(pageShares.token, token))
        const options = {
          includeSubpages: includeSubpages ?? share.includeSubpages,
          allowIndexing: allowIndexing ?? share.allowIndexing,
        }
        await tx.insert(pageShareOptions).values({ token, ...options })
          .onConflictDoUpdate({ target: pageShareOptions.token, set: options })
        if (forgetExclusions) await tx.delete(pageShareExclusions).where(eq(pageShareExclusions.token, token))
        return await findByToken(tx, token)
      })
    },

    async replace(token, share, revokedAt) {
      try {
        await db.transaction(async (tx) => {
          await tx.update(pageShares).set({ revokedAt }).where(and(eq(pageShares.token, token), isNull(pageShares.revokedAt)))
          await insertShare(tx, share)
          const excluded = await tx.select().from(pageShareExclusions).where(eq(pageShareExclusions.token, token))
          if (excluded.length) {
            await tx.insert(pageShareExclusions).values(excluded.map(({ pageId }) => ({ token: share.token, pageId })))
          }
        })
      } catch (error) {
        throw asDuplicate(error)
      }
    },

    async revoke(token, revokedAt) {
      return await db.transaction(async (tx) => {
        const share = await findByToken(tx, token)
        if (!share) return undefined
        if (share.revokedAt !== null) return share
        await tx.update(pageShares).set({ revokedAt }).where(eq(pageShares.token, token))
        return { ...share, revokedAt }
      })
    },

    async revokeForPath(path, revokedAt) {
      await db.update(pageShares).set({ revokedAt }).where(and(eq(pageShares.path, path), isNull(pageShares.revokedAt)))
    },

    async listExcludedPageIds(token) {
      const rows = await db.select({ pageId: pageShareExclusions.pageId }).from(pageShareExclusions)
        .where(eq(pageShareExclusions.token, token))
      return rows.map(({ pageId }) => pageId)
    },

    async exclude(exclusions) {
      if (!exclusions.length) return
      await db.insert(pageShareExclusions).values([...exclusions]).onConflictDoNothing()
    },

    async hasMovedSince(pageId, since) {
      const found = await db.select({ id: pageRevisions.id }).from(pageRevisions)
        .where(and(eq(pageRevisions.pageId, pageId), eq(pageRevisions.action, 'moved'), gt(pageRevisions.createdAt, since)))
        .limit(1)
      return found.length > 0
    },
  }
}
