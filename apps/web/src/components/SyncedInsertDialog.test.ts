import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Api, type FoundSyncedBlock, type FoundSyncedBlocks } from '@/lib/api'
import SyncedInsertDialog from './SyncedInsertDialog.vue'

const block = (name: string, more: Partial<FoundSyncedBlock> = {}): FoundSyncedBlock =>
  ({ page: name, block: 'abcd1234', path: `docs/${name}`, title: `About ${name}`, excerpt: 'Call 4120', shownOn: 0, ...more })
const found = (blocks: FoundSyncedBlock[], more: Partial<FoundSyncedBlocks> = {}): FoundSyncedBlocks =>
  ({ blocks, total: blocks.length, offered: blocks.length, ...more })

const show = async () => {
  const wrapper = mount(SyncedInsertDialog, { props: { open: true, pageId: 'own' }, attachTo: document.body, global: { stubs: { teleport: true } } })
  await flushPromises()
  const words = wrapper.get<HTMLInputElement>('input[type="search"]')
  return { wrapper, words }
}

describe('SyncedInsertDialog', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  test('starts in the search box, and Enter takes the first block that matches what was typed', async () => {
    const search = vi.spyOn(Api.syncedBlocks, 'search').mockImplementation(async (words) => found(words ? [block('night'), block('day')] : [block('day')]))
    const { wrapper, words } = await show()
    expect(document.activeElement).toBe(words.element)
    expect(search).toHaveBeenLastCalledWith('', 'own')

    await words.setValue('osaka night')
    // An input method that is putting a word together keeps its Enter.
    await words.trigger('keydown', { key: 'Enter', isComposing: true })
    await flushPromises()
    expect(wrapper.emitted('choose')).toBeUndefined()

    // Before the search has run for what was typed, Enter runs it first.
    await words.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(search).toHaveBeenLastCalledWith('osaka night', 'own')
    expect(wrapper.emitted('choose')).toEqual([[block('night')]])
  })

  test('forgets an Enter whose dialog was closed before the answer came, also when it is opened again', async () => {
    const answers: Array<() => void> = []
    vi.spyOn(Api.syncedBlocks, 'search').mockImplementation((words) => new Promise((resolve) => {
      answers.push(() => resolve(found([block(words || 'any')])))
    }))
    const { wrapper, words } = await show()
    await words.setValue('night')
    await words.trigger('keydown', { key: 'Enter' })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    // The list of the dialog as opened again comes first, then what the Enter had asked for.
    answers.at(-1)!()
    await flushPromises()
    answers[1]!()
    await flushPromises()

    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.emitted('choose')).toBeUndefined()
  })

  test('says on each row how many pages show it, what limits it, and when there are more', async () => {
    vi.spyOn(Api.syncedBlocks, 'search').mockResolvedValue(found([block('night', { shownOn: 2 }), block('draft', { limited: 'unpublished' })], { total: 25, offered: 30 }))
    const { wrapper } = await show()

    const [first, second] = wrapper.findAll('li')
    expect(first!.text()).toContain('Shown on 2 pages')
    expect(second!.text()).toContain('Not shown on another page yet')
    expect(second!.text()).toContain('Only editors of its page see it')
    expect(wrapper.text()).toContain('2 of 25 shown.')
  })

  test.each([
    [30, 'No block matches.'],
    [0, 'Nothing found. Make a synced block on its source page first.'],
  ])('words an empty list by whether there are %i blocks at all', async (offered, said) => {
    vi.spyOn(Api.syncedBlocks, 'search').mockResolvedValue(found([], { offered }))
    const { wrapper } = await show()
    expect(wrapper.find('li').exists()).toBe(false)
    expect(wrapper.text()).toContain(said)
  })
})
