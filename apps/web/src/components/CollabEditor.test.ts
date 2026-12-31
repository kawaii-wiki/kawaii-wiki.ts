import { mount } from '@vue/test-utils'
import type * as Y from 'yjs'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useAuth } from '@/stores/auth'
import { Api, setToken } from '@/lib/api'

interface FakeProvider {
  url: string
  room: string
  options: { params?: Record<string, string>; disableBc?: boolean }
  params: Record<string, string>
  doc: Y.Doc
  fire: (event: string, value?: unknown) => void
  disconnect: () => void
}

const mocks = vi.hoisted(() => ({ providers: [] as FakeProvider[] }))

vi.mock('codemirror', () => ({
  basicSetup: [],
}))

vi.mock('@codemirror/view', () => ({
  EditorView: class {
    static lineWrapping = []
    static domEventHandlers = vi.fn(() => [])
    static updateListener = { of: vi.fn(() => []) }
    static decorations = { from: vi.fn(() => []) }
    constructor() {}
    destroy() {}
    focus() {}
  },
  keymap: { of: vi.fn(() => []) },
  WidgetType: class {},
  Decoration: { none: [] },
}))

vi.mock('@codemirror/state', () => ({
  Annotation: { define: vi.fn(() => ({ of: vi.fn() })) },
  EditorState: { create: vi.fn(() => ({})), transactionExtender: { of: vi.fn(() => []) }, transactionFilter: { of: vi.fn(() => []) } },
  RangeSetBuilder: class {},
  Prec: { high: vi.fn((extension: unknown) => extension) },
  StateEffect: { define: vi.fn(() => ({})) },
  StateField: { define: vi.fn(() => ({})) },
}))

vi.mock('@codemirror/lang-markdown', () => ({ markdown: vi.fn(() => []) }))
vi.mock('@codemirror/theme-one-dark', () => ({ oneDark: [] }))
vi.mock('@/lib/sourceComments', () => ({
  commentMarks: vi.fn(() => []),
  placeAtCursor: vi.fn(),
  scrollToMark: vi.fn(),
  showMarks: vi.fn(),
}))
vi.mock('y-codemirror.next', () => ({ yCollab: vi.fn(() => []), yUndoManagerKeymap: [] }))
vi.mock('y-websocket', () => ({
  WebsocketProvider: class {
    awareness = { setLocalStateField: vi.fn() }
    params: Record<string, string>
    disconnect = vi.fn()
    private readonly handlers = new Map<string, (value: unknown) => void>()
    constructor(readonly url: string, readonly room: string, readonly doc: Y.Doc, readonly options: FakeProvider['options']) {
      this.params = options.params ?? {}
      mocks.providers.push(this)
    }
    on(event: string, callback: (value: unknown) => void) {
      this.handlers.set(event, callback)
    }
    fire(event: string, value?: unknown) {
      this.handlers.get(event)?.(value)
    }
    destroy() {}
  },
}))

