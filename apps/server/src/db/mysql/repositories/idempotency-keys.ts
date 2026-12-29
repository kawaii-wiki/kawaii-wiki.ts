import { eq, lt } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { MysqlDb } from '../client.ts'
import { idempotencyKeys } from '../schema.ts'
import type { IdempotencyKeyRepository } from '../../../repositories/idempotency-keys.ts'

/** MySQL implementation of the driver-neutral idempotency key contract. */
export const createMysqlIdempotencyKeyRepository = (db: MysqlDb): IdempotencyKeyRepository => ({
  async claim(id, requestHash, createdAt) {
    try {
      await db.insert(idempotencyKeys).values({ id, requestHash, result: null, createdAt })
      return true
    } catch (error) {
      if (isUniqueConstraintError(error)) return false
      throw error
    }
  },
  async find(id) {
    const [row] = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.id, id)).limit(1)
    return row
  },
  async complete(id, result) {
    await db.update(idempotencyKeys).set({ result }).where(eq(idempotencyKeys.id, id))
  },
  async release(id) {
    await db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, id))
  },
  async prune(before) {
    await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, before))
  },
})
