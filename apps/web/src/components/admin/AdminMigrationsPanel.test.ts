import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiClientError, type MigrationAdapterView, type MigrationChecks, type MigrationImportedView, type MigrationItemView, type MigrationJobDetails } from '@/lib/api'
import { useDialogs } from '@/composables/useDialogs'
import AdminMigrationsPanel from './AdminMigrationsPanel.vue'

const api = vi.hoisted(() => ({
  adminMigrationSources: vi.fn(), adminMigrations: vi.fn(), adminMigration: vi.fn(), adminCreateMigration: vi.fn(), adminUploadMigrationPart: vi.fn(),
  adminMigrationStep: vi.fn(), adminApplyMigration: vi.fn(), adminDeleteMigration: vi.fn(), adminMigrationItems: vi.fn(),
  adminDecideMigrationItem: vi.fn(), adminMigrationLog: vi.fn(), adminMigrationReport: vi.fn(), listPages: vi.fn(),
  adminMigrationIdentities: vi.fn(), adminMapMigrationIdentity: vi.fn(), adminUsers: vi.fn(), spaces: vi.fn(),
  adminMigrationGroups: vi.fn(), adminMapMigrationGroup: vi.fn(), adminGroups: vi.fn(), adminMigrationChecks: vi.fn(),
  adminMigrationRollBackForecast: vi.fn(), adminPublishMigration: vi.fn(), adminCompareMigrationItem: vi.fn(),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, Api: { ...actual.Api, ...api } }
})

const markdown: MigrationAdapterView = {
  id: 'markdown-zip', version: 1, input: 'archive', fields: [], capabilities: [{ feature: 'text', support: 'full' }, { feature: 'comments', support: 'none' }],
}
const remote: MigrationAdapterView = {
  id: 'remote', version: 1, input: 'connection', capabilities: [{ feature: 'gadgets', support: 'partial' }],
  fields: [{ name: 'address', kind: 'url', required: true }, { name: 'drafts', kind: 'flag' }, { name: 'token', kind: 'secret', required: true }],
}
const notion: MigrationAdapterView = {
  id: 'notion-export', version: 1, input: 'archive', fields: [{ name: 'allPagesOpen', kind: 'flag' }], capabilities: [{ feature: 'text', support: 'full' }],
}
const handbook: MigrationImportedView = { id: 's1', adapter: 'markdown-zip', name: 'Handbook', pathPrefix: 'team/handbook', pages: 12, assets: 3, importedAt: 1 }
const totals = { total: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, leftOut: 0, failed: 0, open: 0, withdrawn: 0, kept: 0, lossy: 0, bytes: 0 }
const summary = { pages: { ...totals, total: 3, created: 2, conflicts: 1, lossy: 1 }, assets: totals, bases: totals, unsupported: 1 }

const job = (more: Partial<MigrationJobDetails> = {}): MigrationJobDetails => ({
  id: 'j1', adapter: 'markdown-zip', adapterVersion: 1, name: 'Old notes', phase: 'source', status: 'waiting', outcome: null, actions: ['upload', 'delete'],
  reason: null, message: null, cancelling: false, retryAt: null, createdAt: 1, updatedAt: 1, finishedAt: null, cleanedAt: null,
  target: { pathPrefix: '', conflicts: 'keep', defaultStatus: 'draft' }, options: {}, continues: null, sourceSize: 0, sourceHash: null, partSize: 4, inventory: null,
  importedId: null, summary: null, remaining: 0, retryable: 0, sameAs: [], newer: null, ...more,
})
const planned = (more: Partial<MigrationJobDetails> = {}): MigrationJobDetails =>
  job({ phase: 'stage', actions: ['prepare', 'apply', 'delete'], summary, ...more })
const item = (id: string, more: Partial<MigrationItemView> = {}): MigrationItemView => ({
  id, kind: 'page', externalId: id, title: id, url: null, path: `notes/${id}`, size: 1, included: true, action: 'create', state: 'staged', result: 'created',
  fidelity: 'exact', reason: null, message: null, retryable: false, issues: [], ...more,
})

const checked = (more: Partial<MigrationChecks> = {}): MigrationChecks => ({
  generatedAt: 1, stage: 'plan', verdict: 'clear', types: [], spaces: 0, delta: {} as MigrationChecks['delta'], publishable: 0, changedDrafts: { count: 0, pages: [] }, expectations: [], findings: [], changedRows: {}, changedRowPages: {}, ...more,
})
const finding = (code: string, more: Partial<MigrationChecks['findings'][number]> = {}): MigrationChecks['findings'][number] =>
  ({ code, severity: 'warning', message: 'x', count: 1, examples: [], ...more })