describe('CollabEditor', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    vi.restoreAllMocks()
    mocks.providers.splice(0)
    vi.spyOn(Api, 'realtimeTicket').mockResolvedValue({ ticket: 'ticket-123', expiresAt: Date.now() + 30_000 })
    setToken('token-123')
    pinia = createPinia()
    setActivePinia(pinia)
    const auth = useAuth()
    auth.user = {
      id: 'u1',
      email: 'ada@example.com',
      name: 'Ada',
      role: 'editor',
      totpEnabled: false,
      profileBio: '',
      profileCoverUrl: '',
      profileLinks: [],
      profileFavoritePages: [],
    }
  })

  const mountEditor = async (modelValue = 'stored text') => {
    const CollabEditor = (await import('./CollabEditor.vue')).default
    const wrapper = mount(CollabEditor, {
      props: { room: 'docs/a page', modelValue },
      global: { plugins: [pinia] },
      attachTo: document.body,
    })
    await vi.waitFor(() => expect(mocks.providers).toHaveLength(1))
    return { wrapper, provider: mocks.providers[0]! }
  }

  test('connects to the encoded room with the current auth token', async () => {
    const { provider } = await mountEditor()
    expect(provider).toMatchObject({
      url: 'ws://localhost:3000/api/collab',
      room: 'docs%2Fa%20page',
      options: { params: { ticket: 'ticket-123' }, disableBc: true },
    })
  })

  test('does not replace the page text before the shared text has arrived', async () => {
    const { wrapper, provider } = await mountEditor()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    provider.doc.getMap('meta').set('room', 'session-1')
    provider.doc.getText('content').insert(0, 'shared text')
    provider.fire('sync', true)
    provider.fire('sync', false)
    expect(wrapper.emitted('session')).toEqual([['session-1'], [null]])
    expect(wrapper.emitted('update:modelValue')).toEqual([['shared text']])
  })

  test('puts text added by the page into the shared text', async () => {
    const { wrapper, provider } = await mountEditor()
    const shared = provider.doc.getText('content')
    shared.insert(0, 'first line\nlast line')
    provider.fire('sync', true)
    await wrapper.setProps({ modelValue: 'first line\nlast line' })

    await wrapper.setProps({ modelValue: 'first line\nlast line\n\n[file](/assets/a.pdf)' })
    expect(shared.toString()).toBe('first line\nlast line\n\n[file](/assets/a.pdf)')
    await wrapper.setProps({ modelValue: 'first line changed\nlast line' })
    expect(shared.toString()).toBe('first line changed\nlast line')
  })

  test('reconnects with a new ticket and the session it was in', async () => {
    const { provider } = await mountEditor()
    provider.doc.getMap('meta').set('room', 'session-1')
    vi.spyOn(Api, 'realtimeTicket').mockResolvedValue({ ticket: 'ticket-456', expiresAt: Date.now() + 30_000 })
    provider.fire('connection-close')
    await vi.waitFor(() => expect(provider.params).toEqual({ ticket: 'ticket-456', session: 'session-1' }))
  })

  test('reports the saved version, and hands over when the page changed elsewhere or the session is gone', async () => {
    const { wrapper, provider } = await mountEditor()
    provider.fire('sync', true)
    provider.doc.getMap('meta').set('updatedAt', 42)
    expect(wrapper.emitted('version')).toEqual([[42]])
    expect(wrapper.emitted('detached')).toBeUndefined()

    provider.doc.getMap('meta').set('stale', true)
    provider.fire('closed')
    expect(wrapper.emitted('detached')).toHaveLength(1)
    expect(provider.disconnect).toHaveBeenCalled()
  })

  test('leaves the others, and keeps passing its own text up, when it is to go on alone', async () => {
    const { wrapper, provider } = await mountEditor()
    provider.doc.getMap('meta').set('room', 'session-1')
    provider.fire('sync', true)
    await wrapper.setProps({ alone: true })
    expect(provider.disconnect).toHaveBeenCalled()
    expect(wrapper.emitted('session')!.at(-1)).toEqual([null])
    expect(wrapper.emitted('detached')).toBeUndefined()

    provider.doc.getText('content').insert(0, 'typed alone')
    expect(wrapper.emitted('update:modelValue')!.at(-1)).toEqual(['typed alone'])
    provider.fire('connection-close')
    expect(Api.realtimeTicket).toHaveBeenCalledTimes(1)
  })

  test('hands over when no ticket can be had', async () => {
    vi.spyOn(Api, 'realtimeTicket').mockRejectedValue(new Error('offline'))
    const CollabEditor = (await import('./CollabEditor.vue')).default
    const wrapper = mount(CollabEditor, { props: { room: 'docs/a', modelValue: 'text' }, global: { plugins: [pinia] } })
    await vi.waitFor(() => expect(wrapper.emitted('detached')).toHaveLength(1))
    expect(mocks.providers).toHaveLength(0)
  })
})
