import { describe, test, expect } from 'bun:test'
import type { Principal } from '@kawaii-wiki/core'
import { createCollabHub } from './collab.ts'
import { createClient, editor, noopConn } from './collab-test-support.ts'

describe('collab hub', () => {
  test('seeds a room from the DB content on first open', () => {
    const hub = createCollabHub()
    hub.open('docs/intro', noopConn(), () => '# Seeded\n\nbody')
    expect(hub.text('docs/intro')).toBe('# Seeded\n\nbody')
    expect(hub.roomCount()).toBe(1)
  })

  test('a room is shared across connections and discarded when empty', () => {
    const hub = createCollabHub({ graceMs: 0 })
    const a = noopConn()
    const b = noopConn()
    hub.open('r', a, () => 'x')
    hub.open('r', b, () => 'ignored — room already exists')
    expect(hub.roomCount()).toBe(1)
    expect(hub.text('r')).toBe('x') // not re-seeded by the 2nd open

    hub.close('r', a)
    expect(hub.roomCount()).toBe(1) // b is still connected
    hub.close('r', b)
    expect(hub.roomCount()).toBe(0)
    expect(hub.text('r')).toBeNull()
  })

  test('a client that reconnects does not double the text', () => {
    const hub = createCollabHub()
    const client = createClient(hub, 'docs/a', () => ({ text: 'hello', updatedAt: 1 }))
    client.connect()
    client.type(' world')
    client.disconnect()
    client.type('!') // typed while offline

    client.connect()
    expect(client.text()).toBe('hello world!')
    expect(hub.text('docs/a')).toBe('hello world!')
  })

  test('a client whose room is gone is turned away instead of merging two documents', () => {
    const hub = createCollabHub({ graceMs: 0 })
    let stored = { text: 'hello', updatedAt: 1 }
    const client = createClient(hub, 'docs/a', () => stored)
    client.connect()
    const session = client.session()
    client.disconnect()
    expect(hub.roomCount()).toBe(0)

    stored = { text: 'hello from someone else', updatedAt: 2 }
    expect(client.connect(session)).toBe(false)
    expect(client.text()).toBe('hello')
    expect(hub.roomCount()).toBe(0)
  })

  test('an empty room is replaced when the page changed in the meantime', () => {
    const hub = createCollabHub()
    let stored = { text: 'old', updatedAt: 1 }
    const first = createClient(hub, 'docs/a', () => stored)
    first.connect()
    first.disconnect()

    stored = { text: 'new', updatedAt: 2 }
    const second = createClient(hub, 'docs/a', () => stored)
    second.connect()
    expect(second.text()).toBe('new')
  })

  test('an empty room whose last save was refused is not joined again', async () => {
    const hub = createCollabHub({ debounceMs: 1, maxWaitMs: 1, persist: () => ({ stored: { content: 'someone else', updatedAt: 5 } }) })
    const seed = () => ({ text: 'stored', updatedAt: 1 })
    const first = createClient(hub, 'docs/a', seed)
    first.connect()
    first.type(' refused')
    first.disconnect()
    await Bun.sleep(5)

    const second = createClient(hub, 'docs/a', seed)
    second.connect()
    expect(second.text()).toBe('stored')
    expect(second.meta('stale')).toBeUndefined()
  })

  test('autosave continues from the version it wrote, and stops when the page changed outside the room', async () => {
    let stored = { text: 'a', updatedAt: 1 }
    const saved: string[] = []
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: (_room, text, expectedUpdatedAt) => {
        if (expectedUpdatedAt !== stored.updatedAt) return { stored: { content: stored.text, updatedAt: stored.updatedAt } }
        stored = { text, updatedAt: stored.updatedAt + 1 }
        saved.push(text)
        return stored.updatedAt
      },
    })
    const client = createClient(hub, 'docs/a', () => stored)
    client.connect()
    client.type('b')
    await Bun.sleep(10)
    client.type('c')
    await Bun.sleep(10)
    expect(saved).toEqual(['ab', 'abc'])
    expect(client.meta('updatedAt')).toBe(3)
    expect(client.meta('stale')).toBeUndefined()

    stored = { text: 'someone else', updatedAt: 9 }
    client.type('d')
    await Bun.sleep(10)
    expect(client.meta('stale')).toBe(true)
    client.type('e')
    await Bun.sleep(10)
    expect(stored.text).toBe('someone else')
    client.disconnect()
    expect(hub.roomCount()).toBe(0) // nobody may come back to the outdated text
  })

  test('a save names everyone who typed since the last one, also after a member saved by hand', async () => {
    let stored = { text: 'a', updatedAt: 1 }
    const saves: string[][] = []
    let refuse = false
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: (_room, text, _expected, _principal, editors) => {
        if (refuse) throw new Error('database is away')
        stored = { text, updatedAt: stored.updatedAt + 1 }
        saves.push(editors.map(({ id }) => id).sort())
        return stored.updatedAt
      },
    })
    const people = ['one', 'two'].map((id): Principal => ({ id, role: 'editor' }))
    const [one, two] = people.map((principal) => {
      const client = createClient(hub, 'docs/a', () => stored)
      client.connect(null, principal)
      return client
    })
    one!.type('b')
    two!.type('c')
    await Bun.sleep(10)
    two!.type('d')
    await Bun.sleep(10)
    expect(saves).toEqual([['one', 'two'], ['two']])

    // What could not be saved is still theirs at the next attempt.
    refuse = true
    one!.type('e')
    await Bun.sleep(5)
    refuse = false
    await Bun.sleep(10)
    expect(saves.at(-1)).toEqual(['one'])

    // The revision of a manual save names one of them. The other is saved separately.
    one!.type('f')
    two!.type('g')
    const previous = { path: 'docs/a', content: stored.text, updatedAt: stored.updatedAt }
    stored = { text: one!.text(), updatedAt: stored.updatedAt + 1 }
    hub.saved({ path: 'docs/a', content: stored.text, updatedAt: stored.updatedAt }, previous, one!.session(), people[0]!)
    await Bun.sleep(10)
    expect(saves.at(-1)).toEqual(['two'])
    const count = saves.length
    await Bun.sleep(10)
    expect(saves).toHaveLength(count)
    hub.stop()
  })

  test('a member can save by hand on top of autosaves, and autosave goes on afterwards', async () => {
    let stored = { text: 'a', updatedAt: 1 }
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: (_room, text, expectedUpdatedAt) => {
        if (expectedUpdatedAt !== stored.updatedAt) return { stored: { content: stored.text, updatedAt: stored.updatedAt } }
        stored = { text, updatedAt: stored.updatedAt + 1 }
        return stored.updatedAt
      },
    })
    const page = () => ({ path: 'docs/a', content: stored.text, updatedAt: stored.updatedAt })
    const client = createClient(hub, 'docs/a', () => stored)
    client.connect()
    client.type('b')
    await Bun.sleep(10)
    expect(stored).toEqual({ text: 'ab', updatedAt: 2 })

    // Opened at version 1, autosaved to version 2: still this editor's own text.
    expect(await hub.baseVersion(page(), 1, client.session())).toBe(2)
    // The same save from another tab or an API client is not.
    expect(await hub.baseVersion(page(), 1)).toBe(1)

    const previous = page()
    stored = { text: 'ab', updatedAt: 7 }
    hub.saved(page(), previous, client.session(), editor)
    client.type('c')
    await Bun.sleep(10)
    expect(stored).toEqual({ text: 'abc', updatedAt: 8 })

    // A change by someone outside the room is a real conflict.
    stored = { text: 'other', updatedAt: 9 }
    expect(await hub.baseVersion(page(), 1, client.session())).toBe(1)
  })

  test('autosave tries again when the database does not answer', async () => {
    let failures = 2
    const saved: string[] = []
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: async (_room, text) => {
        if (failures-- > 0) throw new Error('database is down')
        saved.push(text)
        return 2
      },
    })
    const client = createClient(hub, 'docs/a', () => ({ text: 'a', updatedAt: 1 }))
    client.connect()
    client.type('b')
    await Bun.sleep(40)
    expect(saved).toEqual(['ab'])
  })
})
