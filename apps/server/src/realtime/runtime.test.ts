import { expect, test } from 'bun:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { createCollabRuntime } from './runtime.ts'

const editor = { id: 'editor', role: 'editor' as const }
const readPage = async () => ({ text: 'stored text', updatedAt: 1 })

const handshake = (doc: Y.Doc): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

const receive = (doc: Y.Doc) => (data: Uint8Array): void => {
  const decoder = decoding.createDecoder(data)
  if (decoding.readVarUint(decoder) === 0) syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, 'server')
}

test('a handshake that arrives while the reader is being checked is answered', async () => {
  const runtime = createCollabRuntime()
  const doc = new Y.Doc()
  runtime.connecting('socket')
  runtime.message('socket', handshake(doc))
  expect(await runtime.open('socket', 'docs/a', receive(doc), readPage, editor)).toBe(true)
  expect(doc.getText('content').toString()).toBe('stored text')
})

test('a socket that closes while the reader is being checked does not stay in the room', async () => {
  const runtime = createCollabRuntime()
  const sent: Uint8Array[] = []
  runtime.connecting('socket')
  runtime.close('socket')
  await runtime.open('socket', 'docs/a', (data) => sent.push(data), readPage, editor)
  expect(sent).toEqual([])
})
