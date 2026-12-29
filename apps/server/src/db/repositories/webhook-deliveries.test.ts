import { afterEach, describe, expect, test } from 'bun:test'
import type { DB } from '../client.ts'
import { createLibsqlDb, createSqliteDb } from '../client.ts'
import type { WebhookDeliveryRecord } from '../../repositories/webhooks.ts'
import { createSqliteWebhookDeliveryRepository } from './webhook-deliveries.ts'
import { createSqliteWebhookSubscriptionRepository } from './webhook-subscriptions.ts'

const databases: DB[] = []

afterEach(() => {
  while (databases.length) databases.pop()?.$client.close()
})

const drivers = [
  ['sqlite', () => createSqliteDb(':memory:')],
  ['libsql', () => createLibsqlDb({ driver: 'libsql', url: ':memory:', authToken: null, replicaPath: null })],
] as const

const delivery = (
  id: string,
  createdAt: number,
  status: WebhookDeliveryRecord['status'] = 'pending',
  attempts = 0,
  nextAttemptAt: number | null = createdAt,
): WebhookDeliveryRecord => ({
  id,
  subscriptionId: 'subscription-1',
  eventId: `event-${id}`,
  eventType: 'page.updated',
  payload: '{}',
  status,
  attempts,
  nextAttemptAt,
  responseStatus: null,
  responseBody: null,
  error: null,
  createdAt,
  updatedAt: createdAt,
  deliveredAt: null,
})

describe.each(drivers)('%s webhook delivery repository contract', (_driver, create) => {
  test('stores, filters, orders, updates, and selects retryable due deliveries', async () => {
    const db = create()
    databases.push(db)
    const repository = createSqliteWebhookDeliveryRepository(db)
    const subscriptions = createSqliteWebhookSubscriptionRepository(db)
    await subscriptions.insert({
      id: 'subscription-1', name: 'Hook', targetUrl: 'https://example.com', secret: 's', eventTypes: '[]', enabled: true, createdAt: 1, updatedAt: 1,
    })

    await repository.insert(delivery('older', 10, 'failed', 1, 50))
    await repository.insert(delivery('newer', 20, 'pending', 0, 100))
    await repository.insert(delivery('done', 30, 'succeeded', 1, null))
    await repository.insert(delivery('exhausted', 40, 'failed', 3, 40))

    expect((await repository.list(undefined, 2)).map((row) => row.id)).toEqual(['exhausted', 'done'])
    expect((await repository.list('failed', 10)).map((row) => row.id)).toEqual(['exhausted', 'older'])
    expect((await repository.listDue(75, 10, 3)).map((row) => row.id)).toEqual(['older'])

    // Deliveries of a disabled subscription must not take the places of others.
    await subscriptions.update('subscription-1', { enabled: false, updatedAt: 2 })
    expect(await repository.listDue(75, 10, 3)).toEqual([])
    await subscriptions.update('subscription-1', { enabled: true, updatedAt: 3 })

    expect(await repository.claim('older', 75, 135)).toBe(true)
    expect(await repository.claim('older', 75, 135)).toBe(false)
    expect(await repository.listDue(75, 10, 3)).toEqual([])
    expect(await repository.claim('newer', 75, 135)).toBe(false)
    expect(await repository.claim('done', 75, 135)).toBe(false)

    await repository.update('older', {
      status: 'succeeded',
      attempts: 2,
      nextAttemptAt: null,
      responseStatus: 200,
      responseBody: 'ok',
      error: null,
      updatedAt: 80,
      deliveredAt: 80,
    })
    expect(await repository.findById('older')).toMatchObject({
      status: 'succeeded', attempts: 2, nextAttemptAt: null, responseStatus: 200, responseBody: 'ok', deliveredAt: 80,
    })
    expect(await repository.findById('missing')).toBeUndefined()
  })
})
