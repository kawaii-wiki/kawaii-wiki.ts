import { afterEach, expect, test } from 'bun:test'
import { err, ok } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteIdempotencyKeyRepository } from '../db/repositories/idempotency-keys.ts'
import { createIdempotencyService } from './idempotency.ts'

const databases: DB[] = []
afterEach(() => { for (const db of databases.splice(0)) db.$client.close() })

const setUp = () => {
  const db = createDb(':memory:')
  databases.push(db)
  return { db, service: createIdempotencyService(createSqliteIdempotencyKeyRepository(db)) }
}

test('a change that stopped halfway is not made again', async () => {
  const { service } = setUp()
  let runs = 0
  const change = async () => {
    runs += 1
    throw new Error('the process stopped')
  }
  await expect(service.once('client', 'key', 'request', change)).rejects.toThrow('the process stopped')
  expect(await service.once('client', 'key', 'request', change)).toEqual({ kind: 'unfinished' })
  expect(runs).toBe(1)
})

test('keys belong to one owner and one request, are freed by a refusal, and end after a day', async () => {
  const { db, service } = setUp()
  const make = (value: string) => async () => ok(value)
  expect(await service.once('client', 'key', 'request', async () => err('refused'))).toEqual({ kind: 'failed', error: 'refused' })
  expect(await service.once('client', 'key', 'request', make('first'))).toEqual({ kind: 'done', value: 'first', replayed: false })
  expect(await service.once('client', 'key', 'request', make('second'))).toEqual({ kind: 'done', value: 'first', replayed: true })
  expect(await service.once('client', 'key', 'other request', make('second'))).toEqual({ kind: 'mismatch' })
  expect(await service.once('other client', 'key', 'request', make('theirs'))).toMatchObject({ value: 'theirs', replayed: false })
  db.$client.exec(`UPDATE idempotency_keys SET created_at = ${Date.now() - 25 * 60 * 60 * 1000}`)
  expect(await service.once('client', 'key', 'request', make('next day'))).toMatchObject({ value: 'next day', replayed: false })
})
