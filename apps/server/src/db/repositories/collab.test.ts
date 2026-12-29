import { expect, test } from 'bun:test'
import { createDb } from '../client.ts'
import { checkCollabStore } from '../collab-store-contract.ts'
import { createSqliteCollabStore } from './collab.ts'

test('sqlite shared editing store', async () => {
  const db = createDb(':memory:')
  await checkCollabStore(createSqliteCollabStore(db))
  expect(db.$client.prepare('SELECT count(*) AS left FROM collab_changes').get()).toEqual({ left: 5 })
  db.$client.close()
})
