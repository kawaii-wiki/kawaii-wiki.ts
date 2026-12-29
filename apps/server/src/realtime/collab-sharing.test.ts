/** Several server processes, here several hubs, sharing the editing sessions of one database. */
import { afterEach, describe, expect, test } from 'bun:test'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteCollabStore } from '../db/repositories/collab.ts'
import type { CollabStore } from '../repositories/collab.ts'
import { createCollabHub, type CollabHub } from './collab.ts'
import { createClient, editor } from './collab-test-support.ts'

const cleanup: Array<() => void> = []
afterEach(() => { for (const step of cleanup.splice(0).reverse()) step() })

const eventually = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return
    await Bun.sleep(10)
  }
  throw new Error('condition was not met in time')
}

/** One database with one page, and as many server processes on it as a test wants. */
const createWiki = (content = 'text') => {
  const db: DB = createDb(':memory:')
  cleanup.push(() => db.$client.close())
  const store = createSqliteCollabStore(db)
  const page = { path: 'docs/a', content, updatedAt: 1 }
  const saves: string[] = []
  const write = (next: string): void => {
    page.content = next
    page.updatedAt += 1
  }
  return {
    page,
    saves,
    store,
    write,
    startServer(changes: { store?: CollabStore; upkeepIntervalMs?: number; saveDelayMs?: number } = {}): CollabHub {
      const hub = createCollabHub({
        debounceMs: changes.saveDelayMs ?? 40,
        maxWaitMs: changes.saveDelayMs ?? 80,
        sharing: { store: changes.store ?? store, pollIntervalMs: 25, upkeepIntervalMs: changes.upkeepIntervalMs ?? 30_000 },
        persist: async (_room, text, expectedUpdatedAt) => {
          await Bun.sleep(1)
          if (expectedUpdatedAt !== page.updatedAt) return { stored: { ...page } }
          write(text)
          saves.push(text)
          return page.updatedAt
        },
      })
      cleanup.push(() => hub.stop())
      return hub
    },
    visit: (hub: CollabHub) => createClient(hub, page.path, () => ({ text: page.content, updatedAt: page.updatedAt })),
  }
}

