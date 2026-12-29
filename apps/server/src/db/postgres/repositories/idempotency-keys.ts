import { eq, lt } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { idempotencyKeys } from '../schema.ts'
import type { IdempotencyKeyRepository } from '../../../repositories/idempotency-keys.ts'

/** PostgreSQL implementation of the driver-neutral idempotency key contract. */
export const createPostgresIdempotencyKeyRepository = (db: PostgresDb): IdempotencyKeyRepository => ({
  async claim(id, requestHash, createdAt) {
    const claimed = await db.insert(idempotencyKeys).values({ id, requestHash, result: null, createdAt })
      .onConflictDoNothing().returning({ id: idempotencyKeys.id })
    return claimed.length > 0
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
