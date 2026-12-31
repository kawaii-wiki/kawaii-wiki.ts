import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ApiClientError, type MigrationAdapterView, type MigrationImportedView, type MigrationItemView, type MigrationJobDetails } from '@/lib/api'
import { useDialogs } from '@/composables/useDialogs'
import AdminMigrationsPanel from './AdminMigrationsPanel.vue'

const api = vi.hoisted(() => ({
  adminMigrationSources: vi.fn(), adminMigrations: vi.fn(), adminMigration: vi.fn(), adminCreateMigration: vi.fn(), adminUploadMigrationPart: vi.fn(),
  adminMigrationStep: vi.fn(), adminApplyMigration: vi.fn(), adminDeleteMigration: vi.fn(), adminMigrationItems: vi.fn(),
  adminDecideMigrationItem: vi.fn(), adminMigrationLog: vi.fn(), adminMigrationReport: vi.fn(), listPages: vi.fn(),
  adminMigrationIdentities: vi.fn(), adminMapMigrationIdentity: vi.fn(), adminUsers: vi.fn(), spaces: vi.fn(),
  adminMigrationGroups: vi.fn(), adminMapMigrationGroup: vi.fn(), adminGroups: vi.fn(), adminMigrationChecks: vi.fn(),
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
const handbook: MigrationImportedView = { id: 's1', adapter: 'markdown-zip', name: 'Handbook', pathPrefix: 'team/handbook', pages: 12, assets: 3, importedAt: 1 }
const totals = { total: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, leftOut: 0, failed: 0, open: 0, withdrawn: 0, kept: 0, lossy: 0, bytes: 0 }
const summary = { pages: { ...totals, total: 3, created: 2, conflicts: 1, lossy: 1 }, assets: totals, bases: totals, unsupported: 1 }

const job = (more: Partial<MigrationJobDetails> = {}): MigrationJobDetails => ({
  id: 'j1', adapter: 'markdown-zip', adapterVersion: 1, name: 'Old notes', phase: 'source', status: 'waiting', outcome: null, actions: ['upload', 'delete'],
  reason: null, message: null, cancelling: false, retryAt: null, createdAt: 1, updatedAt: 1, finishedAt: null, cleanedAt: null,
  target: { pathPrefix: '', conflicts: 'keep', defaultStatus: 'draft' }, options: {}, continues: null, sourceSize: 0, sourceHash: null, partSize: 4, inventory: null,
  summary: null, remaining: 0, retryable: 0, sameAs: [], ...more,
})
const planned = (more: Partial<MigrationJobDetails> = {}): MigrationJobDetails =>
  job({ phase: 'stage', actions: ['prepare', 'apply', 'delete'], summary, ...more })
const item = (id: string, more: Partial<MigrationItemView> = {}): MigrationItemView => ({
  id, kind: 'page', externalId: id, title: id, url: null, path: `notes/${id}`, size: 1, included: true, action: 'create', state: 'staged', result: 'created',
  fidelity: 'exact', reason: null, message: null, retryable: false, issues: [], ...more,
})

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
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown, remote], imported: [] })
    api.adminMigrations.mockResolvedValue({ total: 0, jobs: [] })
    api.adminMigrationItems.mockResolvedValue([])
    api.adminMigrationLog.mockResolvedValue([])
    api.listPages.mockResolvedValue([])
    api.adminMigrationIdentities.mockResolvedValue({ total: 0, identities: [] })
    api.adminUsers.mockResolvedValue([])
    api.spaces.mockResolvedValue([])
    api.adminMigrationGroups.mockResolvedValue({ total: 0, groups: [] })
    api.adminGroups.mockResolvedValue([])
  })
  afterEach(() => {
    wrapper?.unmount()
    vi.useRealTimers()
  })

  test('builds the form from what the source asks for, and keeps credentials apart', async () => {
    const panel = await mountPanel()
    expect(panel.text()).toContain('There are no import jobs yet.')
    await press(panel, 'New import job')
    expect(panel.text()).toContain('Text and formattingYes')
    expect(panel.find('#migration-continues').exists()).toBe(false)
    await panel.get('#migration-source').setValue('remote')
    expect(panel.text()).toContain('gadgetsIn part')
    expect(panel.get('#migration-field-token').attributes('type')).toBe('password')
    await panel.get('#migration-field-address').setValue('https://example.com')
    await panel.get('#migration-field-token').setValue('secret-token')
    await panel.get('#migration-folder').setValue('notes')

    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('Must be longer', 'validation', 400, undefined, 'token'))
    await panel.get('form').trigger('submit')
    await flushPromises()
    expect(panel.text()).toContain('Must be longer')
    expect(api.adminCreateMigration).toHaveBeenCalledWith({
      adapter: 'remote', name: 'remote', target: { pathPrefix: 'notes', conflicts: 'keep', defaultStatus: 'draft' },
      options: { address: 'https://example.com', drafts: false }, secrets: { token: 'secret-token' },
    })

    api.adminCreateMigration.mockResolvedValueOnce(job())
    api.adminMigration.mockResolvedValue(job())
    await panel.get('form').trigger('submit')
    await flushPromises()
    expect(panel.get('h2').text()).toBe('Old notes')
    expect(panel.get('[role="status"]').text()).toBe('Waiting for the file')
    expect(document.activeElement).toBe(panel.get('h2').element)
  })

  test('asks which earlier import an archive is a newer version of', async () => {
    api.adminMigrationSources.mockResolvedValue({ sources: [markdown, remote], imported: [handbook, { ...handbook, id: 's2', name: null, pages: 1 }] })
    const panel = await mountPanel()
    await press(panel, 'New import job')
    const choices = panel.get('#migration-continues').findAll('option').map((option) => option.text())
    expect(choices).toEqual(['No earlier import', expect.stringMatching(/^Handbook, .+, 12 pages$/), expect.stringMatching(/^Earlier import, .+, 1 page$/)])
    await panel.get('#migration-source').setValue('remote')
    expect(panel.find('#migration-continues').exists()).toBe(false)
    await panel.get('#migration-source').setValue('markdown-zip')

    const create = async (): Promise<unknown> => {
      api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It is gone', 'validation', 400, undefined, 'continues'))
      await panel.get('form').trigger('submit')
      await flushPromises()
      return api.adminCreateMigration.mock.lastCall?.[0]
    }
    expect(await create()).not.toHaveProperty('continues')
    await panel.get('#migration-continues').setValue('s1')
    expect(await create()).toMatchObject({ continues: 's1', target: { pathPrefix: 'team/handbook' } })
    // What else the earlier job was told is filled in too.
    api.adminMigrationSources.mockResolvedValue({
      sources: [markdown], imported: [{ ...handbook, settings: { conflicts: 'review', defaultStatus: 'verified' } }],
    })
    const again = await mountPanel()
    await press(again, 'New import job')
    await again.get('#migration-continues').setValue('s1')
    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It is gone', 'validation', 400, undefined, 'continues'))
    await again.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminCreateMigration.mock.lastCall?.[0]).toMatchObject({ target: { conflicts: 'review', defaultStatus: 'verified' } })
    expect(panel.text()).toContain('It is gone')
    expect(panel.find('[role="alert"]').exists()).toBe(false)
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
    api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('It has members', 'validation', 400, undefined, 'restrictedSpace'))
    await panel.get('form').trigger('submit')
    await flushPromises()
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
    const create = async (): Promise<unknown> => {
      api.adminCreateMigration.mockRejectedValueOnce(new ApiClientError('No', 'validation', 400))
      await panel.get('form').trigger('submit')
      await flushPromises()
      return api.adminCreateMigration.mock.lastCall?.[0]
    }
    expect(await create()).not.toHaveProperty('target.mapRestrictions')
    await box().setValue(true)
    expect(await create()).toMatchObject({ target: { mapRestrictions: true } })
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

  test('shows what would change, and explains it in words', async () => {
    const panel = await openJob(planned({
      inventory: { pages: 3, assets: 0, unsupported: 1, bytes: 2048, findings: [{ severity: 'warning', code: 'links-ignored', message: 'x', count: 2 }, { severity: 'info', code: 'new-code', message: 'From a newer server' }] },
      sameAs: [{ id: 'j0', name: 'Earlier', finishedAt: 1 }],
    }), [
      item('a', { issues: [{ severity: 'lossy', code: 'broken-link', message: 'x', position: 'gone.md' }] }),
      item('b', { action: 'none', result: 'conflicts', reason: 'path-taken' }),
      item('c', { kind: 'other', action: 'none', state: 'skipped', result: 'unsupported', reason: 'whiteboard', message: 'Whiteboards have no place here.', path: null, url: 'javascript:alert(1)' }),
      item('d', { url: 'https://example.com/d' }),
    ])
    const text = panel.text()
    for (const expected of [
      'Nothing has been written yet.', 'Read from the source30', 'New20', 'Conflict, left alone10', 'With simplified content10', '1 item in the source has no place in this wiki.',
      'Warning: Symbolic links are ignored. (2)', 'Note: From a newer server', 'This source was imported before: Earlier',
      'choose that import under “Newer version of”',
    ]) expect(text).toContain(expected)
    const rows = panel.findAll('[role="region"] tbody tr')
    expect(rows.map((row) => row.text())).toEqual([
      'anotes/aNewThe target of a link does not come with this import. (gone.md)Change', 'bnotes/bConflict, left aloneAnother page of this wiki has this path.Change',
      'cNot supportedWhiteboards have no place here.', 'dnotes/dNewChange',
    ])
    expect(rows[2]!.find('a').exists()).toBe(false)
    expect(rows[3]!.get('a').attributes('href')).toBe('https://example.com/d')

    await panel.get('select[aria-label="Show"]').setValue('issues')
    await flushPromises()
    expect(api.adminMigrationItems).toHaveBeenLastCalledWith('j1', { withIssues: true, limit: 51, offset: 0 })
  })

  test('lists the databases of a job above its items, with what arrived in each', async () => {
    const tasks = item('b1', {
      kind: 'base', title: 'Tasks', path: 'work/tasks', state: 'applied', result: 'created',
      issues: [
        { severity: 'info', code: 'base-columns', message: '320 rows. Title: Name. Columns: Due (date).' },
        { severity: 'info', code: 'base-rows-held', message: 'The Base held 320 rows.' },
      ],
    })
    const panel = await openJob(planned({ summary: { ...summary, bases: { ...totals, total: 1, created: 1 } } }), [tasks])
    expect(api.adminMigrationItems).toHaveBeenCalledWith('j1', { kind: 'base', limit: 21, offset: 0 })
    const list = panel.findAll('section').find((section) => section.find('h3').exists() && section.get('h3').text() === 'Databases')!
    expect(list.get('a').attributes('href')).toBe('/work/tasks')
    expect(list.findAll('li p').map((line) => line.text())).toEqual([
      'Tasks: New', 'Rows in the database here when this import finished: 320.', 'Rows: 320. Column that becomes the title: Name. Columns: Due (Date)',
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

  test('runs the checks before a cut-over, and shows what stops a release', async () => {
    const panel = await openJob(job({ phase: 'apply', status: 'done', outcome: 'partial', actions: ['roll-back', 'delete'], summary }))
    expect(api.adminMigrationChecks).not.toHaveBeenCalled()
    api.adminMigrationChecks.mockResolvedValue({
      generatedAt: 1, stage: 'result', verdict: 'blocked', types: [], spaces: 1, delta: {},
      expectations: [
        { of: 'pages', expected: 5, read: 5, present: 4, status: 'short' },
        { of: 'bytes', expected: 2048, read: 2048, present: 2048, status: 'matched' },
        { of: 'restrictions', expected: null, read: null, present: null, status: 'unknown' },
        { of: 'people', expected: 2, read: null, present: 0, status: 'short' },
      ],
      findings: [
        {
          code: 'broken-link', severity: 'blocker', message: 'x', count: 30,
          examples: ['a', 'b', 'c', 'd'].map((path) => ({ title: path, path, isInWiki: path === 'a' })),
        },
        { code: 'source-links-ignored', severity: 'warning', message: 'x', count: 2, examples: [] },
      ],
    })
    await panel.get('section[aria-labelledby="migration-checks-heading"] input[type="checkbox"]').setValue(true)
    await press(panel, 'Run the cut-over checks')
    expect(api.adminMigrationChecks).toHaveBeenCalledWith('j1', true)
    const section = panel.get('section[aria-labelledby="migration-checks-heading"]')
    expect(section.get('[role="status"]').text()).toBe('Problems that stop the release: 1.')
    // Above the numbers of the job, and only what is there can be opened.
    expect(panel.findAll('h3').map((heading) => heading.text()).slice(0, 2)).toEqual(['Checks before a cut-over', 'Result'])
    expect(section.findAll('a').map((link) => link.text())).toEqual(['a'])
    expect(section.text()).toContain('The numbers of the source are what the export holds.')
    expect(section.findAll('tbody tr').map((row) => row.text())).toEqual([
      'Pages554Fewer', 'Size of files2 KB2 KB2 KBMatched', 'Restricted pages———Unknown', 'People connected to an account2—0Not connected',
    ])
    expect(section.findAll('ul[aria-label="What was found"] > li').map((finding) => finding.text())).toEqual([
      'Stops the release: Pages with links that lead nowhere. Open the page and put them right. (30) abc1 mored'
        + '26 more are not listed here. The CSV report of the job names them in its checks column.',
      'Warning: Symbolic links are ignored. (2)',
    ])
    api.adminMigrationReport.mockResolvedValue(new Blob(['x']))
    await press(panel, 'Checks as a table (CSV)')
    expect(api.adminMigrationReport).toHaveBeenCalledWith('j1', 'csv', 'en', 'checks')
  })

  test('lets a conflict be decided either way, and says nothing when the choice is left alone', async () => {
    const panel = await openJob(planned(), [item('a', { action: 'none', result: 'conflicts', reason: 'changed-here' })])
    api.adminMigrationChecks.mockResolvedValue({
      generatedAt: 1, stage: 'plan', verdict: 'clear', types: [], spaces: 0, delta: {}, expectations: [], findings: [],
    })
    await press(panel, 'Run the cut-over checks')
    const section = panel.get('section[aria-labelledby="migration-checks-heading"]')
    expect(section.text()).not.toContain('Run the checks again.')
    await press(panel, 'Change a')
    const dialog = panel.get('[role="dialog"]')
    expect(dialog.get('legend').text()).toBe('What the page should be')
    expect(dialog.findAll('input[type="radio"]').map((radio) => (radio.element as HTMLInputElement).checked)).toEqual([false, false])
    expect(dialog.get('a[target="_blank"]').text()).toBe('Open the page as it is in this wiki now')
    api.adminDecideMigrationItem.mockResolvedValue(item('a'))
    await dialog.get('form').trigger('submit')
    await flushPromises()
    expect(api.adminDecideMigrationItem).toHaveBeenLastCalledWith('j1', 'a', { included: true })

    await press(panel, 'Change a')
    await panel.get('[role="dialog"] input[value="source"]').setValue(true)
    await panel.get('[role="dialog"] form').trigger('submit')
    await flushPromises()
    expect(api.adminDecideMigrationItem).toHaveBeenLastCalledWith('j1', 'a', { included: true, resolution: 'source' })
    // What the checks said was before the choice.
    expect(section.text()).toContain('A conflict has been decided since. Run the checks again.')

    await panel.get('select[aria-label="Show"]').setValue('conflicts')
    await flushPromises()
    expect(api.adminMigrationItems).toHaveBeenLastCalledWith('j1', { conflicts: true, limit: 51, offset: 0 })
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
    expect(panel.get('[role="status"]').text()).toBe('Imported in part')
    expect(api.listPages).toHaveBeenCalledTimes(1)
    const calls = api.adminMigration.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.adminMigration.mock.calls.length).toBe(calls)
  })

  test('says why a job stopped, and when it tries again', async () => {
    const panel = await openJob(job({ phase: 'stage', status: 'active', actions: ['cancel'], reason: 'source-busy', message: 'x', retryAt: 1_000 }))
    expect(panel.get('[role="status"]').text()).toContain('The source is busy or does not answer.')
    expect(panel.get('[role="status"]').text()).toContain('The next attempt starts at')
    api.adminMigrationStep.mockResolvedValue(job({ phase: 'stage', status: 'failed', actions: ['resume', 'delete'], reason: 'new-reason', message: 'Something new.' }))
    await press(panel, 'Stop')
    expect(api.adminMigrationStep).toHaveBeenCalledWith('j1', 'cancel')
    expect(panel.get('[role="status"]').text()).toBe('Preview failedSomething new.')
  })

  test('rolls back and deletes only after a question that says what happens', async () => {
    const applied = job({ phase: 'apply', status: 'done', outcome: 'lossy', actions: ['roll-back', 'delete'], summary })
    const panel = await openJob(applied)
    const dialogs = useDialogs()
    await press(panel, 'Roll back import')
    expect(dialogs.active.value?.message).toContain('Whatever people have changed')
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
})