let wrapper: VueWrapper | undefined
const mountPanel = async (): Promise<VueWrapper> => {
  wrapper = mount(AdminMigrationsPanel, {
    attachTo: document.body,
    global: { plugins: [createPinia()], stubs: { teleport: true, RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
  })
  await flushPromises()
  return wrapper
}
const press = async (panel: VueWrapper, name: string): Promise<void> => {
  const button = panel.findAll('button').filter((candidate) => (candidate.attributes('aria-label') ?? candidate.text()) === name).at(-1)
  if (!button) throw new Error(`No button "${name}" among: ${panel.findAll('button').map((candidate) => candidate.text()).join(', ')}`)
  await button.trigger('click')
  await flushPromises()
}
const chooseFile = async (panel: VueWrapper, name = 'notes.zip'): Promise<void> => {
  const input = panel.get('form input[type="file"]')
  Object.defineProperty(input.element, 'files', { value: [new File(['abcd'], name)], configurable: true })
  await input.trigger('change')
}
const submit = async (panel: VueWrapper): Promise<void> => {
  await panel.get('form').trigger('submit')
  await flushPromises()
}
const openJob = async (details: MigrationJobDetails, items: MigrationItemView[] = []): Promise<VueWrapper> => {
  api.adminMigrations.mockResolvedValue({ total: 1, jobs: [details] })
  api.adminMigration.mockResolvedValue(details)
  api.adminMigrationItems.mockResolvedValue(items)
  const panel = await mountPanel()
  await press(panel, details.name)
  return panel
}

describe('AdminMigrationsPanel', () => {
  beforeEach(() => {
    for (const mock of Object.values(api)) mock.mockReset()
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown, remote], imported: [], guestsRead: false })
    api.adminMigrations.mockResolvedValue({ total: 0, jobs: [] })
    api.adminMigrationItems.mockResolvedValue([])
    api.adminMigrationLog.mockResolvedValue([])
    api.listPages.mockResolvedValue([])
    api.adminMigrationIdentities.mockResolvedValue({ total: 0, identities: [] })
    api.adminUsers.mockResolvedValue([])
    api.spaces.mockResolvedValue([])
    api.adminMigrationGroups.mockResolvedValue({ total: 0, groups: [] })
    api.adminGroups.mockResolvedValue([])
    api.adminMigrationChecks.mockResolvedValue(checked())
    api.adminCompareMigrationItem.mockResolvedValue({ wiki: { path: 'notes/a', title: 'a', content: 'Kept\nOld line\n' }, source: { title: 'a', content: 'Kept\nNew line\n' }, cells: [] })
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.useRealTimers()
  })

  test('builds the form from what the source asks for, and keeps credentials apart', async () => {
    const panel = await mountPanel()
    expect(panel.text()).toContain('There are no import jobs yet.')
    await press(panel, 'New import job')
    // No source is assumed.
    expect(panel.text()).not.toContain('Text and formatting')
    await panel.get('#migration-source').setValue('markdown-zip')
    expect(panel.text()).toContain('YesText and formatting')
    expect(panel.text()).toContain('NoComments')
    expect(panel.find('#migration-continues').exists()).toBe(false)
    await panel.get('#migration-source').setValue('remote')
    expect(panel.text()).toContain('In partgadgets')
    expect(panel.get('#migration-field-token').attributes('type')).toBe('password')
    await panel.get('#migration-field-address').setValue('https://example.com')
    await panel.get('#migration-field-token').setValue('secret-token')
    await panel.get('#migration-folder').setValue('notes')

    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('Must be longer', 'validation', 400, undefined, 'token'))
    await submit(panel)
    expect(panel.text()).toContain('Must be longer')
    expect(api.adminCreateMigration).toHaveBeenCalledWith({
      adapter: 'remote', name: 'remote', target: { pathPrefix: 'notes', conflicts: 'keep', defaultStatus: 'draft' },
      options: { address: 'https://example.com', drafts: false }, secrets: { token: 'secret-token' },
    })

    api.adminCreateMigration.mockResolvedValueOnce(job())
    api.adminMigration.mockResolvedValue(job())
    await submit(panel)
    expect(panel.get('h2').text()).toBe('Old notes')
    expect(panel.get('[role="status"]').text()).toBe('Waiting for the file')
    expect(document.activeElement).toBe(panel.get('h2').element)
  })

  test('asks which earlier import an archive is a newer version of', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown, remote], imported: [handbook, { ...handbook, id: 's2', name: null, pages: 1 }] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('markdown-zip')
    const choices = panel.get('#migration-continues').findAll('option').map((option) => option.text())
    expect(choices).toEqual(['No earlier import', expect.stringMatching(/^Handbook, .+, 12 pages$/), expect.stringMatching(/^Earlier import, .+, 1 page$/)])
    await panel.get('#migration-source').setValue('remote')
    expect(panel.find('#migration-continues').exists()).toBe(false)
    await panel.get('#migration-source').setValue('markdown-zip')
    // Without the archive there is nothing to import.
    await submit(panel)
    expect(panel.text()).toContain('Choose the ZIP archive.')
    expect(api.adminCreateMigration).not.toHaveBeenCalled()

    const create = async (): Promise<unknown> => {
      api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It is gone', 'validation', 400, undefined, 'continues'))
      await submit(panel)
      return api.adminCreateMigration.mock.lastCall?.[0]
    }
    await chooseFile(panel, 'Team notes.zip')
    expect(await create()).not.toHaveProperty('continues')
    // A job without a name of its own is called after its file.
    expect(api.adminCreateMigration.mock.lastCall?.[0]).toMatchObject({ name: 'Team notes' })
    await panel.get('#migration-continues').setValue('s1')
    expect(await create()).toMatchObject({ continues: 's1', target: { pathPrefix: 'team/handbook' } })
    // What else the earlier job was told is filled in too.
    api.adminMigrationSources.mockResolvedValue({
      sources: [markdown], imported: [{ ...handbook, settings: { conflicts: 'review', defaultStatus: 'verified' } }],
    })
    const again = await mountPanel()
    await press(again, 'New import job')
    await again.get('#migration-source').setValue('markdown-zip')
    await chooseFile(again)
    await again.get('#migration-continues').setValue('s1')
    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It is gone', 'validation', 400, undefined, 'continues'))
    await submit(again)
    expect(api.adminCreateMigration.mock.lastCall?.[0]).toMatchObject({ target: { conflicts: 'review', defaultStatus: 'verified' } })
    expect(panel.text()).toContain('It is gone')
    expect(panel.find('[role="alert"]').exists()).toBe(false)
  })

  test('takes no earlier import for somebody where there are several', async () => {
    const earlier = { ...handbook, id: 'n1', adapter: 'notion-export', allPagesOpen: true }
    api.adminMigrationSources.mockResolvedValue({ sources: [notion], imported: [{ ...earlier, id: 'gone', name: null }, earlier] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('notion-export')
    const chosen = () => (panel.get('#migration-continues').element as HTMLSelectElement).value
    expect(chosen()).toBe('?')
    expect(panel.get('#migration-continues').text()).toContain('Choose an earlier import')
    await chooseFile(panel, 'export.zip')
    await panel.get('input[value="open"]').setValue()
    await submit(panel)
    expect(panel.text()).toContain('Choose which earlier import this is a newer version of, or that it is none.')
    expect(api.adminCreateMigration).not.toHaveBeenCalled()
    await panel.get('#migration-continues').setValue('')
    expect(chosen()).toBe('')
  })

  test('takes the one earlier import of a Notion export, asks who may read, and sends the file by itself', async () => {
    const earlier = { ...handbook, id: 'n1', adapter: 'notion-export', allPagesOpen: true }
    api.adminMigrationSources.mockResolvedValue({ sources: [notion], imported: [earlier] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('notion-export')
    expect((panel.get('#migration-continues').element as HTMLSelectElement).value).toBe('n1')
    // What the earlier job was told about readers is told again.
    expect((panel.get('input[value="open"]').element as HTMLInputElement).checked).toBe(true)
    await panel.get('#migration-continues').setValue('')
    expect(panel.find('input[type="checkbox"]').exists()).toBe(false)

    await chooseFile(panel, 'export.zip')
    const sent = job({ adapter: 'notion-export', name: 'export' })
    api.adminCreateMigration.mockResolvedValue(sent)
    api.adminMigration.mockResolvedValue(sent)
    api.adminUploadMigrationPart.mockResolvedValue(job({ adapter: 'notion-export', sourceSize: 4 }))
    api.adminMigrationStep.mockResolvedValue(job({ adapter: 'notion-export', phase: 'preflight', status: 'active', actions: ['cancel'] }))
    await submit(panel)
    expect(api.adminCreateMigration).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'export', options: { allPagesOpen: true } }))
    await vi.waitFor(() => expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'check'))
    expect(api.adminUploadMigrationPart).toHaveBeenCalledWith('j1', 0, expect.any(Blob), expect.anything())
  })

  test('does not assume who may read what a source does not tell', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [notion], imported: [] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('notion-export')
    await chooseFile(panel)
    await submit(panel)
    expect(panel.text()).toContain('Choose who may read the imported pages.')
    expect(api.adminCreateMigration).not.toHaveBeenCalled()
    // With no space for administrators only, that way is closed, and the screen says where to make one.
    expect(panel.get('input[value="space"]').attributes('disabled')).toBeDefined()
    expect(panel.get('a[href="/_spaces"]').text()).toBe('Spaces')
  })

  test('offers the spaces that could hold restricted content, for sources that have restrictions', async () => {
    api.adminMigrationSources.mockResolvedValue({
      sources: [markdown, { ...markdown, id: 'confluence-xml', fields: [{ name: 'history', kind: 'flag' }] }], imported: [],
    })
    const space = { key: 'vault', name: 'Vault', type: 'team', access: 'members', state: 'active' }
    api.spaces.mockResolvedValue([space, { ...space, key: 'open', access: 'site' }, { ...space, key: 'old', state: 'archived' }])
    const panel = await mountPanel()
    await press(panel, 'New import job')
    expect(panel.find('#migration-restricted-space').exists()).toBe(false)
    await panel.get('#migration-source').setValue('confluence-xml')
    expect(panel.text()).toContain('Also import earlier versions of pages')
    const select = panel.get('#migration-restricted-space')
    expect(select.findAll('option').map((option) => option.text())).toEqual(['None: hold it back', 'Vault (vault)'])
    await select.setValue('vault')
    await chooseFile(panel)
    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It has members', 'validation', 400, undefined, 'restrictedSpace'))
    await submit(panel)
    expect(api.adminCreateMigration.mock.lastCall?.[0]).toMatchObject({ target: { restrictedSpace: 'vault' } })
    expect(panel.text()).toContain('It has members')
    expect(panel.find('[role="alert"]').exists()).toBe(false)
  })

  test('carries restrictions over only when somebody asks, and only from sources that name whom they let in', async () => {
    api.adminMigrationSources.mockResolvedValue({
      sources: [markdown, { ...markdown, id: 'confluence-html' }, { ...markdown, id: 'confluence-xml' }], imported: [],
    })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    const box = () => panel.find('input[aria-describedby="migration-map-restrictions-hint"]')
    for (const [adapter, offered] of [['markdown-zip', false], ['confluence-html', false], ['confluence-xml', true]] as const) {
      await panel.get('#migration-source').setValue(adapter)
      expect(box().exists()).toBe(offered)
    }
    await chooseFile(panel)
    const create = async (): Promise<unknown> => {
      api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('No', 'validation', 400))
      await submit(panel)
      return api.adminCreateMigration.mock.lastCall?.[0]
    }
    expect(await create()).not.toHaveProperty('target.mapRestrictions')
    await box().setValue(true)
    expect(await create()).toMatchObject({ target: { mapRestrictions: true } })
  })

  test('carries space members over unless somebody unticks it, and not into a folder', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown, { ...markdown, id: 'confluence-xml' }], imported: [] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('confluence-xml')
    const box = () => panel.get('input[aria-describedby="migration-map-spaces-hint"]')
    const state = () => box().element as HTMLInputElement
    expect(state().checked).toBe(true)
    await chooseFile(panel)
    const create = async (): Promise<unknown> => {
      api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('No', 'validation', 400))
      await submit(panel)
      return api.adminCreateMigration.mock.lastCall?.[0]
    }
    expect(await create()).toMatchObject({ target: { mapSpacePermissions: true } })
    await panel.get('#migration-folder').setValue('old')
    expect([state().checked, state().disabled]).toEqual([false, true])
    expect(panel.text()).toContain('Not possible with a folder chosen.')
    expect(await create()).not.toHaveProperty('target.mapSpacePermissions')
    await panel.get('#migration-folder').setValue('')
    expect(state().checked).toBe(true)
    await box().setValue(false)
    expect(await create()).not.toHaveProperty('target.mapSpacePermissions')
  })

  const opened = (more: Partial<NonNullable<MigrationChecks['spaceAccess']>[number]>) => ({
    key: 'hr', name: 'People', pages: 1, held: 0, readers: 'members' as const, members: [], missing: [], extra: [],
    restricted: 0, shownElsewhere: 0, exists: false, isHeld: false, isToWrite: false, isForAllLeftOut: false, remarks: [], ...more,
  })

  test('shows who will open each space, side by side, and who will not', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      spaceAccess: [
        opened({
          pages: 3, restricted: 1, shownElsewhere: 4, exists: true,
          members: [{ type: 'group', name: 'Staff', role: 'viewer' }, { type: 'everyone', name: null, role: 'viewer' }],
          missing: [{ name: 'Aiko', isConnected: true, role: 'editor' }, { name: 'night-shift', isConnected: false }],
          isForAllLeftOut: true,
          extra: [{ type: 'user', name: 'Ken' }],
        }),
        opened({ key: 'old', name: 'Old' }),
        opened({ key: 'ops', name: 'ops', pages: 0, held: 4, readers: 'none' }),
      ],
    }))
    const panel = await openJob(job({ phase: 'apply', status: 'done', outcome: 'partial', actions: ['roll-back', 'delete'], summary }))
    const table = panel.findAll('table').find((found) => found.text().includes('Who can open each space'))!
    const [people, old, ops] = table.findAll('tbody tr').map((row) => row.text())
    expect(people).toContain('People hr')
    expect(people).toContain('Staff (Viewer), Everyone (Viewer)')
    expect(people).toContain('Members who match nobody of the source that is connected: Ken.')
    expect(people).toContain('Not members, although the source let them in: everybody who was signed in there, Aiko (Can edit), night-shift (not connected)')
    expect(people).toContain('Add them to the space, or import a newer version.')
    expect(people).toContain('Pages of other spaces that show content of this one: 4.')
    expect(people).toContain('1 restricted')
    expect(old).toContain('Only administrators of this wiki.')
    expect(ops).toContain('Nothing of it is imported.')
    expect(ops).toContain('4 held back')
    expect(ops).toContain('Import a newer version to bring it in.')
  })

  test('applies a change of members alone, after saying who opens it until then', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      spaceAccess: [opened({
        exists: true, isToWrite: true,
        members: [{ type: 'group', name: 'HR', role: 'editor' }], current: [{ type: 'group', name: 'All staff', role: 'editor' }],
      })],
    }))
    // No page changes.
    const unchanged = { ...summary, pages: { ...totals, total: 3, unchanged: 3 }, unsupported: 0 }
    const panel = await openJob(planned({ adapter: 'confluence-xml', summary: unchanged }))
    await press(panel, 'Import into the wiki')
    expect(panel.text()).toContain('After importing: HR (Can edit)')
    expect(panel.text()).toContain('Now: All staff (Can edit)')
    expect(api.adminMigrationChecks).toHaveBeenCalledTimes(2)
  })

  test('names before writing every space, those first that somebody has to look at', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      spaceAccess: [
        opened({ key: 'fine', name: 'Fine', members: [{ type: 'group', name: 'Staff', role: 'viewer' }] }),
        opened({ key: 'ops', name: 'Held', pages: 0, held: 4, readers: 'none', isHeld: true }),
      ],
    }))
    const panel = await openJob(planned({ adapter: 'confluence-xml' }))
    await press(panel, 'Import into the wiki')
    const dialog = panel.get('[role="dialog"]').text()
    expect(dialog).toContain('Nothing of it is imported.')
    expect(dialog.indexOf('Held')).toBeLessThan(dialog.indexOf('Fine'))
  })

  test('looks again at who reads what after somebody is connected among the checks', async () => {
    const group = {
      id: 'g1', site: 'https://old.example.com', externalId: 'staff-id', name: 'staff', groupKey: null, groupName: null,
      mappedAt: null, createdAt: 1,
    }
    api.adminMigrationGroups.mockResolvedValue({ total: 1, groups: [group] })
    api.adminGroups.mockResolvedValue([{ key: 'staff', name: 'staff' }])
    api.adminMigrationChecks.mockResolvedValue(checked({ findings: [finding('groups-unconnected', { severity: 'info' })] }))
    const panel = await openJob(planned({
      adapter: 'confluence-xml', target: { pathPrefix: '', conflicts: 'keep', defaultStatus: 'draft', mapSpacePermissions: true },
    }))
    const connecting = panel.get('ul[aria-label="People and groups to connect"] details')
    ;(connecting.element as HTMLDetailsElement).open = true
    await connecting.trigger('toggle')
    await flushPromises()
    const before = api.adminMigrationChecks.mock.calls.length
    await connecting.get('select[aria-label="Group here for staff"]').setValue('staff')
    api.adminMapMigrationGroup.mockResolvedValueOnce({ id: 'g1', groupKey: 'staff' })
    await connecting.get('button[aria-label="Connect staff"]').trigger('submit')
    await flushPromises()
    expect(api.adminMigrationChecks.mock.calls.length).toBe(before + 1)
    // The counts above are from before, and the screen says so.
    expect(panel.text()).toContain('The connections have changed.')
  })

  test('connects a group of an import only when somebody says so', async () => {
    const group = {
      id: 'g1', site: 'https://old.example.com', externalId: 'staff-id', name: 'staff', groupKey: null, groupName: null,
      mappedAt: null, createdAt: 1,
    }
    api.adminMigrationGroups.mockResolvedValue({ total: 1, groups: [group] })
    // A group here of the same name is not taken for it.
    api.adminGroups.mockResolvedValue([{ key: 'guests', name: 'Guests' }, { key: 'staff', name: 'staff' }])
    const panel = await mountPanel()
    const select = panel.get('select[aria-label="Group here for staff"]')
    expect(select.findAll('option').map((option) => option.text())).toEqual(['Not connected', 'staff (staff)'])
    expect((select.element as HTMLSelectElement).value).toBe('')
    const connect = () => panel.get('button[aria-label="Connect staff"]')
    expect(connect().attributes('disabled')).toBeDefined()

    await select.setValue('staff')
    // Choosing alone changes nothing: keys that move through a list choose as well.
    expect(api.adminMapMigrationGroup).not.toHaveBeenCalled()
    api.adminMapMigrationGroup.mockRejectedValueOnce(new ApiClientError('Unknown group', 'validation', 400))
    await connect().trigger('submit')
    await flushPromises()
    expect(panel.get('[role="alert"]').text()).toContain('Unknown group')

    api.adminMapMigrationGroup.mockResolvedValueOnce({ id: 'g1', groupKey: 'staff' })
    api.adminMigrationGroups.mockResolvedValue({ total: 1, groups: [{ ...group, groupKey: 'staff', groupName: 'staff' }] })
    await connect().trigger('submit')
    await flushPromises()
    expect(api.adminMapMigrationGroup).toHaveBeenLastCalledWith('g1', 'staff')
    expect(panel.text()).toContain('Connected to staff')
    await select.setValue('')
    expect(panel.find('button[aria-label="Disconnect staff"]').exists()).toBe(true)
  })

  test('connects a person of an import to an account only when somebody chooses it', async () => {
    const person = {
      id: 'p1', site: 'https://old.example.com', externalId: 'u-1', name: 'Ren', deactivated: true, userId: null, userName: null,
      contributions: 4, mappedAt: null, createdAt: 1,
    }
    api.adminMigrationIdentities.mockResolvedValue({ total: 1, identities: [person] })
    api.adminUsers.mockResolvedValue([{ id: 'a1', name: 'Ren Here', email: 'ren@example.com' }])
    const panel = await mountPanel()
    expect(panel.text()).toContain('Ren')
    expect(panel.text()).toContain('Deactivated in the source')
    const select = panel.get('select[aria-label="Account here for Ren"]')
    expect((select.element as HTMLSelectElement).value).toBe('')
    expect(api.adminMapMigrationIdentity).not.toHaveBeenCalled()

    const connect = () => panel.get('button[aria-label="Connect Ren"]')
    expect(connect().attributes('disabled')).toBeDefined()

    await select.setValue('a1')
    // Choosing alone changes nothing: keys that move through a list choose as well.
    expect(api.adminMapMigrationIdentity).not.toHaveBeenCalled()
    api.adminMapMigrationIdentity.mockRejectedValueOnce(new ApiClientError('Unknown account', 'validation', 400))
    await connect().trigger('submit')
    await flushPromises()
    expect(panel.get('[role="alert"]').text()).toContain('Unknown account')
    // What is chosen is not what is connected.
    expect(panel.text()).not.toContain('Connected to')

    api.adminMapMigrationIdentity.mockResolvedValueOnce({ id: 'p1', userId: 'a1' })
    api.adminMigrationIdentities.mockResolvedValue({ total: 1, identities: [{ ...person, userId: 'a1', userName: 'Ren Here' }] })
    await connect().trigger('submit')
    await flushPromises()
    expect(api.adminMapMigrationIdentity).toHaveBeenLastCalledWith('p1', 'a1')
    expect(panel.text()).toContain('Connected to Ren Here')
    await select.setValue('')
    expect(panel.find('button[aria-label="Disconnect Ren"]').exists()).toBe(true)
  })

  test('uploads a file in parts, goes on where it stopped, and has it checked', async () => {
    const panel = await openJob(job({ sourceSize: 4 }))
    expect(panel.text()).toContain('4 B have arrived. Choose the same file to continue.')
    const choose = async (text: string) => {
      const input = panel.get('input[type="file"]')
      Object.defineProperty(input.element, 'files', { value: [new File([text], 'a.zip')], configurable: true })
      await input.trigger('change')
      await panel.get('form').trigger('submit')
      await flushPromises()
    }
    await choose('abc')
    expect(panel.get('[role="alert"]').text()).toContain('This is not the file whose upload was started.')
    // With a file at hand the button goes on by itself, so nothing else asks to choose one.
    expect(panel.text()).not.toContain('Choose the same file to continue.')
    expect(api.adminUploadMigrationPart).not.toHaveBeenCalled()

    const parts: string[] = []
    api.adminUploadMigrationPart.mockImplementation(async (_id: string, offset: number, part: Blob) => {
      parts.push(`${offset}:${await part.text()}`)
      return job({ sourceSize: offset + part.size })
    })
    api.adminMigrationStep.mockResolvedValue(job({ phase: 'preflight', status: 'active', actions: ['cancel'] }))
    await choose('abcdefghij')
    await vi.waitFor(() => expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'check'))
    expect(parts).toEqual(['4:efgh', '8:ij'])
    await flushPromises()
    expect(panel.get('[role="status"]').text()).toBe('Checking the source')
  })

  test('shows a page that is not written yet as it will be read, not as its source', async () => {
    api.adminCompareMigrationItem.mockResolvedValue({
      wiki: null, cells: [], source: { title: 'a', content: '## Rooms\n\n**Quiet** room\n\n![The floor](/assets/not-yet.png)\n\n[plan](https://example.com/plan)\n' },
    })
    const panel = await openJob(planned(), [item('a')])
    await press(panel, 'Text of a')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.get('h2 + div h2').text()).toContain('Rooms')
    expect(dialog.get('strong').text()).toBe('Quiet')
    expect(dialog.text()).not.toContain('**')
    // The picture is not there yet, and the link would leave the import.
    await dialog.get('img').trigger('error')
    expect(dialog.text()).toContain('Picture: The floor')
    const opened = vi.spyOn(window, 'open').mockReturnValue(null)
    await dialog.get('a[href="https://example.com/plan"]').trigger('click')
    expect(opened).toHaveBeenCalledWith('https://example.com/plan', '_blank', 'noopener,noreferrer')
    opened.mockRestore()
  })

  test('adds what is chosen again to the Word and PDF files, and takes one out', async () => {
    const documents: MigrationAdapterView = { id: 'documents', version: 1, input: 'archive', fields: [], capabilities: [] }
    api.adminMigrationSources.mockResolvedValue({ sources: [documents], imported: [] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('documents')
    const drop = async (...files: File[]): Promise<void> => {
      await panel.get('form .border-dashed').trigger('drop', { dataTransfer: { files, types: ['Files'] } })
    }
    const plan = new File(['%PDF-plan'], 'plan.pdf', { lastModified: 1 })
    await drop(plan)
    await drop(plan, new File(['PK office'], 'office.docx', { lastModified: 1 }))
    expect(panel.text()).toContain('2 files, 18 B')
    await press(panel, 'Take out plan.pdf')
    expect(panel.text()).toContain('1 file, 9 B')
    expect(panel.get('ul[aria-label="Chosen files"]').text()).toContain('office.docx')
    expect(panel.text()).not.toContain('plan.pdf')

    // Let go beside the field, they are taken all the same, in the order of their numbers, and an old one is marked.
    const beside = [new File(['x'], 'minutes 10.docx'), new File(['x'], 'minutes 2.doc')]
    await panel.get('form h3').trigger('drop', { dataTransfer: { files: beside, types: ['Files'] } })
    expect(panel.findAll('ul[aria-label="Chosen files"] li').map((row) => row.text())).toEqual([
      expect.stringContaining('minutes 2.doc'), expect.stringContaining('minutes 10.docx'), expect.stringContaining('office.docx'),
    ])
    expect(panel.get('ul[aria-label="Chosen files"] li').text()).toContain('Cannot be read. Save it as .docx.')
    await press(panel, 'Take out all')
    expect(panel.find('ul[aria-label="Chosen files"]').exists()).toBe(false)
  })

  test('says of a reading that somebody stopped that it was stopped, not that the file cannot be used', async () => {
    const documents: MigrationAdapterView = { id: 'documents', version: 1, input: 'archive', fields: [], capabilities: [] }
    api.adminMigrationSources.mockResolvedValue({ sources: [documents], imported: [] })
    const panel = await openJob(job({ adapter: 'documents', phase: 'preflight', status: 'cancelled', actions: ['resume', 'delete'] }))
    expect(panel.text()).not.toContain('Create again with another file or source')
    expect(panel.text()).not.toContain('This file cannot be imported')
    expect(panel.findAll('button.btn-primary').map((button) => button.text())).toContain('Continue')
  })

  test('sends Word and PDF files as one ZIP, which is the same again when the upload goes on', async () => {
    const documents: MigrationAdapterView = { id: 'documents', version: 1, input: 'archive', fields: [], capabilities: [{ feature: 'pdf-layout', support: 'partial' }] }
    api.adminMigrationSources.mockResolvedValue({ sources: [documents], imported: [] })
    const sent: number[][] = []
    const waiting = job({ adapter: 'documents', name: 'office and 1 more', partSize: 16_384 })
    api.adminCreateMigration.mockResolvedValue(waiting)
    api.adminMigration.mockResolvedValue(waiting)
    api.adminUploadMigrationPart.mockImplementation(async (_id: string, _offset: number, part: Blob) => {
      sent.push([...new Uint8Array(await part.arrayBuffer())])
      // The connection is lost.
      throw new TypeError('lost')
    })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    await panel.get('#migration-source').setValue('documents')
    expect(panel.text()).toContain('Layout of PDF files (guessed)')
    await submit(panel)
    expect(panel.text()).toContain('Choose Word or PDF files.')

    const files = [new File(['%PDF-plan'], 'plan.pdf'), new File(['PK office'], 'office.docx')]
    // Dropped, as somebody would from a folder.
    await panel.get('form .border-dashed').trigger('drop', { dataTransfer: { files, types: ['Files'] } })
    expect(panel.text()).toContain('2 files, 18 B')
    await submit(panel)
    expect(api.adminCreateMigration).toHaveBeenCalledWith(expect.objectContaining({ adapter: 'documents', name: 'office and 1 more' }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const whole = sent.shift()!
    expect(String.fromCharCode(...whole)).toContain('office.docx')
    expect(String.fromCharCode(...whole)).toContain('%PDF-plan')

    // Later the same files are chosen again, in another order, to send the rest.
    api.adminUploadMigrationPart.mockImplementation(async (_id: string, offset: number, part: Blob) => {
      sent.push([...new Uint8Array(await part.arrayBuffer())])
      return job({ adapter: 'documents', partSize: 4, sourceSize: offset + part.size })
    })
    api.adminMigrationStep.mockResolvedValue(job({ adapter: 'documents', phase: 'preflight', status: 'active', actions: ['cancel'] }))
    const again = await openJob(job({ adapter: 'documents', name: 'Half sent', partSize: 4, sourceSize: 4 }))
    expect(again.text()).toContain('Choose the same files to continue.')
    const input = again.get('input[type="file"]')
    expect(input.attributes('multiple')).toBeDefined()
    Object.defineProperty(input.element, 'files', { value: files.toReversed(), configurable: true })
    await input.trigger('change')
    await vi.waitFor(() => expect(again.get('button[type="submit"]').attributes('disabled')).toBeUndefined())
    await again.get('form').trigger('submit')
    await vi.waitFor(() => expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'check'))
    expect(sent.flat()).toEqual(whole.slice(4))
  })

  test('reads a connected source and prepares the changes without being asked, once each', async () => {
    const connected = (more: Partial<MigrationJobDetails>) => job({ adapter: 'remote', ...more })
    api.adminMigrationStep
      .mockResolvedValueOnce(connected({ phase: 'preflight', actions: ['check', 'prepare', 'delete'] }))
      .mockResolvedValueOnce(connected({ phase: 'preflight', actions: ['check', 'prepare', 'delete'] }))
    const panel = await openJob(connected({ actions: ['check', 'delete'] }))
    await flushPromises()
    expect(api.adminMigrationStep.mock.calls).toEqual([['j1', 'check'], ['j1', 'prepare']])
    // What did not go on by itself can still be asked for.
    await press(panel, 'Preview changes')
    expect(api.adminMigrationStep).toHaveBeenLastCalledWith('j1', 'prepare')
  })

  test('shows what would come in, beside what the source has', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({ expectations: [{ of: 'pages', expected: 3, read: 3, present: 2, status: 'short' }] }))
    const panel = await openJob(planned({
      inventory: { pages: 3, assets: 0, unsupported: 1, bytes: 2048, findings: [] },
      sameAs: [{ id: 'j0', name: 'Earlier', finishedAt: 1 }],
    }), [
      item('a', { issues: [{ severity: 'lossy', code: 'broken-link', message: 'x', position: 'gone.md' }] }),
      item('b', { action: 'none', result: 'conflicts', reason: 'path-taken' }),
      item('c', { kind: 'other', action: 'none', state: 'skipped', result: 'unsupported', reason: 'whiteboard', message: 'Whiteboards have no place here.', path: null, url: 'javascript:alert(1)' }),
      item('d', { url: 'https://example.com/d' }),
    ])
    const text = panel.text()
    for (const expected of [
      'Nothing has been written yet.', 'The checks found nothing.', '1 item in the source has no place in this wiki.',
      'This source was imported before: Earlier', 'press “Import as a newer version instead”',
    ]) expect(text).toContain(expected)
    // One line for each kind of thing that the source has, and nothing that scrolls out of sight.
    expect(panel.findAll('table[aria-label="Changes to the wiki"] tbody tr th').map((head) => head.element.parentElement!.textContent))
      .toEqual(['Pages32New 2, Conflict, left alone 1, With remarks 1'])
    const rows = panel.findAll('ul[aria-label="Pages and files"] > li')
    expect(rows.map((row) => row.text())).toEqual([
      'a — Newnotes/aThe target of a link does not come with this import. (gone.md)Read the textChange',
      'b — Conflict, left alonenotes/bAnother page of this wiki has this path.Compare and decide',
      'c — Not supportedWhiteboards have no place here.', 'd — Newnotes/dRead the textOpen in the sourceChange',
    ])
    expect(rows[2]!.find('a').exists()).toBe(false)
    expect(rows[3]!.get('a').attributes('href')).toBe('https://example.com/d')

    await panel.get('select[aria-label="Show"]').setValue('issues')
    await flushPromises()
    expect(api.adminMigrationItems).toHaveBeenLastCalledWith('j1', { withIssues: true, limit: 51, offset: 0 })
  })

  test('links what has arrived to this wiki', async () => {
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary }), [
      item('a', { state: 'applied', url: 'https://www.notion.so/a' }),
    ])
    const [row] = panel.findAll('ul[aria-label="Pages and files"] > li')
    expect(row!.findAll('a').map((link) => [link.text(), link.attributes('href')])).toEqual([['a', '/notes/a'], ['Open in the source', 'https://www.notion.so/a']])
  })

  test('lists the databases of a job with what arrived in each', async () => {
    const tasks = item('b1', {
      kind: 'base', title: 'Tasks', path: 'work/tasks', state: 'applied', result: 'created',
      issues: [
        { severity: 'info', code: 'base-columns', message: '320 rows. Title: Name. Columns: Due (date).' },
        { severity: 'info', code: 'base-rows-held', message: 'The Base held 320 rows.' },
      ],
    })
    const panel = await openJob(planned({ summary: { ...summary, bases: { ...totals, total: 1, created: 1 } } }), [tasks])
    expect(api.adminMigrationItems).toHaveBeenCalledWith('j1', { kind: 'base', limit: 21, offset: 0 })
    const list = panel.get('ul[aria-label="Databases"]')
    expect(list.get('a').attributes('href')).toBe('/work/tasks')
    expect(list.get('summary').text()).toBe('Rows in the database here when this import finished: 320.')
    expect(list.findAll('li p').map((line) => line.text())).toEqual([
      'Tasks: New', 'Rows: 320. Column that becomes the title: Name. Columns: Due (Date)',
    ])
  })

  test('says which import a newer version updates', async () => {
    const text = (await openJob(planned({
      continues: { name: 'Handbook', importedAt: 1 }, sameAs: [{ id: 'j0', name: 'Earlier', finishedAt: 1 }],
      inventory: { pages: 3, assets: 0, unsupported: 0, bytes: 2048, findings: [] },
    }))).text()
    expect(text).toContain('Newer version of: Handbook, ')
    expect(text).toContain('Pages that have not changed since then stay as they are.')
  })

  test('changes where a page goes, and says why that is refused', async () => {
    const panel = await openJob(planned(), [item('a', { reason: 'restricted', included: false, action: 'none', result: 'leftOut' })])
    await press(panel, 'Change a')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.text()).toContain('Only some people can see this in the source.')
    await dialog.get('#migration-item-path').setValue('notes/taken')
    await dialog.get('input[type="checkbox"]').setValue(true)
    api.adminDecideMigrationItem.mockRejectedValueOnce(new Error('Taken already'))
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(dialog.get('[role="alert"]').text()).toBe('Taken already')
    api.adminDecideMigrationItem.mockResolvedValueOnce(item('a'))
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminDecideMigrationItem).toHaveBeenLastCalledWith('j1', 'a', { included: true, path: 'notes/taken' })
    expect(panel.find('[role="dialog"]').exists()).toBe(false)
  })

  test('checks by itself, and lists what is left to do with what can be done about it', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      stage: 'result', verdict: 'blocked', spaces: 1, publishable: 2,
      expectations: [
        { of: 'pages', expected: 5, read: 5, present: 4, status: 'short' },
        { of: 'bytes', expected: 2048, read: 2048, present: 2048, status: 'matched' },
        { of: 'restrictions', expected: null, read: null, present: null, status: 'unknown' },
        { of: 'people', expected: 2, read: null, present: 0, status: 'short' },
      ],
      findings: [
        finding('broken-link', { severity: 'blocker', count: 30, examples: ['a', 'b', 'c', 'd'].map((path) => ({ title: path, path, isInWiki: path === 'a' })) }),
        finding('drafts', { count: 3 }),
        finding('source-links-ignored', { count: 2 }),
        finding('people-unconnected', { severity: 'info' }),
      ],
    }))
    const panel = await openJob(job({ phase: 'apply', status: 'done', outcome: 'partial', actions: ['roll-back', 'delete'], summary }))
    // The files are few enough to be read back without being asked.
    expect(api.adminMigrationChecks).toHaveBeenCalledWith('j1', true)
    // Counted by item, so that the number goes down as each is put right.
    expect(panel.get('[role="status"]').text()).toContain('30 things have to be put right before a cut-over.')
    expect(panel.findAll('h3').map((heading) => heading.text()).slice(0, 2)).toEqual(['Result', 'Checks before a cut-over'])
    expect(panel.findAll('table[aria-label="Result"] tbody tr th').map((head) => head.element.parentElement!.textContent)).toEqual([
      'Pages54New 2, Conflict, left alone 1, With remarks 1', 'People connected to an account202 not connected',
    ])
    const section = panel.get('section[aria-labelledby="migration-checks-heading"]')
    expect(section.findAll('ul[aria-label="What was found"] > li > p:first-child').map((line) => line.text())).toEqual([
      'To put right: Pages with links to nothing in this wiki. Open each page after the import and put them right. (30)',
      expect.stringContaining('Warning: Pages that are drafts'), 'Warning: Symbolic links are ignored. (2)',
    ])
    // Only what is there can be opened.
    expect(section.findAll('a').map((link) => link.text())).toEqual(['a'])
    expect(section.text()).toContain('26 more are not listed here.')
    // People are connected here, and only read once somebody opens that.
    expect(api.adminMigrationIdentities).toHaveBeenCalledTimes(1)
    const people = section.get('ul[aria-label="Note"] details')
    ;(people.element as HTMLDetailsElement).open = true
    await people.trigger('toggle')
    await flushPromises()
    expect(api.adminMigrationIdentities).toHaveBeenCalledTimes(2)

    api.adminMigrationReport.mockResolvedValue(new Blob(['{"job":{},"items":[],"checks":{"findings":[]}}']))
    await press(panel, 'Report as a table (CSV)')
    // The table is made here, in the language of the screen.
    expect(api.adminMigrationReport).toHaveBeenCalledWith('j1', 'json', 'en')
  })

  test('publishes the drafts together, after a question that says who can read them then', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({ stage: 'result', verdict: 'warnings', publishable: 2, findings: [finding('drafts', { count: 3 })] }))
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary, target: { pathPrefix: '', conflicts: 'keep', defaultStatus: 'draft', restrictedSpace: 'vault' } }))
    await press(panel, 'Publish 2 draft pages')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.text()).toContain('Publishes 2 draft pages')
    expect(dialog.text()).toContain('“vault”')
    expect(dialog.text()).toContain('The other 1 stay drafts')
    expect(dialog.find('input[type="checkbox"]').exists()).toBe(false)
    await press(panel, 'Cancel')
    expect(api.adminPublishMigration).not.toHaveBeenCalled()

    api.adminPublishMigration.mockResolvedValueOnce({ published: 1, failed: 0, next: 24 }).mockResolvedValueOnce({ published: 0, failed: 1, next: null })
    const before = api.adminMigrationChecks.mock.calls.length
    await press(panel, 'Publish 2 draft pages')
    await panel.get('[role="dialog"] form').trigger('submit')
    await flushPromises()
    expect(api.adminPublishMigration.mock.calls).toEqual([['j1', -1, undefined], ['j1', 24, undefined]])
    expect(panel.get('[role="status"]').text()).toContain('Published: 1. Could not be published and stay drafts: 1.')
    expect(api.adminMigrationChecks.mock.calls.length).toBe(before + 2)
  })

  test('publishes drafts changed here only when chosen, after naming them', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      generatedAt: 99, stage: 'result', verdict: 'warnings', publishable: 1, findings: [finding('drafts', { count: 4 })],
      changedDrafts: { count: 3, pages: [{ title: 'Salaries', path: 'team/salaries' }, { title: 'Plan', path: 'team/plan' }] },
    }))
    api.adminPublishMigration.mockResolvedValue({ published: 1, failed: 0, next: null })
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary }))
    expect(panel.text()).toContain('3 of them were changed here after the import.')

    await press(panel, 'Publish 1 draft page')
    const dialog = () => panel.get('[role="dialog"]')
    expect(dialog().findAll('ul[aria-label="Drafts changed here"] a').map((link) => link.text())).toEqual(['team/salaries', 'team/plan'])
    expect(dialog().text()).toContain('1 more')
    const box = () => dialog().get('input[type="checkbox"]')
    expect((box().element as HTMLInputElement).checked).toBe(false)
    await dialog().get('form').trigger('submit')
    await flushPromises()
    expect(api.adminPublishMigration.mock.calls).toEqual([['j1', -1, undefined]])

    await press(panel, 'Publish 1 draft page')
    // Off again each time the question is asked.
    await box().setValue(true)
    expect(dialog().text()).toContain('Publishes 4 draft pages')
    await dialog().get('form').trigger('submit')
    await flushPromises()
    expect(api.adminPublishMigration.mock.calls.at(-1)).toEqual(['j1', -1, 99])
  })

  test('asks for a choice where every draft left was changed here', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      stage: 'result', verdict: 'warnings', findings: [finding('drafts', { count: 1 })],
      changedDrafts: { count: 1, pages: [{ title: 'Salaries', path: 'team/salaries' }] },
    }))
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary }))
    await press(panel, 'Publish drafts changed here')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.get('button[type="submit"]').attributes('disabled')).toBeDefined()
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminPublishMigration).not.toHaveBeenCalled()
  })

  test('does not report a publish that got nowhere as done', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({ stage: 'result', verdict: 'warnings', publishable: 2, findings: [finding('drafts', { count: 2 })] }))
    api.adminPublishMigration.mockRejectedValue(new ApiClientError('No answer', 'internal', 500))
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary }))
    await press(panel, 'Publish 2 draft pages')
    await panel.get('[role="dialog"] form').trigger('submit')
    await flushPromises()
    expect(panel.find('[role="alert"]').exists()).toBe(true)
    expect(panel.text()).not.toMatch(/Published|0 pages published/)
  })

  test('lists connecting people as work where restrictions are carried over', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({ findings: [finding('people-unconnected', { severity: 'info' })] }))
    const panel = await openJob(planned({ target: { pathPrefix: '', conflicts: 'keep', defaultStatus: 'draft', mapRestrictions: true } }))
    expect(panel.find('ul[aria-label="People and groups to connect"]').exists()).toBe(true)
    expect(panel.find('ul[aria-label="Note"]').exists()).toBe(false)
  })

  test('shows what differs before what was changed here is replaced', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({ verdict: 'warnings', findings: [
      finding('overwrites-changed', { examples: [{ title: 'a', path: 'notes/a', isInWiki: true, itemId: 'a' }] }),
    ] }))
    api.adminCompareMigrationItem.mockResolvedValue({ wiki: { path: 'notes/a', title: 'a', content: 'Kept\nOld line\n' }, source: { title: 'b', content: 'Kept\nNew line\n' }, cells: ['Due'] })
    const panel = await openJob(planned())
    await press(panel, 'Compare a')
    const dialog = panel.get('[role="dialog"]')
    expect(api.adminCompareMigrationItem).toHaveBeenCalledWith('j1', 'a')
    expect(dialog.findAll('ins').map((line) => line.text())).toEqual(['New line'])
    expect(dialog.findAll('del').map((line) => line.text())).toEqual(['Old line'])
    expect(dialog.text()).toContain('The title is “a” here and “b” in the source.')
    expect(dialog.text()).toContain('Columns changed here: Due.')
    await press(panel, 'Close')
    expect(panel.find('[role="dialog"]').exists()).toBe(false)

    // And the question before writing counts what is replaced.
    await press(panel, 'Import into the wiki')
    expect(panel.get('[role="dialog"]').text()).toContain('Items in which changes made in this wiki are replaced: 1.')
  })

  test('lets a conflict be decided either way, and says nothing when the choice is left alone', async () => {
    const panel = await openJob(planned(), [item('a', { action: 'none', result: 'conflicts', reason: 'changed-here' })])
    await press(panel, 'Compare a')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.get('legend').text()).toBe('What the page should be')
    expect(dialog.findAll('del').map((line) => line.text())).toEqual(['Old line'])
    expect(dialog.findAll('input[type="radio"]').map((radio) => (radio.element as HTMLInputElement).checked)).toEqual([false, false])
    expect(dialog.get('a[target="_blank"]').text()).toBe('Open the page as it is in this wiki now')
    api.adminDecideMigrationItem.mockResolvedValue(item('a'))
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminDecideMigrationItem).toHaveBeenLastCalledWith('j1', 'a', { included: true })

    const before = api.adminMigrationChecks.mock.calls.length
    await press(panel, 'Compare a')
    await panel.get('[role="dialog"] input[value="source"]').setValue(true)
    await panel.get('[role="dialog"] form').trigger('submit')
    await flushPromises()
    expect(api.adminDecideMigrationItem).toHaveBeenLastCalledWith('j1', 'a', { included: true, resolution: 'source' })
    // What the checks said was before the choice, so they are read again.
    expect(api.adminMigrationChecks.mock.calls.length).toBeGreaterThan(before)

    await panel.get('select[aria-label="Show"]').setValue('conflicts')
    await flushPromises()
    expect(api.adminMigrationItems).toHaveBeenLastCalledWith('j1', { conflicts: true, limit: 51, offset: 0 })
  })

  test('decides the conflicts that nobody has decided, all at once, after a question', async () => {
    const conflicting = { action: 'none', result: 'conflicts' } as const
    const panel = await openJob(planned(), [
      item('a', { ...conflicting, reason: 'changed-here' }), item('b', { ...conflicting, reason: 'kept-by-review' }),
      item('c', { ...conflicting, reason: 'path-taken' }),
    ])
    const dialogs = useDialogs()
    expect(panel.findAll('button').map((button) => button.text())).not.toContain('Keep this wiki for all conflicts')
    await press(panel, 'Take the source for all conflicts')
    expect(api.adminMigrationItems).toHaveBeenLastCalledWith('j1', { conflicts: true, limit: 200, offset: 0 })
    expect(dialogs.active.value?.message).toContain('Takes the source for this many pages: 2.')
    api.adminDecideMigrationItem.mockResolvedValue(item('a'))
    dialogs.settle(true)
    await flushPromises()
    expect(api.adminDecideMigrationItem.mock.calls).toEqual([['j1', 'a', { resolution: 'source' }], ['j1', 'c', { resolution: 'source' }]])
    expect(panel.text()).toContain('Decided the conflicts of 2 pages.')
  })

  test('does not offer to import when nothing would come, and says why', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [notion], imported: [] })
    const none = { ...summary, pages: { ...totals, total: 3, leftOut: 3 }, unsupported: 0 }
    const panel = await openJob(planned({ adapter: 'notion-export', summary: none }))
    expect(panel.get('[role="status"]').text()).toContain('As it is, nothing would be imported')
    expect(panel.findAll('button').map((button) => button.text())).not.toContain('Import into the wiki')

    await press(panel, 'Say who may read and create again')
    expect((panel.get('#migration-source').element as HTMLSelectElement).value).toBe('notion-export')
    expect((panel.get('input[value="open"]').element as HTMLInputElement).checked).toBe(false)
    expect((panel.get('#migration-name').element as HTMLInputElement).value).toBe('Old notes')
  })

  test('starts the next import from what the last one was told', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown], imported: [handbook] })
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary, importedId: 's1' }))
    await press(panel, 'Import a newer version')
    expect((panel.get('#migration-continues').element as HTMLSelectElement).value).toBe('s1')
    expect((panel.get('#migration-folder').element as HTMLInputElement).value).toBe('team/handbook')
    expect((panel.get('#migration-name').element as HTMLInputElement).value).toBe('')
  })

  test('names what a newer version follows, and forgets that the file is missing once one is chosen', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown], imported: [handbook], guestsRead: false })
    const panel = await openJob(job({ phase: 'apply', status: 'done', actions: ['roll-back', 'delete'], summary, importedId: 's1' }))
    await press(panel, 'Import a newer version')
    expect(panel.get('form h3').text()).toBe('Newer version of “Handbook”')
    await submit(panel)
    expect(panel.text()).toContain('Choose the ZIP archive.')
    await chooseFile(panel)
    expect(panel.text()).not.toContain('Choose the ZIP archive.')
  })

  test('writes only after a backup is confirmed, and follows the progress until the end', async () => {
    vi.useFakeTimers()
    const panel = await openJob(planned())
    await press(panel, 'Import into the wiki')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.text()).toContain('New pages2')
    expect(dialog.get('button[type="submit"]').attributes('disabled')).toBeDefined()
    await dialog.get('input[type="checkbox"]').setValue(true)
    const running = job({ phase: 'apply', status: 'active', actions: ['cancel'], summary, remaining: 1 })
    api.adminApplyMigration.mockResolvedValue(running)
    api.adminMigration.mockResolvedValue(running)
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminApplyMigration).toHaveBeenCalledWith('j1', true)
    expect(panel.get('[role="status"]').text()).toBe('Importing')
    expect(panel.text()).toContain('2 of 3 done')
    expect(panel.get('progress').attributes()).toMatchObject({ value: '2', max: '3', 'aria-label': 'Importing' })

    api.adminMigration.mockResolvedValue(job({ phase: 'apply', status: 'done', outcome: 'partial', actions: ['resume', 'roll-back', 'delete'], summary }))
    await vi.advanceTimersByTimeAsync(2_000)
    await flushPromises()
    expect(panel.get('[role="status"] p').text()).toBe('Imported, with some left out')
    expect(api.listPages).toHaveBeenCalledTimes(1)
    const calls = api.adminMigration.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.adminMigration.mock.calls.length).toBe(calls)
  })

  test('says why a job stopped, when it tries again, and stops only after a question', async () => {
    const panel = await openJob(job({ phase: 'stage', status: 'active', actions: ['cancel'], reason: 'source-busy', message: 'x', retryAt: 1_000 }))
    expect(panel.get('[role="status"]').text()).toContain('The source is busy or does not answer.')
    expect(panel.get('[role="status"]').text()).toContain('The next attempt starts at')
    const dialogs = useDialogs()
    await press(panel, 'Stop')
    expect(dialogs.active.value?.message).toContain('Nothing has been written to the wiki.')
    dialogs.settle(false)
    await flushPromises()
    expect(api.adminMigrationStep).not.toHaveBeenCalled()
    api.adminMigrationStep.mockResolvedValue(job({ phase: 'stage', status: 'failed', actions: ['resume', 'delete'], reason: 'new-reason', message: 'Something new.' }))
    await press(panel, 'Stop')
    dialogs.settle(true)
    await flushPromises()
    expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'cancel')
    expect(panel.get('[role="status"]').text()).toContain('Preview failedSomething new.')
    expect(panel.get('[role="status"]').text()).not.toContain('nothing to import')
  })

  test('rolls back and deletes only after a question that says what happens', async () => {
    const applied = job({ phase: 'apply', status: 'done', outcome: 'lossy', actions: ['roll-back', 'delete'], summary })
    const panel = await openJob(applied)
    const dialogs = useDialogs()
    api.adminMigrationRollBackForecast.mockRejectedValueOnce(new Error('Not now'))
    await press(panel, 'Roll back import')
    expect(dialogs.active.value).toBeNull()
    expect(panel.text()).toContain('Not now')

    api.adminMigrationRollBackForecast.mockResolvedValue({
      pages: { removed: 2, restored: 1 }, files: 4, databases: { removed: 0, kept: 1 },
      unpublished: { count: 1, examples: [{ title: 'Guide', path: 'guide' }] },
      kept: [{ reason: 'changed-here', count: 9, examples: [{ title: 'Plan', path: 'plan' }, { title: 'Rules', path: 'rules' }] }],
    })
    await press(panel, 'Roll back import')
    expect(dialogs.active.value?.message.split('\n')).toEqual([
      'Pages removed: 2.', 'Pages put back as they were before: 1.',
      'Pages that become drafts again, read only by those who can edit them: 1 (Guide).', 'Files removed: 4.', '', 'These stay as they are:',
      '• Pages edited since the import: 9 (Plan, Rules, 7 more)', '• Databases whose rows or columns changed since, here or by a later import: 1',
    ])
    dialogs.settle(false)
    await flushPromises()
    expect(api.adminMigrationStep).not.toHaveBeenCalled()
    api.adminMigrationStep.mockResolvedValue(job({ phase: 'rollback', status: 'done', outcome: 'partial', actions: ['delete'], summary }))
    await press(panel, 'Roll back import')
    dialogs.settle(true)
    await flushPromises()
    expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'roll-back')
    expect(panel.get('[role="status"]').text()).toBe('Rolled back in part')

    api.adminDeleteMigration.mockResolvedValue({ id: 'j1' })
    await press(panel, 'Delete import job')
    expect(dialogs.active.value?.message).toContain('can no longer be rolled back')
    dialogs.settle(true)
    await flushPromises()
    expect(panel.get('h2').text()).toBe('Import jobs')
  })

  test('turns a job back that holds nothing of the import it is to be a newer version of', async () => {
    const panel = await openJob(planned({
      continues: { name: 'Handbook', importedAt: 1 }, summary: { ...summary, pages: { ...totals, total: 3, created: 3 } },
    }))
    expect(panel.text()).toContain('This is to be imported as a newer version of “Handbook”, and not one page of this file is in it.')
    await press(panel, 'Create again, not as a newer version')
    expect((panel.get('#migration-name').element as HTMLInputElement).value).toBe('')
  })

  test('does not judge what a newer job has taken over, and judges nothing until all is written', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      stage: 'result', verdict: 'blocked', findings: [finding('not-written', { severity: 'blocker', count: 5 })],
    }))
    const stopped = await openJob(job({ phase: 'apply', status: 'cancelled', actions: ['resume', 'roll-back', 'delete'], summary }))
    expect(stopped.get('[role="status"]').text()).toContain('5 items are not written yet.')
    stopped.unmount()

    const older = await openJob(job({
      phase: 'apply', status: 'done', outcome: 'lossy', actions: ['roll-back', 'delete'], summary, newer: { id: 'j2', name: 'Again', createdAt: 2 },
    }))
    expect(older.text()).toContain('This source was imported again after this, by “Again”')
    expect(older.find('#migration-checks-heading').exists()).toBe(false)
    // The next version follows that newer one, not this one.
    expect(older.findAll('button').map((button) => button.text())).not.toContain('Import a newer version')
  })

  test('says beside the verdict that restricted pages are not there, and opens what was left as it was', async () => {
    api.adminMigrationChecks.mockResolvedValue(checked({
      stage: 'result', verdict: 'warnings', findings: [
        finding('restricted-left-out', { count: 2 }),
        finding('conflict', { examples: [{ title: 'Plan', path: 'plan', itemId: 'i1' }] }),
      ],
    }))
    const panel = await openJob(
      job({ phase: 'apply', status: 'done', outcome: 'partial', actions: ['roll-back', 'delete'], summary }),
      [item('Rules', { action: 'none', state: 'skipped', result: 'conflicts', reason: 'changed-here' })],
    )
    expect(panel.get('[role="status"]').text()).toContain('Restricted items that are not imported: 2.')
    expect(panel.find('button[aria-label="Compare Plan"]').exists()).toBe(true)
    expect(panel.find('button[aria-label="Compare Rules"]').exists()).toBe(true)
  })

  test('offers to read a version that the adapter was not made for, also of an archive', async () => {
    const xml: MigrationAdapterView = { id: 'confluence-xml', version: 1, input: 'archive', fields: [{ name: 'allowUntested', kind: 'flag' }], capabilities: [] }
    api.adminMigrationSources.mockResolvedValue({ sources: [xml], imported: [] })
    const panel = await openJob(job({
      adapter: 'confluence-xml', phase: 'preflight', actions: ['check', 'delete'], sourceSize: 4,
      inventory: { pages: 0, assets: 0, bytes: 0, unsupported: 0, findings: [{ severity: 'blocker', code: 'version-unsupported', message: 'x' }] },
    }))
    await press(panel, 'Start again and read this version anyway')
    expect((panel.get('form input[type="checkbox"]').element as HTMLInputElement).checked).toBe(true)
  })

  test('says before pages go somewhere that people who are not signed in can read them', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [notion], imported: [], guestsRead: true })
    api.adminMigrationChecks.mockResolvedValue(checked())
    const panel = await openJob(planned({ adapter: 'notion-export', options: { allPagesOpen: true } }))
    await press(panel, 'Import into the wiki')
    expect(panel.get('form').text()).toContain('This wiki lets people who are not signed in read its pages.')
  })
})
