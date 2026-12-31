import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Page, PageTemplate, PublicUser, SpaceView } from '@/lib/api'
import { ApiClientError } from '@/lib/api'
import { movePreview, spaceView } from '@/test/spaces'
import { useToast } from '@/composables/useToast'
import { useAuth } from '@/stores/auth'
import { useSpaces } from '@/stores/spaces'
import PageEdit from './PageEdit.vue'

const api = vi.hoisted(() => ({
  listPages: vi.fn(),
  publicSettings: vi.fn(),
  preferences: vi.fn(),
  updatePreferences: vi.fn(),
  templates: vi.fn(),
  getPage: vi.fn(),
  assetUsage: vi.fn(),
  previewMove: vi.fn(),
  updatePage: vi.fn(),
  movePage: vi.fn(),
  createPage: vi.fn(),
  deletePage: vi.fn(),
  archivePage: vi.fn(),
  comments: vi.fn(),
  syncedBlocks: { ofPage: vi.fn(), impact: vi.fn() },
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

vi.mock('@/composables/usePresence', () => ({
  usePresence: () => ({ viewers: [] }),
}))

const asked = vi.hoisted(() => ({ titles: [] as (string | undefined)[] }))

vi.mock('@/composables/useDialogs', () => ({
  useDialogs: () => ({
    confirm: ({ title, message }: { title?: string; message: string }) => {
      asked.titles.push(title)
      return Promise.resolve(window.confirm(message))
    },
    prompt: ({ message, defaultValue }: { message: string; defaultValue?: string }) =>
      Promise.resolve(window.prompt(message, defaultValue)),
  }),
}))

vi.mock('@/composables/useMarkdownFeatures', async () => {
  const { ref } = await import('vue')
  return {
    useMarkdownFeatures: () => ({
      markdownFeatures: ref({}),
      markdownRenderer: ref({
        renderMarkdown: (content: string) => ({ html: `<div class="mock-rendered-markdown">${content}</div>` }),
      }),
    }),
  }
})

vi.mock('@/lib/markdownEnhance', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/markdownEnhance')>(),
  vMarkdownEnhance: {},
}))

vi.mock('vue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue')>()
  const AsyncStub = actual.defineComponent({
    name: 'EditorStub',
    props: ['modelValue', 'alone'],
    emits: ['update:modelValue', 'version', 'session', 'detached'],
    template: '<textarea aria-label="Editor content" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  })
  return {
    ...actual,
    defineAsyncComponent: () => AsyncStub,
  }
})

const user = (): PublicUser => ({
  id: 'editor-1',
  email: 'editor@example.com',
  name: 'Editor',
  role: 'editor',
  totpEnabled: false,
  profileBio: '',
  profileCoverUrl: '',
  profileLinks: [],
  profileFavoritePages: [],
})

const page = (patch: Partial<Page> = {}): Page => ({
  id: 'p1',
  path: 'docs/source',
  title: 'Source',
  description: '',
  icon: '',
  coverUrl: '',
  coverPosition: 'center',
  content: '# Source\n',
  renderedHtml: '<h1>Source</h1>',
  toc: [],
  contentType: 'markdown',
  lifecycle: 'active',
  status: 'draft',
  labels: [],
  ownerId: null,
  authorId: 'editor-1',
  reviewAt: null,
  publishAt: null,
  navOrder: null,
  pinned: false,
  spaceKey: 'main',
  locale: 'und',
  createdAt: 1,
  updatedAt: 10,
  ...patch,
})

const settle = async (): Promise<void> => {
  await flushPromises()
  await Promise.resolve()
}

async function mountEdit(
  path = '/_edit/docs/source',
  { role = 'editor', spaces = [], routed = false }: { role?: PublicUser['role']; spaces?: SpaceView[]; routed?: boolean } = {},
): Promise<{ wrapper: VueWrapper; router: Router }> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/_new', name: 'new', component: PageEdit },
      { path: '/_edit/:path(.*)*', name: 'edit', component: PageEdit },
      { path: '/:path(.*)*', name: 'page', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuth(pinia).user = { ...user(), role }
  useSpaces(pinia).list = spaces
  // The question about leaving is only asked of a view that the router shows.
  const wrapper = mount(routed ? RouterView : PageEdit, {
    attachTo: document.body,
    global: { plugins: [pinia, router] },
  })
  await settle()
  return { wrapper, router }
}

function saveButton(wrapper: VueWrapper) {
  const button = wrapper.findAll('button').find((item) => item.text() === 'Save')
  expect(button).toBeTruthy()
  return button!
}

function pathInput(wrapper: VueWrapper) {
  const input = wrapper.findAll('input').find((item) => (item.element as HTMLInputElement).value === 'docs/source')
  expect(input).toBeTruthy()
  return input!
}

async function openSettings(wrapper: VueWrapper): Promise<void> {
  const button = wrapper.findAll('button').find((item) => item.text() === 'Page settings')
  expect(button).toBeTruthy()
  await button!.trigger('click')
  await settle()
}

describe('PageEdit', () => {
  const wrappers: VueWrapper[] = []
  const OFFERING = '<!-- kw:synced v=1 id=abcd1234 -->\n\nCall 4120\n\n<!-- /kw:synced -->\n'

  beforeEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
    for (const mock of Object.values(api).flatMap((found) => (typeof found === 'function' ? [found] : Object.values(found)))) mock.mockReset()
    api.listPages.mockResolvedValue([page()])
    api.publicSettings.mockResolvedValue({ defaultLocale: 'und', defaultEditorMode: 'markdown' })
    api.preferences.mockResolvedValue({ 'editor:mode': 'markdown' })
    api.updatePreferences.mockResolvedValue({})
    api.templates.mockResolvedValue([])
    api.getPage.mockResolvedValue(page())
    api.assetUsage.mockResolvedValue([])
    api.comments.mockResolvedValue({ comments: [], policy: { mode: 'authenticated', visible: true, writable: true, groupKey: null, manageable: true, archived: false } })
    api.previewMove.mockImplementation(async (from: string, to: string) => movePreview(from, to))
  })

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) wrapper.unmount()
    document.body.innerHTML = ''
  })

  test('saves edits with the expected revision timestamp and navigates to the page', async () => {
    api.updatePage.mockImplementation(async (_path: string, body: Partial<Page>) => page({
      title: body.title ?? 'Source',
      content: body.content ?? '# Source\n',
      updatedAt: 20,
    }))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    await openSettings(mounted.wrapper)
    await mounted.wrapper.find('input[aria-label="Page title"]').setValue('Updated source')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    // Only the edited field: the rest may have been changed by someone else.
    expect(api.updatePage).toHaveBeenCalledWith('docs/source', { title: 'Updated source', expectedUpdatedAt: 10 })
    expect(mounted.router.currentRoute.value.path).toBe('/docs/source')
  })

  test('a save during shared editing names the session its text is in sync with', async () => {
    api.updatePage.mockResolvedValue(page({ updatedAt: 30 }))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    const shared = mounted.wrapper.findComponent({ name: 'EditorStub' })
    shared.vm.$emit('session', 'session-1')
    shared.vm.$emit('update:modelValue', '# Shared text')
    await settle()
    await saveButton(mounted.wrapper).trigger('click')
    await settle()
    expect(api.updatePage).toHaveBeenCalledWith('docs/source', {
      content: '# Shared text', expectedUpdatedAt: 10, collabSession: 'session-1',
    })
  })

  test('shared editing keeps the version current and hands over to solo editing when it ends', async () => {
    api.updatePage.mockResolvedValue(page({ updatedAt: 30 }))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    const shared = mounted.wrapper.findComponent({ name: 'EditorStub' })
    shared.vm.$emit('update:modelValue', '# Shared text')
    shared.vm.$emit('version', 25)
    shared.vm.$emit('detached')
    await settle()

    expect(mounted.wrapper.text()).toContain('Shared editing ended')
    // The first stub is the editor; the attachment list is one too.
    expect((mounted.wrapper.find('textarea[aria-label="Editor content"]').element as HTMLTextAreaElement).value).toBe('# Shared text')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()
    expect(api.updatePage).toHaveBeenCalledWith('docs/source', { content: '# Shared text', expectedUpdatedAt: 25 })
  })

  // Only the shared editor is told which room it is in.
  const sharedEditor = (wrapper: VueWrapper) => wrapper.find('textarea[room="docs/source"]')
  const typeShared = async (wrapper: VueWrapper, content: string): Promise<void> => {
    const shared = wrapper.findComponent({ name: 'EditorStub' })
    shared.vm.$emit('session', 'session-1')
    await settle()
    shared.vm.$emit('update:modelValue', content)
    await settle()
  }
  const unload = (): boolean => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  test('leaves without a question when shared editing has saved the text by itself', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const mounted = await mountEdit('/_edit/docs/source', { routed: true })
    wrappers.push(mounted.wrapper)
    await typeShared(mounted.wrapper, '# Shared text')

    expect(unload()).toBe(false)
    await mounted.router.push('/')
    expect(confirm).not.toHaveBeenCalled()
    expect(mounted.router.currentRoute.value.path).toBe('/')
  })

  test('says that the automatically saved text stays when it asks about other changes', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const mounted = await mountEdit('/_edit/docs/source', { routed: true })
    wrappers.push(mounted.wrapper)
    await typeShared(mounted.wrapper, '# Shared text')
    await openSettings(mounted.wrapper)
    await mounted.wrapper.find('input[aria-label="Page title"]').setValue('Renamed')

    expect(unload()).toBe(true)
    await mounted.router.push('/')
    expect(confirm).toHaveBeenCalledWith('What was saved automatically stays. Discard the changes that are not saved?')
    expect(mounted.router.currentRoute.value.path).toBe('/_edit/docs/source')
  })

  test('does not share the editing of a page that offers a block, and says why', async () => {
    api.getPage.mockResolvedValue(page({ content: OFFERING }))
    api.syncedBlocks.ofPage.mockResolvedValue({ page: 'p1', path: 'docs/source', blocks: [] })
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const mounted = await mountEdit('/_edit/docs/source', { routed: true })
    wrappers.push(mounted.wrapper)

    expect(sharedEditor(mounted.wrapper).exists()).toBe(false)
    expect(mounted.wrapper.text()).toContain('is not edited together')
    mounted.wrapper.findComponent({ name: 'EditorStub' }).vm.$emit('update:modelValue', OFFERING.replace('4120', '41'))
    await settle()
    await mounted.router.push('/')
    expect(confirm).toHaveBeenCalledWith('Discard unsaved changes?')
  })

  test('leaves the others, and keeps the editor, when a block is made while editing together', async () => {
    api.updatePage.mockResolvedValue(page({ updatedAt: 30 }))
    api.syncedBlocks.ofPage.mockResolvedValue({ page: 'p1', path: 'docs/source', blocks: [] })
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    await typeShared(mounted.wrapper, '# Shared text')
    const editor = sharedEditor(mounted.wrapper).element
    await typeShared(mounted.wrapper, OFFERING)

    // The same editor, so that the cursor stays where the block was made.
    expect(sharedEditor(mounted.wrapper).element).toBe(editor)
    expect(mounted.wrapper.findComponent({ name: 'EditorStub' }).props('alone')).toBe(true)
    expect(mounted.wrapper.text()).toContain('is not edited together')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()
    expect(api.updatePage).toHaveBeenCalledWith('docs/source', { content: OFFERING, expectedUpdatedAt: 10 })
  })

  const roundTripThroughSettings = async (wrapper: VueWrapper): Promise<void> => {
    await openSettings(wrapper)
    await wrapper.findAll('button').find((button) => button.text() === 'Back to editor')!.trigger('click')
    await settle()
  }

  // A new shared editor would join the others and put their older text over what is typed here.
  test('keeps the text of a block made while editing together after the page settings, and shares it no more', async () => {
    api.updatePage.mockResolvedValue(page({ updatedAt: 30 }))
    api.syncedBlocks.ofPage.mockResolvedValue({ page: 'p1', path: 'docs/source', blocks: [] })
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    await typeShared(mounted.wrapper, OFFERING)
    await roundTripThroughSettings(mounted.wrapper)

    expect(sharedEditor(mounted.wrapper).exists()).toBe(false)
    // The editor in its place is the one that is not given a room.
    expect(mounted.wrapper.get<HTMLTextAreaElement>('textarea[aria-label="Editor content"]').element.value).toBe(OFFERING)
    expect(mounted.wrapper.text()).toContain('is not edited together')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()
    expect(api.updatePage).toHaveBeenCalledWith('docs/source', { content: OFFERING, expectedUpdatedAt: 10 })
  })

  test('goes on editing together after the page settings where no block was made', async () => {
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    await typeShared(mounted.wrapper, '# Shared text')
    await roundTripThroughSettings(mounted.wrapper)
    expect(sharedEditor(mounted.wrapper).exists()).toBe(true)
  })

  test('shows the review date as the local day it was saved for', async () => {
    api.getPage.mockResolvedValue(page({ reviewAt: new Date('2026-12-30T00:00:00').getTime() }))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    await openSettings(mounted.wrapper)
    expect(mounted.wrapper.findAll('input[type="date"]').map((input) => (input.element as HTMLInputElement).value)).toContain('2026-12-30')
  })

  test('keeps a conflict draft, loads the latest page, and restores the draft on request', async () => {
    api.getPage
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce(page({ title: 'Latest source', content: '# Latest\n', updatedAt: 11 }))
    api.updatePage.mockRejectedValue(new ApiClientError(
      'This changed before your save finished.',
      'conflict',
      409,
      'Page changed since you opened it',
    ))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    await openSettings(mounted.wrapper)
    await mounted.wrapper.find('input[aria-label="Page title"]').setValue('Draft source')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(mounted.wrapper.text()).toContain('Unsaved draft kept')
    expect(mounted.wrapper.text()).toContain('Latest source')

    const restore = mounted.wrapper.findAll('button').find((item) => item.text() === 'Restore my draft')
    expect(restore).toBeTruthy()
    await restore!.trigger('click')
    await openSettings(mounted.wrapper)
    expect((mounted.wrapper.find('input[aria-label="Page title"]').element as HTMLInputElement).value).toBe('Draft source')
  })

  test('asks before moving a page with inbound links and cancels without saving', async () => {
    api.previewMove.mockResolvedValue(movePreview('docs/source', 'docs/moved', {
      links: { rewritten: [{ path: 'docs/other', title: 'Other' }], redirected: [], broken: [], toPersonal: [], redirects: true },
    }))
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    await openSettings(mounted.wrapper)
    await pathInput(mounted.wrapper).setValue('docs/moved')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('The links in 1 other page follow.'))
    expect(api.updatePage).not.toHaveBeenCalled()
    expect((pathInput(mounted.wrapper).element as HTMLInputElement).value).toBe('docs/source')
  })

  const offering = (): void => {
    api.getPage.mockResolvedValue(page({ content: OFFERING }))
    api.syncedBlocks.ofPage.mockResolvedValue({ page: 'p1', path: 'docs/source', blocks: [{ id: 'abcd1234', markdown: 'Call 4120', shownOn: [{ path: 'docs/a', title: 'A' }] }] })
    api.syncedBlocks.impact.mockResolvedValue({ pages: 3, named: [{ path: 'docs/a', title: 'A' }] })
  }

  test('asks before a save that takes away a block that other pages show', async () => {
    offering()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    mounted.wrapper.findComponent({ name: 'EditorStub' }).vm.$emit('update:modelValue', 'Gone\n')
    await settle()
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(api.syncedBlocks.impact).toHaveBeenCalledWith(['docs/source'], { blocks: ['abcd1234'] })
    expect(confirm.mock.calls[0]![0]).toContain('3 pages')
    expect(confirm.mock.calls[0]![0]).toContain('Shown on: A and 2 more')
    expect(asked.titles.at(-1)).toBe('Remove and save')
    expect(api.updatePage).not.toHaveBeenCalled()
  })

  test.each([
    ['takes a block away', 'Gone\n', 'Saved. A synced block is no longer shown on 3 pages.'],
    ['rewrites a block', OFFERING.replace('4120', '4130'), 'Saved, and updated on 3 pages that show its synced blocks.'],
  ])('says after a save that %s what became of the other pages', async (_, content, said) => {
    offering()
    api.updatePage.mockResolvedValue(page({ content }))
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const toasts = useToast()
    for (const { id } of toasts.messages.value) toasts.dismiss(id)
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    mounted.wrapper.findComponent({ name: 'EditorStub' }).vm.$emit('update:modelValue', content)
    await settle()
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(toasts.messages.value.map(({ message }) => message)).toEqual([said])
  })

  test('says in the question about a move that other pages lose the blocks', async () => {
    offering()
    api.previewMove.mockResolvedValue(movePreview('docs/source', 'docs/moved', {
      access: { gainReading: 0, loseReading: 1, gainEditing: 0, loseEditing: 0, publicBefore: false, publicAfter: false },
    }))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    await openSettings(mounted.wrapper)
    await pathInput(mounted.wrapper).setValue('docs/moved')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(confirm.mock.calls[0]![0]).toContain('3 other pages')
    expect(api.movePage).not.toHaveBeenCalled()
  })

  test('saves nothing when the new path is taken', async () => {
    api.previewMove.mockResolvedValue(movePreview('docs/source', 'docs/moved', { conflicts: [{ path: 'docs/moved', inTrash: false }] }))
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    await openSettings(mounted.wrapper)
    await pathInput(mounted.wrapper).setValue('docs/moved')
    await saveButton(mounted.wrapper).trigger('click')
    await settle()

    expect(mounted.wrapper.text()).toContain('A page already uses /docs/moved')
    expect(api.updatePage).not.toHaveBeenCalled()
    expect(api.movePage).not.toHaveBeenCalled()
  })

  test('puts a new page into a space that its author can edit', async () => {
    const spaces = [spaceView('docs'), spaceView('team', { name: 'Team', access: 'members', role: 'editor' })]
    const mounted = await mountEdit('/_new', { role: 'viewer', spaces })
    wrappers.push(mounted.wrapper)

    const select = mounted.wrapper.get<HTMLSelectElement>('#new-page-space')
    expect(select.findAll('option').map((option) => option.text())).toEqual(['Team'])
    expect(select.element.value).toBe('team')
    expect(mounted.wrapper.text()).toContain('/team/new-page')
  })

  test('prevents accidental tab close when the page has unsaved changes', async () => {
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)

    await openSettings(mounted.wrapper)
    await mounted.wrapper.find('input[aria-label="Page title"]').setValue('Dirty source')
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  test('separates page settings from writing and keeps templates collapsed by default', async () => {
    const mounted = await mountEdit('/_new')
    wrappers.push(mounted.wrapper)

    const templateSummary = mounted.wrapper.findAll('summary').find((item) => item.text().startsWith('Template:'))
    expect(templateSummary).toBeTruthy()
    expect((templateSummary!.element.parentElement as HTMLDetailsElement).open).toBe(false)
    expect(mounted.wrapper.find('textarea[aria-label="Editor content"]').exists()).toBe(false)

    await mounted.wrapper.find('input[aria-label="Page title"]').setValue('Focused page')
    const start = mounted.wrapper.findAll('button').find((item) => item.text() === 'Start writing')
    expect(start).toBeTruthy()
    await start!.trigger('click')
    await settle()

    expect(mounted.wrapper.find('h1').text()).toBe('Focused page')
    expect(mounted.wrapper.find('textarea[aria-label="Editor content"]').exists()).toBe(true)
    expect(mounted.wrapper.find('input[aria-label="Page title"]').exists()).toBe(false)
  })

  test('opens a page with the text first, and moves the focus along with the view', async () => {
    const mounted = await mountEdit()
    wrappers.push(mounted.wrapper)
    document.body.append(mounted.wrapper.element)
    const button = (name: string) => mounted.wrapper.findAll('button').find((item) => item.text() === name)!

    const editor = mounted.wrapper.find('textarea[aria-label="Editor content"]').element
    const attachments = mounted.wrapper.findAll('h2').find((item) => item.text() === 'Attachments')!.element
    expect(editor.compareDocumentPosition(attachments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await button('Page settings').trigger('click')
    await settle()
    expect(mounted.router.currentRoute.value.query.view).toBe('settings')
    expect(document.activeElement?.textContent).toBe('Page settings')

    await button('Back to editor').trigger('click')
    await settle()
    expect(mounted.router.currentRoute.value.query.view).toBeUndefined()
    expect(document.activeElement?.tagName).toBe('H1')
  })

  test('shows one rendered preview for the selected built-in or custom template', async () => {
    const customTemplate: PageTemplate = {
      id: 'custom-1',
      name: 'Release notes',
      description: 'A compact custom release template.',
      icon: 'Ship',
      content: '# Release notes\n\n## Changes\n',
      metadata: { title: 'Release notes', path: 'releases/new' },
      createdBy: 'editor-1',
      createdAt: 1,
      updatedAt: 1,
    }
    api.templates.mockResolvedValue([customTemplate])
    const mounted = await mountEdit('/_new')
    wrappers.push(mounted.wrapper)

    const details = mounted.wrapper.findAll('details').find((item) => item.text().includes('Template:'))
    expect(details).toBeTruthy()
    const detailsElement = details!.element as HTMLDetailsElement
    detailsElement.open = true
    await settle()

    const preview = mounted.wrapper.get('[data-testid="selected-template-preview"]')
    expect(preview.text()).toContain('Blank')
    expect(preview.find('.mock-rendered-markdown').text()).toContain('# New page')
    expect(mounted.wrapper.findAll('[data-testid="selected-template-preview"]')).toHaveLength(1)

    const customButton = mounted.wrapper.findAll('button').find((item) => item.text().includes('Release notes'))
    expect(customButton).toBeTruthy()
    await customButton!.trigger('click')
    await settle()

    expect(preview.text()).toContain('Release notes')
    expect(preview.text()).toContain('A compact custom release template.')
    expect(preview.find('.mock-rendered-markdown').text()).toContain('## Changes')
    expect(mounted.wrapper.findAll('[data-testid="selected-template-preview"]')).toHaveLength(1)
  })

  test('does not expose editable settings until asynchronous initialization finishes', async () => {
    let resolvePages: ((pages: Page[]) => void) | undefined
    api.listPages.mockReturnValue(new Promise<Page[]>((resolve) => {
      resolvePages = resolve
    }))

    const mounted = await mountEdit('/_new')
    wrappers.push(mounted.wrapper)

    expect(mounted.wrapper.find('input[aria-label="Page title"]').exists()).toBe(false)
    expect(mounted.wrapper.text()).toContain('Loading editor')

    resolvePages?.([page()])
    await settle()

    expect(mounted.wrapper.find('input[aria-label="Page title"]').exists()).toBe(true)
  })
})
