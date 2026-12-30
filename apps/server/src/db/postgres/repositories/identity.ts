/**
 * PostgreSQL implementation of the identity contract. MySQL uses it too: every
 * statement here is written the same way there, only upserts differ.
 */
import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { PostgresDb } from '../client.ts'
import * as postgresSchema from '../schema.ts'
import { DuplicateIdentityError, type ClaimFilter, type IdentityRepository } from '../../../repositories/identity.ts'

export type IdentityTables = Pick<typeof postgresSchema,
  | 'authAccounts' | 'groups' | 'identityExchanges' | 'identityLinkRequests' | 'membershipClaims'
  | 'pageShares' | 'provisionedUsers' | 'scimGroups' | 'scimUsers' | 'users'>

/** The two statements that the dialects write differently. */
export interface IdentityUpserts {
  readonly provisioned: (db: PostgresDb, record: typeof postgresSchema.provisionedUsers.$inferInsert) => Promise<unknown>
  readonly linkRequest: (db: PostgresDb, record: typeof postgresSchema.identityLinkRequests.$inferInsert) => Promise<unknown>
}

const detailsOf = ({ id: _id, createdAt: _createdAt, ...details }: typeof postgresSchema.identityLinkRequests.$inferInsert) => details
export { detailsOf as linkRequestDetails }

const postgresUpserts: IdentityUpserts = {
  provisioned: (db, record) => db.insert(postgresSchema.provisionedUsers).values(record)
    .onConflictDoUpdate({ target: postgresSchema.provisionedUsers.userId, set: record }),
  linkRequest: (db, record) => db.insert(postgresSchema.identityLinkRequests).values(record)
    .onConflictDoUpdate({ target: postgresSchema.identityLinkRequests.requestKey, set: detailsOf(record) }),
}

type Transaction = Parameters<Parameters<PostgresDb['transaction']>[0]>[0]

