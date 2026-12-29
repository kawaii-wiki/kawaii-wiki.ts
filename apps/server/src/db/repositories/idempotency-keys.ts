import { eq, lt } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { idempotencyKeys } from '../schema.ts'
import type { IdempotencyKeyRepository } from '../../repositories/idempotency-keys.ts'

/** SQLite/libSQL implementation of the driver-neutral idempotency key contract. */
export const createSqliteIdempotencyKeyRepository = (db: DB): IdempotencyKeyRepository => ({
  async claim(id, requestHash, createdAt) {
    return db.insert(idempotencyKeys).values({ id, requestHash, result: null, createdAt })
      .onConflictDoNothing().returning({ id: idempotencyKeys.id }).all().length > 0
  },
  async find(id) {
    return db.select().from(idempotencyKeys).where(eq(idempotencyKeys.id, id)).get()
  },
  async complete(id, result) {
    db.update(idempotencyKeys).set({ result }).where(eq(idempotencyKeys.id, id)).run()
  },
  async release(id) {
    db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, id)).run()
  },
  async prune(before) {
    db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, before)).run()
  },
})
