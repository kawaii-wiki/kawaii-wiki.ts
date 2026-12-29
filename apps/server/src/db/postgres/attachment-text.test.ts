import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkAttachmentTexts } from '../attachment-text-contract.ts'
import { createPostgresAssetTextRepository } from './repositories/asset-texts.ts'
import { createPostgresAttachmentSearchRepository } from './repositories/attachment-search.ts'
import { createPostgresServices } from './services.ts'
import { createPostgresContractDb, testPostgresUrl, type PostgresContractDb } from './test-support.ts'

describe.skipIf(!testPostgresUrl)('postgres attachment text', () => {
  let harness: PostgresContractDb
  beforeAll(async () => { harness = await createPostgresContractDb('kw_attachment_text') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('queues, stores and finds the text of attachments', async () => {
    const { db } = harness
    await checkAttachmentTexts(
      createPostgresAssetTextRepository(db),
      createPostgresAttachmentSearchRepository(db),
      createPostgresServices(harness.client),
    )
  }, 60_000)
})