export const createAsyncIdentityRepository = (db: PostgresDb, tables: IdentityTables, upserts: IdentityUpserts): IdentityRepository => {
  const {
    authAccounts, groups, identityExchanges, identityLinkRequests, membershipClaims,
    pageShares, provisionedUsers, scimGroups, scimUsers, users,
  } = tables

  const scimUserSelection = {
    userId: scimUsers.userId,
    userNameKey: scimUsers.userNameKey,
    userName: scimUsers.userName,
    externalId: scimUsers.externalId,
    data: scimUsers.data,
    createdAt: scimUsers.createdAt,
    updatedAt: scimUsers.updatedAt,
    email: users.email,
    name: users.name,
    disabledAt: users.disabledAt,
  }
  const claimsWhere = ({ source, userId, groupKey }: ClaimFilter) => and(
    ...(source === undefined ? [] : [eq(membershipClaims.source, source)]),
    ...(userId === undefined ? [] : [eq(membershipClaims.userId, userId)]),
    ...(groupKey === undefined ? [] : [eq(membershipClaims.groupKey, groupKey)]),
  )
  const claimKey = (source: string, userId: string, groupKey: string) =>
    and(eq(membershipClaims.source, source), eq(membershipClaims.userId, userId), eq(membershipClaims.groupKey, groupKey))

  const write = async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    try {
      return await db.transaction(work)
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicateIdentityError()
      throw error
    }
  }
  /** Locks the active administrators, always in one order, until the transaction ends. */
  const lockAdmins = async (tx: Transaction): Promise<string[]> => {
    const admins = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.role, 'admin'), isNull(users.disabledAt)))
      .orderBy(asc(users.id))
      .for('update')
    return admins.map(({ id }) => id)
  }
  const isLast = (admins: readonly string[], userId: string): boolean => admins.length <= 1 && admins.includes(userId)
  const link = async (tx: Transaction, account: typeof postgresSchema.authAccounts.$inferInsert): Promise<void> => {
    const [taken] = await tx.select({ userId: authAccounts.userId }).from(authAccounts)
      .where(and(eq(authAccounts.provider, account.provider), eq(authAccounts.providerSubject, account.providerSubject)))
      .limit(1)
    if (taken && taken.userId !== account.userId) throw new DuplicateIdentityError()
    await tx.delete(authAccounts).where(and(eq(authAccounts.userId, account.userId), eq(authAccounts.provider, account.provider)))
    await tx.insert(authAccounts).values(account)
  }
  const findExchange = async (key: string) => {
    const [row] = await db.select().from(identityExchanges).where(eq(identityExchanges.key, key)).limit(1)
    return row
  }

  return {
    async insertExchange(record) {
      try {
        await db.insert(identityExchanges).values(record)
        return true
      } catch (error) {
        if (isUniqueConstraintError(error)) return false
        throw error
      }
    },
    findExchange,
    async deleteExchange(key) {
      // The row lock makes a second caller wait, and find nothing.
      return write(async (tx) => {
        const [row] = await tx.select({ key: identityExchanges.key }).from(identityExchanges)
          .where(eq(identityExchanges.key, key)).for('update')
        if (!row) return false
        await tx.delete(identityExchanges).where(eq(identityExchanges.key, key))
        return true
      })
    },
    async deleteExpiredExchanges(now) {
      await db.delete(identityExchanges).where(lte(identityExchanges.expiresAt, now))
    },

    async listAccounts(provider) {
      return db.select().from(authAccounts).where(provider === undefined ? undefined : eq(authAccounts.provider, provider))
    },
    async accountsForUser(userId) {
      return db.select().from(authAccounts).where(eq(authAccounts.userId, userId))
    },
    async unlinkAccounts(userId, provider) {
      await db.delete(authAccounts).where(and(eq(authAccounts.userId, userId), eq(authAccounts.provider, provider)))
    },

    async findProvisioned(userId) {
      const [row] = await db.select().from(provisionedUsers).where(eq(provisionedUsers.userId, userId)).limit(1)
      return row
    },
    async saveProvisioned(record) {
      await upserts.provisioned(db, record)
    },

    async deactivateUser(userId, at) {
      return write(async (tx) => {
        const admins = await lockAdmins(tx)
        const [target] = await tx.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.id, userId)).for('update')
        if (!target) return 'missing'
        if (target.disabledAt !== null) return 'unchanged'
        if (isLast(admins, userId)) return 'last-admin'
        await tx.update(users).set({ disabledAt: at, tokenInvalidBefore: at }).where(eq(users.id, userId))
        return 'done'
      })
    },
    async changeRole(userId, role) {
      return write(async (tx) => {
        const admins = await lockAdmins(tx)
        const [target] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).for('update')
        if (!target) return 'missing'
        if (target.role === role) return 'unchanged'
        if (isLast(admins, userId)) return 'last-admin'
        await tx.update(users).set({ role }).where(eq(users.id, userId))
        return 'done'
      })
    },
    async reactivateUser(userId) {
      await db.update(users).set({ disabledAt: null }).where(eq(users.id, userId))
    },
    async endSessions(userIds, at) {
      if (userIds.length) await db.update(users).set({ tokenInvalidBefore: at }).where(inArray(users.id, [...userIds]))
    },
    async updateUser(userId, patch) {
      try {
        if (Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, userId))
      } catch (error) {
        if (isUniqueConstraintError(error)) throw new DuplicateIdentityError()
        throw error
      }
    },
    async listActiveAdminIds() {
      const rows = await db.select({ id: users.id }).from(users).where(and(eq(users.role, 'admin'), isNull(users.disabledAt)))
      return rows.map(({ id }) => id)
    },
    async revokeSharesBy(userId, at) {
      await db.update(pageShares).set({ revokedAt: at }).where(and(eq(pageShares.createdBy, userId), isNull(pageShares.revokedAt)))
    },

    async listClaims(filter) {
      return db.select().from(membershipClaims).where(claimsWhere(filter))
        .orderBy(asc(membershipClaims.createdAt), asc(membershipClaims.source))
    },
    async insertClaim(claim) {
      try {
        await db.insert(membershipClaims).values(claim)
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error
      }
    },
    async setClaimManaged(source, userId, groupKey, managed) {
      await db.update(membershipClaims).set({ managed }).where(claimKey(source, userId, groupKey))
    },
    async releaseClaims(userId, groupKey) {
      await db.update(membershipClaims).set({ managed: 0 }).where(claimsWhere({ userId, groupKey }))
    },
    async deleteClaim(source, userId, groupKey) {
      await db.delete(membershipClaims).where(claimKey(source, userId, groupKey))
    },

    async listScimUsers() {
      return db.select(scimUserSelection).from(scimUsers).innerJoin(users, eq(users.id, scimUsers.userId))
        .orderBy(asc(scimUsers.createdAt), asc(scimUsers.userId))
    },
    async findScimUser(userId) {
      const [row] = await db.select(scimUserSelection).from(scimUsers).innerJoin(users, eq(users.id, scimUsers.userId))
        .where(eq(scimUsers.userId, userId)).limit(1)
      return row
    },
    async createScimUser({ user, record, provisioned, account }) {
      await write(async (tx) => {
        if (user) await tx.insert(users).values(user)
        await tx.insert(scimUsers).values(record)
        if (provisioned) {
          await tx.delete(provisionedUsers).where(eq(provisionedUsers.userId, provisioned.userId))
          await tx.insert(provisionedUsers).values(provisioned)
        }
        if (account) await link(tx, account)
      })
    },
    async updateScimUser(record, account) {
      await write(async (tx) => {
        await tx.update(scimUsers).set(record).where(eq(scimUsers.userId, record.userId))
        if (account) await link(tx, account)
      })
    },
    async deleteScimUser(userId) {
      await db.delete(scimUsers).where(eq(scimUsers.userId, userId))
    },

    async listScimGroups() {
      return db.select().from(scimGroups).orderBy(asc(scimGroups.createdAt), asc(scimGroups.id))
    },
    async findScimGroup(id) {
      const [row] = await db.select().from(scimGroups).where(eq(scimGroups.id, id)).limit(1)
      return row
    },
    async insertScimGroup(record, group) {
      await write(async (tx) => {
        if (group) await tx.insert(groups).values(group)
        await tx.insert(scimGroups).values(record)
      })
    },
    async updateScimGroup(record) {
      await write(async (tx) => {
        await tx.update(scimGroups).set(record).where(eq(scimGroups.id, record.id))
      })
    },

    async listLinkRequests() {
      return db.select().from(identityLinkRequests).orderBy(asc(identityLinkRequests.createdAt))
    },
    async findLinkRequest(id) {
      const [row] = await db.select().from(identityLinkRequests).where(eq(identityLinkRequests.id, id)).limit(1)
      return row
    },
    async saveLinkRequest(record) {
      await upserts.linkRequest(db, record)
    },
    async deleteLinkRequest(id) {
      await db.delete(identityLinkRequests).where(eq(identityLinkRequests.id, id))
    },
  }
}

export const createPostgresIdentityRepository = (db: PostgresDb): IdentityRepository =>
  createAsyncIdentityRepository(db, postgresSchema, postgresUpserts)
