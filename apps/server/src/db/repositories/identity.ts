import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { isUniqueConstraintError } from '../errors.ts'
import {
  authAccounts,
  groups,
  identityExchanges,
  identityLinkRequests,
  membershipClaims,
  pageShares,
  provisionedUsers,
  scimGroups,
  scimUsers,
  users,
} from '../schema.ts'
import { DuplicateIdentityError, type ClaimFilter, type IdentityRepository } from '../../repositories/identity.ts'

type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0]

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

export const createSqliteIdentityRepository = (db: DB): IdentityRepository => {
  /** Takes the write lock at the start, so what was read still holds when it is written. */
  const write = <T>(work: (tx: Transaction) => T): T => {
    try {
      return db.transaction(work, { behavior: 'immediate' })
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new DuplicateIdentityError()
      throw error
    }
  }
  const isLastAdmin = (tx: Transaction, userId: string): boolean => {
    const admins = tx.select({ id: users.id }).from(users).where(and(eq(users.role, 'admin'), isNull(users.disabledAt))).all()
    return admins.length <= 1 && admins.some(({ id }) => id === userId)
  }
  const link = (tx: Transaction, account: typeof authAccounts.$inferInsert): void => {
    const taken = tx.select({ userId: authAccounts.userId }).from(authAccounts)
      .where(and(eq(authAccounts.provider, account.provider), eq(authAccounts.providerSubject, account.providerSubject)))
      .get()
    if (taken && taken.userId !== account.userId) throw new DuplicateIdentityError()
    tx.delete(authAccounts).where(and(eq(authAccounts.userId, account.userId), eq(authAccounts.provider, account.provider))).run()
    tx.insert(authAccounts).values(account).run()
  }

  return {
    async insertExchange(record) {
      return db.insert(identityExchanges).values(record).onConflictDoNothing().returning({ key: identityExchanges.key }).all().length > 0
    },
    async findExchange(key) {
      return db.select().from(identityExchanges).where(eq(identityExchanges.key, key)).get()
    },
    async deleteExchange(key) {
      return db.delete(identityExchanges).where(eq(identityExchanges.key, key)).returning({ key: identityExchanges.key }).all().length > 0
    },
    async deleteExpiredExchanges(now) {
      db.delete(identityExchanges).where(lte(identityExchanges.expiresAt, now)).run()
    },

    async listAccounts(provider) {
      return db.select().from(authAccounts).where(provider === undefined ? undefined : eq(authAccounts.provider, provider)).all()
    },
    async accountsForUser(userId) {
      return db.select().from(authAccounts).where(eq(authAccounts.userId, userId)).all()
    },
    async unlinkAccounts(userId, provider) {
      db.delete(authAccounts).where(and(eq(authAccounts.userId, userId), eq(authAccounts.provider, provider))).run()
    },

    async findProvisioned(userId) {
      return db.select().from(provisionedUsers).where(eq(provisionedUsers.userId, userId)).get()
    },
    async saveProvisioned(record) {
      db.insert(provisionedUsers).values(record)
        .onConflictDoUpdate({ target: provisionedUsers.userId, set: record })
        .run()
    },

    async deactivateUser(userId, at) {
      return write((tx) => {
        const target = tx.select({ disabledAt: users.disabledAt }).from(users).where(eq(users.id, userId)).get()
        if (!target) return 'missing'
        if (target.disabledAt !== null) return 'unchanged'
        if (isLastAdmin(tx, userId)) return 'last-admin'
        tx.update(users).set({ disabledAt: at, tokenInvalidBefore: at }).where(eq(users.id, userId)).run()
        return 'done'
      })
    },
    async changeRole(userId, role) {
      return write((tx) => {
        const target = tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).get()
        if (!target) return 'missing'
        if (target.role === role) return 'unchanged'
        if (isLastAdmin(tx, userId)) return 'last-admin'
        tx.update(users).set({ role }).where(eq(users.id, userId)).run()
        return 'done'
      })
    },
    async reactivateUser(userId) {
      db.update(users).set({ disabledAt: null }).where(eq(users.id, userId)).run()
    },
    async endSessions(userIds, at) {
      if (userIds.length) db.update(users).set({ tokenInvalidBefore: at }).where(inArray(users.id, [...userIds])).run()
    },
    async updateUser(userId, patch) {
      try {
        if (Object.keys(patch).length) db.update(users).set(patch).where(eq(users.id, userId)).run()
      } catch (error) {
        if (isUniqueConstraintError(error)) throw new DuplicateIdentityError()
        throw error
      }
    },
    async listActiveAdminIds() {
      return db.select({ id: users.id }).from(users).where(and(eq(users.role, 'admin'), isNull(users.disabledAt))).all().map(({ id }) => id)
    },
    async revokeSharesBy(userId, at) {
      db.update(pageShares).set({ revokedAt: at }).where(and(eq(pageShares.createdBy, userId), isNull(pageShares.revokedAt))).run()
    },

    async listClaims(filter) {
      return db.select().from(membershipClaims).where(claimsWhere(filter))
        .orderBy(asc(membershipClaims.createdAt), asc(membershipClaims.source)).all()
    },
    async insertClaim(claim) {
      db.insert(membershipClaims).values(claim).onConflictDoNothing().run()
    },
    async setClaimManaged(source, userId, groupKey, managed) {
      db.update(membershipClaims).set({ managed }).where(claimKey(source, userId, groupKey)).run()
    },
    async releaseClaims(userId, groupKey) {
      db.update(membershipClaims).set({ managed: 0 }).where(claimsWhere({ userId, groupKey })).run()
    },
    async deleteClaim(source, userId, groupKey) {
      db.delete(membershipClaims).where(claimKey(source, userId, groupKey)).run()
    },

    async listScimUsers() {
      return db.select(scimUserSelection).from(scimUsers).innerJoin(users, eq(users.id, scimUsers.userId))
        .orderBy(asc(scimUsers.createdAt), asc(scimUsers.userId)).all()
    },
    async findScimUser(userId) {
      return db.select(scimUserSelection).from(scimUsers).innerJoin(users, eq(users.id, scimUsers.userId))
        .where(eq(scimUsers.userId, userId)).get()
    },
    async createScimUser({ user, record, provisioned, account }) {
      write((tx) => {
        if (user) tx.insert(users).values(user).run()
        tx.insert(scimUsers).values(record).run()
        if (provisioned) {
          tx.insert(provisionedUsers).values(provisioned)
            .onConflictDoUpdate({ target: provisionedUsers.userId, set: provisioned })
            .run()
        }
        if (account) link(tx, account)
      })
    },
    async updateScimUser(record, account) {
      write((tx) => {
        tx.update(scimUsers).set(record).where(eq(scimUsers.userId, record.userId)).run()
        if (account) link(tx, account)
      })
    },
    async deleteScimUser(userId) {
      db.delete(scimUsers).where(eq(scimUsers.userId, userId)).run()
    },

    async listScimGroups() {
      return db.select().from(scimGroups).orderBy(asc(scimGroups.createdAt), asc(scimGroups.id)).all()
    },
    async findScimGroup(id) {
      return db.select().from(scimGroups).where(eq(scimGroups.id, id)).get()
    },
    async insertScimGroup(record, group) {
      write((tx) => {
        if (group) tx.insert(groups).values(group).run()
        tx.insert(scimGroups).values(record).run()
      })
    },
    async updateScimGroup(record) {
      write((tx) => {
        tx.update(scimGroups).set(record).where(eq(scimGroups.id, record.id)).run()
      })
    },

    async listLinkRequests() {
      return db.select().from(identityLinkRequests).orderBy(asc(identityLinkRequests.createdAt)).all()
    },
    async findLinkRequest(id) {
      return db.select().from(identityLinkRequests).where(eq(identityLinkRequests.id, id)).get()
    },
    async saveLinkRequest(record) {
      const { id: _id, createdAt: _createdAt, ...details } = record
      db.insert(identityLinkRequests).values(record)
        .onConflictDoUpdate({ target: identityLinkRequests.requestKey, set: details })
        .run()
    },
    async deleteLinkRequest(id) {
      db.delete(identityLinkRequests).where(eq(identityLinkRequests.id, id)).run()
    },
  }
}
