import { renderSyncedReference } from '@kawaii-wiki/core'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Api, type SyncedBlockAnswer } from './api'
import { readBlockText } from './blockDom'
import { enhanceSyncedBlocks, forgetSyncedBlocks, refreshSyncedBlocks } from './syncedBlocks'

const PAGE_ID = '0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11'
const place = (block: string): string => renderSyncedReference(`page: ${PAGE_ID}\nblock: ${block}`)!
const shown = (block: string, html: string, canEdit = false): SyncedBlockAnswer => ({
  page: PAGE_ID, block, state: 'shown', html, markdown: '', revision: 'r1',
  source: { path: 'docs/source page', title: 'Source <page>', canEdit },
})
const unavailable = (block: string): SyncedBlockAnswer => ({ page: PAGE_ID, block, state: 'unavailable' })

const textWith = (...blocks: string[]): HTMLElement => {
  const root = document.createElement('div')
  root.innerHTML = blocks.map(place).join('')
  document.body.append(root)
  return root
}

describe('synced blocks on the screen', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    forgetSyncedBlocks()
    document.body.innerHTML = ''
  })

  test('asks once for all of them and shows what the reader may read', async () => {
    const resolve = vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([shown('aaaa1111', '<p>Shared text</p>', true), unavailable('bbbb2222')])
    const enhance = vi.fn()
    const root = textWith('aaaa1111', 'bbbb2222', 'aaaa1111')
    enhanceSyncedBlocks(root, enhance)
    enhanceSyncedBlocks(root, enhance)
    await flushPromises()

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0]![0]).toEqual([{ page: PAGE_ID, block: 'aaaa1111' }, { page: PAGE_ID, block: 'bbbb2222' }])
    const [first, second, third] = [...root.querySelectorAll<HTMLElement>('.kw-synced')]
    expect(first!.dataset.kwSyncedState).toBe('shown')
    expect(first!.querySelector('.kw-synced-body')!.textContent).toBe('Shared text')
    expect(first!.querySelector('.kw-synced-header a')!.getAttribute('href')).toBe('/docs/source%20page')
    expect(first!.querySelector('.kw-synced-header a')!.textContent).toBe('Source <page>')
    expect(first!.querySelector('a.kw-synced-edit')!.getAttribute('href')).toBe('/_edit/docs/source%20page')
    expect(third!.querySelector('.kw-synced-body')!.textContent).toBe('Shared text')
    expect(second!.dataset.kwSyncedState).toBe('unavailable')
    expect(second!.textContent).toBe('This synced block is not available.')
    expect(enhance).toHaveBeenCalledTimes(2)
    // What another page says is not the text of this one, which comments are about.
    expect(readBlockText(first!).text).toBe('')
  })

  test('shows no more of other pages than one answer may hold, however often it is referred to', async () => {
    vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValue([shown('aaaa1111', `<p>${'x'.repeat(900_000)}</p>`)])
    const root = textWith('aaaa1111', 'aaaa1111', 'aaaa1111')
    const states = (): (string | undefined)[] => [...root.querySelectorAll<HTMLElement>('.kw-synced')].map((found) => found.dataset.kwSyncedState)
    enhanceSyncedBlocks(root, () => {})
    await flushPromises()
    expect(states()).toEqual(['shown', 'shown', 'limit'])
    expect(root.querySelectorAll('.kw-synced-body')).toHaveLength(2)

    // A text that is written anew, as a preview, has all of the room again.
    root.innerHTML = [place('aaaa1111'), place('aaaa1111')].join('')
    enhanceSyncedBlocks(root, () => {})
    await flushPromises()
    expect(states()).toEqual(['shown', 'shown'])
  })

  test('asks again after a change and takes away what may no longer be read', async () => {
    const resolve = vi.spyOn(Api.syncedBlocks, 'resolve').mockResolvedValueOnce([shown('aaaa1111', '<p>Before</p>')])
    const root = textWith('aaaa1111')
    enhanceSyncedBlocks(root, () => {})
    await flushPromises()
    expect(root.textContent).toContain('Before')

    resolve.mockResolvedValueOnce([unavailable('aaaa1111')])
    refreshSyncedBlocks()
    refreshSyncedBlocks()
    await vi.advanceTimersByTimeAsync(600)
    await flushPromises()

    expect(resolve).toHaveBeenCalledTimes(2)
    expect(root.textContent).toBe('This synced block is not available.')
  })

  test('says that it could not be loaded, and tries again with the next look', async () => {
    const resolve = vi.spyOn(Api.syncedBlocks, 'resolve').mockRejectedValueOnce(new Error('offline'))
    const root = textWith('aaaa1111')
    enhanceSyncedBlocks(root, () => {})
    await flushPromises()
    expect(root.textContent).toBe('The synced block could not be loaded.')

    resolve.mockResolvedValueOnce([shown('aaaa1111', '<p>Back again</p>')])
    enhanceSyncedBlocks(root, () => {})
    await flushPromises()
    expect(root.textContent).toContain('Back again')
  })

  test('leaves alone what the server has filled already', () => {
    const resolve = vi.spyOn(Api.syncedBlocks, 'resolve')
    const root = textWith('aaaa1111')
    root.querySelector<HTMLElement>('.kw-synced')!.dataset.kwSyncedState = 'shown'
    enhanceSyncedBlocks(root, () => {})
    expect(resolve).not.toHaveBeenCalled()
  })
})