describe('editing sessions shared between server processes', () => {
  test('people on different servers see the same text and each other', async () => {
    const wiki = createWiki()
    const ada = wiki.visit(wiki.startServer())
    const bob = wiki.visit(wiki.startServer())
    // Both servers find no session and start one at the same moment.
    expect(await Promise.all([ada.join(), bob.join()])).toEqual([true, true])
    expect(bob.session()).toBe(ada.session())
    expect(bob.text()).toBe('text')

    ada.setName('Ada')
    bob.setName('Bob')
    ada.prepend('A ')
    bob.type(' B')
    await eventually(() => ada.text() === 'A text B' && bob.text() === 'A text B')
    await eventually(() => ada.others().join() === 'Bob' && bob.others().join() === 'Ada')

    bob.disconnect()
    await eventually(() => ada.others().length === 0)
  })

  test('saves from both servers build on each other', async () => {
    const wiki = createWiki('|')
    const ada = wiki.visit(wiki.startServer())
    const bob = wiki.visit(wiki.startServer())
    await ada.join()
    await bob.join()
    for (let round = 0; round < 30; round += 1) {
      ada.prepend('a')
      bob.type('b')
      await Bun.sleep(9)
    }
    const all = `${'a'.repeat(30)}|${'b'.repeat(30)}`
    await eventually(() => wiki.page.content === all)
    await Bun.sleep(150)
    expect(wiki.page.content).toBe(all)
    expect([ada.text(), bob.text()]).toEqual([all, all])
    expect([ada.meta('stale'), bob.meta('stale')]).toEqual([undefined, undefined])
    expect(wiki.saves.length).toBeGreaterThan(2)
  })

  test('a save by hand can go through a server where nobody edits the page', async () => {
    const wiki = createWiki()
    const editing = wiki.startServer()
    const other = wiki.startServer()
    const ada = wiki.visit(editing)
    await ada.join()
    ada.type(' 1')
    await eventually(() => wiki.page.content === 'text 1')

    // The editor opened version 1. The session has autosaved version 2 since.
    const previous = { ...wiki.page }
    expect(await other.baseVersion(previous, 1, ada.session(), 'text 1 by hand')).toBe(previous.updatedAt)
    wiki.write('text 1 by hand')
    other.saved({ ...wiki.page }, previous, ada.session(), editor)

    // The shared text did not have this change, so it is saved over again, not treated as a conflict.
    ada.type(' 2')
    await eventually(() => wiki.page.content === 'text 1 2')
    expect(ada.meta('stale')).toBeUndefined()

    wiki.write('someone outside the session')
    expect(await other.baseVersion({ ...wiki.page }, 1, ada.session(), 'mine')).toBe(1)
  })

  test('a change from outside ends the session on every server', async () => {
    const wiki = createWiki()
    const ada = wiki.visit(wiki.startServer())
    const bob = wiki.visit(wiki.startServer())
    await ada.join()
    await bob.join()
    wiki.write('someone outside the session')
    ada.type('!')
    await eventually(() => ada.meta('stale') === true && bob.meta('stale') === true)
    bob.type('?')
    await Bun.sleep(120)
    expect(wiki.page.content).toBe('someone outside the session')
  })

  test('a restart keeps the session, and saves the edits it interrupted', async () => {
    const wiki = createWiki()
    const before = wiki.startServer({ saveDelayMs: 10_000 })
    const ada = wiki.visit(before)
    await ada.join()
    ada.type(' and more')
    await Bun.sleep(80) // long enough to be shared, too short to be saved
    expect(wiki.page.content).toBe('text')
    before.stop()

    const after = wiki.startServer()
    expect(await ada.join(ada.session(), after)).toBe(true)
    expect(ada.text()).toBe('text and more')
    await eventually(() => wiki.page.content === 'text and more')
    expect(wiki.saves).toEqual(['text and more'])
  })

  test('a session that nobody can continue is replaced', async () => {
    const wiki = createWiki()
    const ada = wiki.visit(wiki.startServer({ upkeepIntervalMs: 30 }))
    await ada.join()
    const session = ada.session()
    wiki.write('changed outside')

    const bob = wiki.visit(wiki.startServer())
    await bob.join()
    expect(bob.text()).toBe('changed outside')
    expect(bob.session()).not.toBe(session)
    // Ada is told, and cannot bring the old text back.
    await eventually(() => ada.meta('stale') === true)
    ada.disconnect()
    expect(await ada.join(session)).toBe(false)
    expect(bob.text()).toBe('changed outside')
  })

  test('nothing is lost while the database does not answer', async () => {
    const wiki = createWiki()
    let down = false
    const ada = wiki.visit(wiki.startServer({
      store: {
        ...wiki.store,
        append: async (changes) => {
          if (down) throw new Error('database is down')
          await wiki.store.append(changes)
        },
      },
    }))
    const bob = wiki.visit(wiki.startServer())
    await ada.join()
    await bob.join()
    down = true
    ada.type(' 1')
    await Bun.sleep(60)
    ada.type(' 2')
    await Bun.sleep(60)
    expect(bob.text()).toBe('text')
    down = false
    await eventually(() => bob.text() === 'text 1 2' && wiki.page.content === 'text 1 2')
    expect(ada.meta('stale')).toBeUndefined()
  })

  test('a change that becomes visible late still arrives', async () => {
    const wiki = createWiki()
    let hideAfter = Infinity
    const ada = wiki.visit(wiki.startServer())
    const bob = wiki.visit(wiki.startServer({
      store: {
        ...wiki.store,
        // As when two transactions commit in the reverse order of their ids.
        listSince: async (...args) => {
          const changes = await wiki.store.listSince(...args)
          const late = changes.find(({ id, kind }) => id > hideAfter && kind === 'update')
          return changes.filter((change) => change !== late)
        },
      },
    }))
    await ada.join()
    await bob.join()
    hideAfter = (await wiki.store.load('docs/a'))!.changes.at(-1)!.id
    ada.type(' 1')
    await Bun.sleep(60)
    ada.type(' 2')
    await Bun.sleep(60)
    expect(bob.text()).toBe('text')
    hideAfter = Infinity
    await eventually(() => bob.text() === 'text 1 2')
  })
})
