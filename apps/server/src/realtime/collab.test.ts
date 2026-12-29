import { describe, test, expect } from 'bun:test'
import * as Y from 'yjs'
import * as syncProtocol from 'y-protocols/sync'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import type { Principal } from '@kawaii-wiki/core'
import { createCollabHub, type CollabConn, type CollabHub, type CollabSeed } from './collab.ts'

const noopConn = (): CollabConn => ({ send: () => {} })
const editor: Principal = { id: 'editor', role: 'editor' }

/** A browser client: one document that survives reconnects, speaking the y-websocket protocol. */
const createClient = (hub: CollabHub, room: string, seed: () => CollabSeed) => {
  const doc = new Y.Doc()
  const content = doc.getText('content')
  let conn: CollabConn | null = null
  const send = (write: (encoder: encoding.Encoder) => void): void => {
    if (!conn) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    write(encoder)
    hub.message(room, conn, encoding.toUint8Array(encoder))
  }
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'server') send((encoder) => syncProtocol.writeUpdate(encoder, update))
  })
  return {
    connect(session: string | null = null, principal: Principal | null = null): boolean {
      const own: CollabConn = {
        send(data) {
          const decoder = decoding.createDecoder(data)
          if (decoding.readVarUint(decoder) !== 0) return
          const reply = encoding.createEncoder()
          encoding.writeVarUint(reply, 0)
          syncProtocol.readSyncMessage(decoder, reply, doc, 'server')
          if (encoding.length(reply) > 1) hub.message(room, own, encoding.toUint8Array(reply))
        },
      }
      if (!hub.open(room, own, seed, principal, session)) return false
      conn = own
      send((encoder) => syncProtocol.writeSyncStep1(encoder, doc))
      return true
    },
    disconnect(): void {
      if (conn) hub.close(room, conn)
      conn = null
    },
    type: (text: string) => content.insert(content.length, text),
    text: () => content.toString(),
    meta: (key: string) => doc.getMap('meta').get(key),
    session: () => doc.getMap('meta').get('room') as string,
  }
}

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
    const hub = createCollabHub({ debounceMs: 1, maxWaitMs: 1, persist: () => 'conflict' })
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
      persist: (_room, text, expected) => {
        if (expected.updatedAt !== stored.updatedAt) return 'conflict'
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

  test('a member can save by hand on top of autosaves, and autosave goes on afterwards', async () => {
    let stored = { text: 'a', updatedAt: 1 }
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: (_room, text, expected) => {
        if (expected.updatedAt !== stored.updatedAt) return 'conflict'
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
    expect(hub.baseVersion(page(), 1, client.session())).toBe(2)
    // The same save from another tab or an API client is not.
    expect(hub.baseVersion(page(), 1)).toBe(1)

    const previous = page()
    stored = { text: 'ab', updatedAt: 7 }
    hub.saved(page(), previous, client.session(), editor)
    client.type('c')
    await Bun.sleep(10)
    expect(stored).toEqual({ text: 'abc', updatedAt: 8 })

    // A change by someone outside the room is a real conflict.
    stored = { text: 'other', updatedAt: 9 }
    expect(hub.baseVersion(page(), 1, client.session())).toBe(1)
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
