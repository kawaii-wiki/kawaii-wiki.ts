import * as Y from 'yjs'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import type { Principal } from '@kawaii-wiki/core'
import type { CollabConn, CollabHub, CollabSeed } from './collab.ts'

export const noopConn = (): CollabConn => ({ send: () => {} })
export const editor: Principal = { id: 'editor', role: 'editor' }

/** A browser client: one document that survives reconnects, speaking the y-websocket protocol. */
export const createClient = (firstHub: CollabHub, room: string, seed: () => CollabSeed) => {
  const doc = new Y.Doc()
  const awareness = new awarenessProtocol.Awareness(doc)
  const content = doc.getText('content')
  let hub = firstHub
  let conn: CollabConn | null = null
  const send = (type: number, write: (encoder: encoding.Encoder) => void): void => {
    if (!conn) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, type)
    write(encoder)
    hub.message(room, conn, encoding.toUint8Array(encoder))
  }
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'server') send(0, (encoder) => syncProtocol.writeUpdate(encoder, update))
  })
  const sendPresence = (): void => send(1, (encoder) =>
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, [doc.clientID])))

  const connect = (session: string | null = null, principal: Principal | null = null): boolean => {
    const own: CollabConn = {
      send(data) {
        const decoder = decoding.createDecoder(data)
        if (decoding.readVarUint(decoder) === 1) {
          awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), 'server')
          return
        }
        const reply = encoding.createEncoder()
        encoding.writeVarUint(reply, 0)
        syncProtocol.readSyncMessage(decoder, reply, doc, 'server')
        if (encoding.length(reply) > 1) hub.message(room, own, encoding.toUint8Array(reply))
      },
    }
    if (!hub.open(room, own, seed, principal, session)) return false
    conn = own
    send(0, (encoder) => syncProtocol.writeSyncStep1(encoder, doc))
    sendPresence()
    return true
  }

  return {
    connect,
    /** Join a room that is shared between server processes, on this client's process or another one. */
    async join(session: string | null = null, onHub: CollabHub = hub): Promise<boolean> {
      hub = onHub
      await hub.prepare(room, async () => seed(), session)
      return connect(session, editor)
    },
    disconnect(): void {
      if (conn) hub.close(room, conn)
      conn = null
    },
    type: (text: string) => content.insert(content.length, text),
    prepend: (text: string) => content.insert(0, text),
    insertBefore: (words: string, text: string) => content.insert(content.toString().indexOf(words), text),
    text: () => content.toString(),
    meta: (key: string) => doc.getMap('meta').get(key),
    session: () => doc.getMap('meta').get('room') as string,
    setName(name: string): void {
      awareness.setLocalStateField('user', { name })
      sendPresence()
    },
    /** Names of the other people in the room. */
    others: () => [...awareness.getStates()]
      .filter(([id]) => id !== doc.clientID)
      .map(([, state]) => (state as { user?: { name?: string } }).user?.name)
      .filter((name) => name !== undefined),
  }
}
