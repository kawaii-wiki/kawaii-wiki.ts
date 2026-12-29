import { and, asc, eq, gt, isNull, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { personalApiKeys } from '../schema.ts'
import type { PersonalApiKeyRepository } from '../../repositories/personal-api-keys.ts'

const activeAt = (id: string, now: number) => and(
  eq(personalApiKeys.id, id),
  isNull(personalApiKeys.revokedAt),
  or(isNull(personalApiKeys.expiresAt), gt(personalApiKeys.expiresAt, now)),
)

/** SQLite/libSQL implementation of the driver-neutral personal API key contract. */
export const createSqlitePersonalApiKeyRepository = (db: DB): PersonalApiKeyRepository => ({
  async list(userId) {
    return db.select().from(personalApiKeys)
      .where(userId === undefined ? undefined : eq(personalApiKeys.userId, userId))
      .orderBy(asc(personalApiKeys.createdAt), asc(personalApiKeys.id))
      .all()
  },
  async findById(id) {
    return db.select().from(personalApiKeys).where(eq(personalApiKeys.id, id)).get()
  },
  async findByHash(keyHash) {
    return db.select().from(personalApiKeys).where(eq(personalApiKeys.keyHash, keyHash)).get()
  },
  async insert(key) {
    db.insert(personalApiKeys).values(key).run()
  },
  async replaceSecret(id, keyHash, issuedAt) {
    return db.update(personalApiKeys).set({ keyHash, issuedAt }).where(activeAt(id, issuedAt)).returning({ id: personalApiKeys.id }).all().length > 0
  },
  async revoke(id, revokedAt) {
    db.update(personalApiKeys).set({ revokedAt }).where(and(eq(personalApiKeys.id, id), isNull(personalApiKeys.revokedAt))).run()
  },
  async markUsedIfActive(id, keyHash, usedAt) {
    return db.update(personalApiKeys).set({ lastUsedAt: usedAt })
      .where(and(activeAt(id, usedAt), eq(personalApiKeys.keyHash, keyHash))).returning({ id: personalApiKeys.id }).all().length > 0
  },
})
