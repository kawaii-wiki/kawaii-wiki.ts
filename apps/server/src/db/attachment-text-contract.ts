/** What every driver must do with the text of attachments. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { Principal } from '@kawaii-wiki/core'
import { DOCX_MIME, PDF_MIME } from '../attachments/types.ts'
import { queryWords, wordsOf } from '../attachments/words.ts'
import type { AssetTextRepository, FinishedAssetText } from '../repositories/asset-texts.ts'
import type { AttachmentSearchRepository } from '../repositories/attachment-search.ts'
import type { Services } from '../services/index.ts'

const admin: Principal = { id: 'contract-admin', role: 'admin' }
const MIMES = [PDF_MIME, DOCX_MIME]
const NOW = 1_700_000_000_000
const LEASE = 60_000

const done = (text: string, more: Partial<FinishedAssetText> = {}): FinishedAssetText => ({
  state: 'done', reason: null, hash: 'a'.repeat(64), extractor: 1, text, words: wordsOf(text), truncated: false, finishedAt: NOW, ...more,
})

export const checkAttachmentTexts = async (
  texts: AssetTextRepository,
  search: AttachmentSearchRepository,
  services: Services,
): Promise<void> => {
  const upload = async (id: string, mime: string): Promise<void> => {
    const asset = await services.assets.record({ id, filename: `${id}.file`, storageName: `${id}.file`, mime, size: 10, authorId: null }, admin)
    expect(asset.ok).toBe(true)
  }
  const write = async (path: string, content: string): Promise<void> => {
    expect((await services.pages.create({ path, title: path, content }, admin)).ok).toBe(true)
  }
  const store = async (assetId: string, result: FinishedAssetText): Promise<void> => {
    await texts.requeue({ assetIds: [assetId] }, NOW)
    expect(await texts.claim(assetId, 'store', NOW, NOW + LEASE)).toBe(true)
    expect(await texts.finish(assetId, 'store', result)).toBe(true)
  }
  const found = async (term: string, among = ['pdf', 'docx']): Promise<string[]> =>
    (await search.containing(queryWords(term), among)).sort()
  const dueAt = async (now: number): Promise<string[]> => (await texts.listDue(now, 10)).map(({ assetId }) => assetId)

  await upload('pdf', PDF_MIME)
  await upload('docx', DOCX_MIME)
  await upload('image', 'image/png')
  await write('docs/a', '[file](/assets/pdf.file)')
  await write('docs/b', '[file](/assets/pdf.file) and [other](/assets/docx.file)')

  // Files that were there before are found, once, and only those that can be read.
  await texts.enqueueMissing(MIMES, 1, NOW)
  await texts.enqueueMissing(MIMES, 1, NOW + 5)
  expect(await dueAt(NOW - 1)).toEqual([])
  expect(await texts.listDue(NOW, 10)).toEqual([
    { assetId: 'docx', storageName: 'docx.file', mime: DOCX_MIME, size: 10, attempts: 0 },
    { assetId: 'pdf', storageName: 'pdf.file', mime: PDF_MIME, size: 10, attempts: 0 },
  ])
  expect(await texts.countByState()).toEqual({ pending: 2 })

  // Only one process works on a file. When it disappears, another one takes over.
  const claims = await Promise.all(['one', 'two', 'three'].map((id) => texts.claim('pdf', id, NOW, NOW + LEASE)))
  expect(claims.filter(Boolean)).toHaveLength(1)
  expect(await dueAt(NOW)).toEqual(['docx'])
  expect(await texts.claim('pdf', 'later', NOW + LEASE, NOW + 2 * LEASE)).toBe(true)
  expect(await texts.finish('pdf', ['one', 'two', 'three'][claims.indexOf(true)]!, done('too late'))).toBe(false)
  expect(await found('late')).toEqual([])
  await texts.postpone('pdf', 'later', 'timeout', NOW + 2 * LEASE)
  expect((await texts.listDue(NOW + 2 * LEASE, 10)).find(({ assetId }) => assetId === 'pdf')).toMatchObject({ attempts: 2 })
  expect(await texts.claim('image', 'x', NOW, NOW)).toBe(false)

  // The same words are found with every database.
  await store('pdf', done('The Budget for 2026 is not final. 契約書の第3条、データベースとCafé 𠮷野家 x²'))
  await store('docx', done('Budget 契約 は 書面 हिन्दी'))
  expect(await found('budget')).toEqual(['docx', 'pdf'])
  expect(await found('budget', ['docx'])).toEqual(['docx'])
  expect(await found('budget', [])).toEqual([])
  expect(await found('budget', ['image'])).toEqual([])
  for (const term of ['bud', 'the', 'is', '202', '契約書', '約書', '書の第3', '3条', 'ベース', 'ﾃﾞｰﾀ', 'cafe', 'CAFÉ', '𠮷', '𠮷野', '野家', 'for 20', 'x2']) {
    expect({ term, found: (await found(term)).includes('pdf') }).toEqual({ term, found: true })
  }
  for (const term of ['udget', '026', 'budget 2026', '契約者', '書契', 'テータ', 'not found', '𠮷家', '%', '*', "'"]) {
    expect({ term, found: (await found(term)).includes('pdf') }).toEqual({ term, found: false })
  }
  expect(await found('書面')).toEqual(['docx'])
  expect(await found('हिन्दी')).toEqual(['docx'])

  // More different words than a tsvector can hold.
  const large = Array.from({ length: 80_000 }, (_, index) => `item${index}xyz`).join(' ')
  await store('docx', done(large, { truncated: true, hash: 'b'.repeat(64), finishedAt: NOW + 1 }))
  // MySQL moves a large text into its index in the background, and does not find it for a moment.
  for (let round = 0; round < 50 && !(await found('item79999')).length; round += 1) await Bun.sleep(100)
  expect(await found('item79999')).toEqual(['docx'])
  expect(await found('item79998xyz item79999')).toEqual(['docx'])
  expect(await found('書面')).toEqual([])

  const excerpts = await search.excerpts(['pdf', 'docx', 'image'], 'item40000')
  expect([...excerpts.keys()].sort()).toEqual(['docx', 'pdf'])
  expect(excerpts.get('docx')).toContain('item40000xyz')
  expect(excerpts.get('docx')!.length).toBeLessThan(1_000)
  expect(excerpts.get('pdf')).toStartWith('The Budget')
  expect(await search.excerpts([], 'x')).toEqual(new Map())

  // Every page that uses a file, with what the filters need.
  const uses = await search.listUses()
  expect(uses.map(({ assetId, path }) => `${assetId} ${path}`).sort()).toEqual(['docx docs/b', 'pdf docs/a', 'pdf docs/b'])
  expect(uses.find(({ assetId }) => assetId === 'docx')).toMatchObject({
    filename: 'docx.file', storageName: 'docx.file', mime: DOCX_MIME, title: 'docs/b', labels: '[]', status: 'draft',
    spaceKey: 'docs', authorId: admin.id, authorName: null, authorEmail: null, updatedAt: expect.any(Number),
  })

  // What administrators see.
  expect(await texts.list(undefined, 10, 0)).toEqual([
    { assetId: 'docx', filename: 'docx.file', mime: DOCX_MIME, size: 10, state: 'done', reason: null, hash: 'b'.repeat(64), characters: large.length, truncated: true, attempts: 1, updatedAt: NOW + 1 },
    expect.objectContaining({ assetId: 'pdf', state: 'done', hash: 'a'.repeat(64), truncated: false }),
  ])
  expect((await texts.list('done', 1, 1)).map(({ assetId }) => assetId)).toEqual(['pdf'])
  expect(await texts.list('failed', 10, 0)).toEqual([])

  // A new result replaces the old text. Nothing is left of it.
  await store('docx', done('', { state: 'encrypted', hash: 'c'.repeat(64) }))
  expect(await found('item79999')).toEqual([])
  expect(await texts.countByState()).toEqual({ done: 1, encrypted: 1 })
  expect(await texts.requeue({ states: ['encrypted', 'failed'] }, NOW)).toBe(1)
  expect(await texts.requeue({ assetIds: ['unknown'] }, NOW)).toBe(0)
  expect(await dueAt(NOW)).toEqual(['docx'])

  // A newer extraction reads the files again. Until then the old text stays searchable.
  await texts.enqueueMissing(MIMES, 2, NOW)
  expect(await dueAt(NOW)).toEqual(['docx', 'pdf'])
  expect(await found('budget')).toEqual(['pdf'])
  await store('pdf', done('Budget again', { extractor: 2 }))
  await texts.enqueueMissing(MIMES, 2, NOW)
  expect(await dueAt(NOW)).toEqual(['docx'])

  // Files in the trash are neither read nor listed. Purged ones leave nothing.
  for (const id of ['pdf', 'docx']) expect((await services.assets.remove(id, admin)).ok).toBe(true)
  expect(await dueAt(NOW)).toEqual([])
  expect(await search.listUses()).toEqual([])
  expect(await texts.list(undefined, 10, 0)).toEqual([])
  expect(await texts.countByState()).toEqual({})
  expect((await services.assets.restore('pdf', admin)).ok).toBe(true)
  expect((await search.listUses()).map(({ path }) => path).sort()).toEqual(['docs/a', 'docs/b'])
  expect((await services.assets.remove('pdf', admin)).ok).toBe(true)
  expect((await services.assets.purge('pdf', admin)).ok).toBe(true)
  expect(await found('budget')).toEqual([])
  expect(await search.excerpts(['pdf'], 'budget')).toEqual(new Map())
}
