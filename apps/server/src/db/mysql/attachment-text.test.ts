import { afterAll, beforeAll, describe, test } from 'bun:test'
import { checkAttachmentTexts } from '../attachment-text-contract.ts'
import { createMysqlAssetTextRepository } from './repositories/asset-texts.ts'
import { createMysqlAttachmentSearchRepository } from './repositories/attachment-search.ts'
import { createMysqlServices } from './services.ts'
import { createMysqlContractDb, testMysqlUrl, type MysqlContractDb } from './test-support.ts'

describe.skipIf(!testMysqlUrl)('mysql attachment text', () => {
  let harness: MysqlContractDb
  beforeAll(async () => { harness = await createMysqlContractDb('kw_attachment_text') }, 30_000)
  afterAll(async () => { await harness?.close() }, 30_000)

  test('queues, stores and finds the text of attachments', async () => {
    const { db } = harness
    await checkAttachmentTexts(
      createMysqlAssetTextRepository(db),
      createMysqlAttachmentSearchRepository(db),
      createMysqlServices(harness.client),
    )
  }, 60_000)
})
