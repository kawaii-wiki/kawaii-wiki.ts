import { extractSyncedContent, syncedReferenceMarkdown, syncedSourceMarkdown } from '@kawaii-wiki/core'
import { describe, expect, test } from 'vitest'
import { isReferenceText, offerBlock, syncedAt, withdrawBlock, writeOutHere, type TextChange } from './syncedEdit'

const PAGE_ID = '0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11'
const apply = (doc: string, { from, to, insert }: TextChange): string => doc.slice(0, from) + insert + doc.slice(to)

describe('making a synced block', () => {
  const doc = '# Title\n\nFirst line\nsecond line\n\nAfter\n'

  test('takes the whole paragraph of the cursor', () => {
    const at = doc.indexOf('second')
    const next = apply(doc, offerBlock(doc, at, at, 'fallback', 'abcd1234')!)
    expect(next).toBe(`# Title\n\n${syncedSourceMarkdown('abcd1234', 'First line\nsecond line')}\n\nAfter\n`)
    expect(extractSyncedContent(next).blocks.map(({ id, markdown }) => [id, markdown])).toEqual([['abcd1234', 'First line\nsecond line']])
  })

  test('takes the selected lines, without the line that the selection only ends before', () => {
    const next = apply(doc, offerBlock(doc, doc.indexOf('First'), doc.indexOf('second'), 'fallback', 'abcd1234')!)
    expect(extractSyncedContent(next).blocks[0]!.markdown).toBe('First line')
    expect(next).toContain('\n\nsecond line\n\nAfter\n')
  })

  test('writes something to type over on an empty line', () => {
    const next = apply('', offerBlock('', 0, 0, 'Text to show', 'abcd1234')!)
    expect(next).toBe(syncedSourceMarkdown('abcd1234', 'Text to show'))
  })

  test('refuses inside another block and inside a fence', () => {
    const offered = `${syncedSourceMarkdown('abcd1234', 'Shared')}\n`
    const inside = offered.indexOf('Shared')
    expect(offerBlock(offered, inside, inside, 'x', 'efgh5678')).toBeNull()
    const fence = '```\none\ntwo\n```\n'
    expect(offerBlock(fence, fence.indexOf('two'), fence.length, 'x', 'efgh5678')).toBeNull()
  })
})

test('knows a copied reference from other text', () => {
  const reference = syncedReferenceMarkdown({ page: PAGE_ID, block: 'abcd1234' })
  expect(isReferenceText(reference)).toBe(true)
  expect(isReferenceText(`before\n\n${reference}`)).toBe(false)
  expect(isReferenceText(`${reference}\n\nafter`)).toBe(false)
  expect(isReferenceText('```synced\npage: nothing\n```')).toBe(false)
  expect(isReferenceText('plain text')).toBe(false)
})

describe('ending a synced block', () => {
  const reference = syncedReferenceMarkdown({ page: PAGE_ID, block: 'abcd1234' })

  test('finds what the cursor stands in', () => {
    const doc = `intro\n\n${syncedSourceMarkdown('efgh5678', 'Offered')}\n\n${reference}\n`
    expect(syncedAt(doc, 0)).toBeNull()
    expect(syncedAt(doc, doc.indexOf('Offered'))).toMatchObject({ kind: 'source', block: { id: 'efgh5678' } })
    expect(syncedAt(doc, doc.indexOf(PAGE_ID))).toMatchObject({ kind: 'reference', use: { page: PAGE_ID, block: 'abcd1234' } })
  })

  test('keeps the text of a block that is no longer offered', () => {
    const doc = `intro\n\n${syncedSourceMarkdown('efgh5678', 'Offered\n\n- one')}\n\noutro\n`
    const found = syncedAt(doc, doc.indexOf('Offered'))
    expect(found?.kind).toBe('source')
    if (found?.kind === 'source') expect(apply(doc, withdrawBlock(doc, found.block))).toBe('intro\n\nOffered\n\n- one\n\noutro\n')
  })

  test('writes out only the reference at the cursor, also when another says the same', () => {
    const doc = `${reference}\n\nbetween\n\n${reference}\n`
    const found = syncedAt(doc, doc.lastIndexOf(PAGE_ID))
    expect(found?.kind).toBe('reference')
    if (found?.kind === 'reference') expect(apply(doc, writeOutHere(doc, found.use, 'Written out'))).toBe(`${reference}\n\nbetween\n\nWritten out\n`)
  })
})
