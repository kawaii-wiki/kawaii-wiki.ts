import { and, asc, eq, gt, isNull, or } from 'drizzle-orm'
import type { MysqlDb } from '../client.ts'
import { personalApiKeys } from '../schema.ts'
import type { PersonalApiKeyRepository } from '../../../repositories/personal-api-keys.ts'

const activeAt = (id: string, now: number) => and(
  eq(personalApiKeys.id, id),
  isNull(personalApiKeys.revokedAt),
  or(isNull(personalApiKeys.expiresAt), gt(personalApiKeys.expiresAt, now)),
)

/** MySQL implementation of the driver-neutral personal API key contract. */
export const createMysqlPersonalApiKeyRepository = (db: MysqlDb): PersonalApiKeyRepository => ({
  async list(userId) {
    return db.select().from(personalApiKeys)
      .where(userId === undefined ? undefined : eq(personalApiKeys.userId, userId))
      .orderBy(asc(personalApiKeys.createdAt), asc(personalApiKeys.id))
  },
  async findById(id) {
    const [row] = await db.select().from(personalApiKeys).where(eq(personalApiKeys.id, id)).limit(1)
    return row
  },
  async findByHash(keyHash) {
    const [row] = await db.select().from(personalApiKeys).where(eq(personalApiKeys.keyHash, keyHash)).limit(1)
    return row
  },
  async insert(key) {
    await db.insert(personalApiKeys).values(key)
  },
  async replaceSecret(id, keyHash, issuedAt) {
    const [result] = await db.update(personalApiKeys).set({ keyHash, issuedAt }).where(activeAt(id, issuedAt))
    return result.affectedRows > 0
  },
  async revoke(id, revokedAt) {
    await db.update(personalApiKeys).set({ revokedAt }).where(and(eq(personalApiKeys.id, id), isNull(personalApiKeys.revokedAt)))
  },
  async markUsedIfActive(id, keyHash, usedAt) {
    const [result] = await db.update(personalApiKeys).set({ lastUsedAt: usedAt })
      .where(and(activeAt(id, usedAt), eq(personalApiKeys.keyHash, keyHash)))
    return result.affectedRows > 0
  },
})
