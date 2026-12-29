import { and, asc, desc, eq, inArray, lt, lte, ne } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { webhookDeliveries, webhookSubscriptions } from '../schema.ts'
import type { WebhookDeliveryRepository } from '../../repositories/webhooks.ts'

export const createSqliteWebhookDeliveryRepository = (db: DB): WebhookDeliveryRepository => ({
  async findById(id) {
    return db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, id)).get()
  },
  async insert(record) {
    db.insert(webhookDeliveries).values(record).onConflictDoNothing().run()
  },
  async update(id, changes) {
    db.update(webhookDeliveries).set(changes).where(eq(webhookDeliveries.id, id)).run()
  },
  async list(status, limit) {
    const query = db.select().from(webhookDeliveries)
    return (status ? query.where(eq(webhookDeliveries.status, status)) : query)
      .orderBy(desc(webhookDeliveries.createdAt))
      .limit(limit)
      .all()
  },
  async listDue(dueAt, limit, maxAttempts) {
    return db.select().from(webhookDeliveries)
      .where(and(
        lte(webhookDeliveries.nextAttemptAt, dueAt),
        ne(webhookDeliveries.status, 'succeeded'),
        lt(webhookDeliveries.attempts, maxAttempts),
        inArray(
          webhookDeliveries.subscriptionId,
          db.select({ id: webhookSubscriptions.id }).from(webhookSubscriptions).where(eq(webhookSubscriptions.enabled, true)),
        ),
      ))
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(limit)
      .all()
  },
  async claim(id, dueAt, leaseUntil) {
    return db.update(webhookDeliveries).set({ nextAttemptAt: leaseUntil }).where(and(
      eq(webhookDeliveries.id, id),
      lte(webhookDeliveries.nextAttemptAt, dueAt),
      ne(webhookDeliveries.status, 'succeeded'),
    )).returning({ id: webhookDeliveries.id }).all().length > 0
  },
})
