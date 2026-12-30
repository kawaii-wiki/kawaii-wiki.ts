import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PageInput, Principal } from '@kawaii-wiki/core'
import { createDb } from '../db/client.ts'
import { createServices } from '../db/services.ts'
import { createEventBus, type WikiEvent } from '../realtime/bus.ts'
import { createGitSyncHandlers, startGitSyncScheduler } from './git-sync.ts'
import { createGitStorage, type GitStorage } from './git.ts'

const admin: Principal = { id: 'admin', role: 'admin' }

describe('git sync runtime wiring', () => {
  test('upsert creates/updates pages and emits page-change events', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    const bus = createEventBus()
    const events: WikiEvent[] = []
    bus.subscribe((event) => events.push(event))
    const handlers = createGitSyncHandlers({ services, bus, systemPrincipal: admin })

    await handlers.upsert('docs/git', { title: 'Git', description: 'from git', content: 'first' }, true)
    await handlers.upsert('docs/git', { title: 'Git v2', description: 'updated', content: 'second' }, true)

    const page = await services.pages.getByPath('docs/git')
    expect(page.ok).toBe(true)
    if (page.ok) {
      expect(page.value.title).toBe('Git v2')
      expect(page.value.content).toBe('second')
    }
    expect(events).toMatchObject([{ action: 'created' }, { action: 'updated' }])
    db.$client.close()
  })

  test('remove deletes pages and emits a delete event', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    await services.pages.create({ path: 'docs/remove', title: 'Remove', content: 'x' }, admin)
    const bus = createEventBus()
    const events: WikiEvent[] = []
    bus.subscribe((event) => events.push(event))
    const handlers = createGitSyncHandlers({ services, bus, systemPrincipal: admin })

    await handlers.remove('docs/remove')

    expect((await services.pages.getByPath('docs/remove')).ok).toBe(false)
    expect(events).toEqual([{ type: 'page:changed', action: 'deleted', path: 'docs/remove' }])
    db.$client.close()
  })

  test('authoritative reconciliation removes database pages absent from Git', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    await services.pages.create({ path: 'docs/tracked', title: 'Tracked', content: 'x' }, admin)
    await services.pages.create({ path: 'docs/db-only', title: 'DB only', content: 'x' }, admin)
    const events: WikiEvent[] = []
    const bus = createEventBus()
    bus.subscribe((event) => events.push(event))
    const handlers = createGitSyncHandlers({ services, bus, systemPrincipal: admin, authoritative: true })

    await handlers.reconcile?.(['docs/tracked'])

    expect((await services.pages.getByPath('docs/tracked')).ok).toBe(true)
    expect((await services.pages.getByPath('docs/db-only')).ok).toBe(false)
    expect(events).toContainEqual({ type: 'page:changed', action: 'deleted', path: 'docs/db-only' })
    db.$client.close()
  })

  test('authoritative imports restore archived paths and publish Git-reviewed pages', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    await services.pages.create({ path: 'docs/restored', title: 'Old', content: 'old' }, admin)
    await services.pages.remove('docs/restored', admin)
    const handlers = createGitSyncHandlers({ services, bus: createEventBus(), systemPrincipal: admin, authoritative: true })

    await handlers.upsert('docs/restored', { title: 'Restored', description: '', content: 'from git' }, true)
    await handlers.upsert('docs/new', { title: 'New', description: '', content: 'from git' }, true)

    const restored = await services.pages.getByPath('docs/restored')
    const created = await services.pages.getByPath('docs/new')
    expect(restored.ok && restored.value.title).toBe('Restored')
    expect(restored.ok && restored.value.status).toBe('verified')
    expect(created.ok && created.value.status).toBe('verified')
    db.$client.close()
  })

  test('a public link follows neither a renamed file nor another text at its path', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    const handlers = createGitSyncHandlers({ services, bus: createEventBus(), systemPrincipal: admin, authoritative: true })
    const write = (path: string, content: string) => handlers.upsert(path, { title: path, description: '', content }, true)
    const share = async (path: string): Promise<string> => {
      const shared = await services.shares.create({ path }, admin)
      if (!shared.ok) throw new Error(shared.error.message)
      return shared.value.token
    }
    const open = async (token: string): Promise<string | null> => {
      const shared = await services.shares.resolve(token)
      return shared.ok ? shared.value.page.content : null
    }
    for (const path of ['renamed', 'replaced', 'missing']) await write(path, `Text of ${path}`)
    const [renamed, replaced, missing] = [await share('renamed'), await share('replaced'), await share('missing')]

    await handlers.remove('renamed', true)
    await services.pages.restore('renamed', admin)
    expect(await open(renamed)).toBeNull()

    // Without a rename nobody knows whether the next file is the same page. The same text says so.
    for (const path of ['replaced', 'missing']) await handlers.remove(path)
    expect([await open(replaced), await open(missing)]).toEqual([null, null])
    await write('replaced', 'Not for everyone')
    await write('missing', 'Text of missing')
    expect([await open(replaced), await open(missing)]).toEqual([null, 'Text of missing'])
    await write('missing', 'A later version')
    expect(await open(missing)).toBe('A later version')
    db.$client.close()
  })

  test('a restart with Git as the source of truth keeps drafts private and leaves unchanged pages alone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kw-git-sync-'))
    const db = createDb(':memory:')
    const services = createServices(db)
    const publishAt = Date.UTC(2999, 0, 2, 3, 4, 5)
    const create = async (path: string, input: Partial<PageInput> = {}) => {
      const created = await services.pages.create({ path, title: path, content: '# Text\n', ...input }, admin)
      if (!created.ok) throw new Error(created.error.message)
      return created.value
    }
    const pages = [
      await create('docs/published', { status: 'verified' }),
      await create('docs/draft', { status: 'draft' }),
      await create('docs/scheduled', { status: 'verified', publishAt }),
      await create('docs/no-outline', { status: 'verified', content: '---\ntoc: false\n---\n\n# Text\n' }),
    ]
    const start = () => createGitStorage({
      enabled: true, sourceOfTruth: true, dir: join(root, 'repo'), branch: 'main', remote: null,
      authorName: 'Test', authorEmail: 'test@localhost', markerFile: join(root, 'marker.json'),
    })
    const first = start()
    await first.init()
    for (const page of pages) await first.savePage(page)

    const events: WikiEvent[] = []
    const bus = createEventBus()
    bus.subscribe((event) => events.push(event))
    const handlers = createGitSyncHandlers({ services, bus, systemPrincipal: admin, authoritative: true })
    const restarted = start()
    await restarted.init()
    await restarted.sync(handlers)
    expect(events).toEqual([])
    for (const page of pages) expect(await services.pages.getByPath(page.path)).toEqual({ ok: true, value: page })

    // A new database gets the same states out of the files.
    const freshDb = createDb(':memory:')
    const fresh = createServices(freshDb)
    const other = start()
    await other.init()
    await other.sync(createGitSyncHandlers({ services: fresh, bus: createEventBus(), systemPrincipal: admin, authoritative: true }))
    const states = await Promise.all(pages.map(async ({ path }) => {
      const page = await fresh.pages.getByPath(path)
      return page.ok ? [page.value.status, page.value.publishAt, page.value.content.includes('toc: false')] : null
    }))
    expect(states).toEqual([['verified', null, false], ['draft', null, false], ['verified', publishAt, false], ['verified', null, true]])
    db.$client.close()
    freshDb.$client.close()
    rmSync(root, { recursive: true, force: true })
  }, 15_000)

  test('files written before the status key existed do not publish drafts, and a later change in Git does', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    await services.pages.create({ path: 'docs/draft', title: 'Draft', content: 'text\n', status: 'draft' }, admin)
    const handlers = createGitSyncHandlers({ services, bus: createEventBus(), systemPrincipal: admin, authoritative: true })
    const file = { title: 'Draft', description: '', content: 'text\n', toc: true }
    const status = async () => {
      const page = await services.pages.getByPath('docs/draft')
      return page.ok ? page.value.status : null
    }

    await handlers.upsert('docs/draft', file, false)
    expect(await status()).toBe('draft')
    await handlers.upsert('docs/draft', { ...file, content: 'reviewed\n' }, true)
    expect(await status()).toBe('verified')
    db.$client.close()
  })

  test('leaves personal and archived spaces alone, whatever the repository says', async () => {
    const db = createDb(':memory:')
    const services = createServices(db)
    const user = await services.users.create({ email: 'owner@example.com', name: 'Owner', password: 'password', role: 'admin' })
    if (!user.ok) throw new Error(user.error.message)
    const owner = async (): Promise<Principal> => (await services.authz.principalsForUsers([user.value], []))[0]!
    await services.settings.update(await owner(), { personalSpaces: true })
    const personal = await services.spaces.openPersonal(await owner())
    if (!personal.ok) throw new Error(personal.error.message)
    const notes = `${personal.value.space.key}/notes`
    for (const path of [notes, 'old/page', 'docs/db-only']) {
      expect((await services.pages.create({ path, title: 'Mine', content: 'mine' }, await owner())).ok).toBe(true)
    }
    expect((await services.spaces.setState(await owner(), 'old', 'archived')).ok).toBe(true)
    const events: WikiEvent[] = []
    const bus = createEventBus()
    bus.subscribe((event) => events.push(event))
    const handlers = createGitSyncHandlers({ services, bus, authoritative: true })
    const file = { title: 'From Git', description: '', content: 'from git' }

    for (const path of [notes, `${personal.value.space.key}/planted`, 'old/page', 'old/planted']) await handlers.upsert(path, file, true)
    await handlers.remove(notes)
    await handlers.remove('old/page')
    await handlers.reconcile?.([])

    expect((await services.pages.allActive()).map(({ path, content }) => [path, content]).sort()).toEqual([['old/page', 'mine'], [notes, 'mine']])
    expect(events).toEqual([{ type: 'page:changed', action: 'deleted', path: 'docs/db-only' }])
    db.$client.close()
  })

  test('scheduler is inert unless git sync is enabled with a remote interval', async () => {
    let syncCalls = 0
    const git = {
      enabled: true,
      sync: async () => {
        syncCalls += 1
        return { enabled: true, pulled: false, pushed: false, upserted: [], deleted: [] }
      },
    } as unknown as GitStorage

    const stop = startGitSyncScheduler(
      git,
      {
        enabled: true,
        sourceOfTruth: false,
        dir: 'repo',
        branch: 'main',
        remote: null,
        remoteUrl: null,
        authorName: 'Test',
        authorEmail: 'test@example.com',
        syncIntervalMs: 1,
      },
      { upsert: () => {}, remove: () => {} },
    )
    stop()
    expect(syncCalls).toBe(0)
  })
})
