/** Two server processes on one database, with editors connected over real WebSockets. */
import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { createDb, type DB } from '../db/client.ts'
import { createApp, type App } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const open: { db?: DB; dir?: string; apps: App[]; sockets: WebSocket[] } = { apps: [], sockets: [] }
afterEach(() => {
  for (const socket of open.sockets.splice(0)) socket.close()
  for (const app of open.apps.splice(0)) app.server?.stop(true)
  open.db?.$client.close()
  if (open.dir) rmSync(open.dir, { recursive: true, force: true })
})

const startServer = (): App => {
  const env = testEnv(open.dir!)
  const app = createApp({
    database: createSqliteDatabaseAdapter(open.db!),
    env: { ...env, realtime: { ...env.realtime, eventBus: 'db', pollIntervalMs: 25 } },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  })
  app.listen(0)
  open.apps.push(app)
  return app
}

const call = async (app: App, method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; json: any }> => {
  const response = await fetch(new URL(path, app.server!.url), {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: response.status, json: await response.json() }
}

const eventually = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (await check()) return
    await Bun.sleep(20)
  }
  throw new Error('condition was not met in time')
}

const edit = async (app: App, path: string, token: string) => {
  const { ticket } = (await call(app, 'POST', '/api/realtime/ticket', {}, token)).json
  const url = new URL(`/api/collab/${encodeURIComponent(path)}?ticket=${encodeURIComponent(ticket)}`, app.server!.url)
  const socket = new WebSocket(url.href.replace(/^http/, 'ws'))
  socket.binaryType = 'arraybuffer'
  open.sockets.push(socket)
  const doc = new Y.Doc()
  const send = (write: (encoder: encoding.Encoder) => void): void => {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, 0)
    write(encoder)
    if (encoding.length(encoder) > 1) socket.send(encoding.toUint8Array(encoder))
  }
  socket.onopen = () => send((encoder) => syncProtocol.writeSyncStep1(encoder, doc))
  socket.onmessage = ({ data }) => {
    const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer))
    if (decoding.readVarUint(decoder) === 0) send((encoder) => syncProtocol.readSyncMessage(decoder, encoder, doc, 'server'))
  }
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'server') send((encoder) => syncProtocol.writeUpdate(encoder, update))
  })
  const content = doc.getText('content')
  await eventually(() => doc.getMap('meta').has('room'))
  let closeCode: number | null = null
  socket.onclose = ({ code }) => { closeCode = code }
  return {
    closeCode: () => closeCode,
    text: () => content.toString(),
    type: (text: string) => content.insert(content.length, text),
    meta: (key: string) => doc.getMap('meta').get(key),
  }
}

test('editors on two servers share one session, and can save by hand through either', async () => {
  open.dir = mkdtempSync(join(tmpdir(), 'collab-routes-'))
  open.db = createDb(':memory:')
  const one = startServer()
  const two = startServer()
  const { token } = (await call(one, 'POST', '/api/auth/register', { email: 'a@example.com', name: 'A', password: 'password' })).json
  await call(one, 'POST', '/api/pages', { path: 'docs/a', title: 'A', content: 'text' }, token)

  const ada = await edit(one, 'docs/a', token)
  const bob = await edit(two, 'docs/a', token)
  const opened = ada.meta('updatedAt')
  expect(bob.text()).toBe('text')
  ada.type(' 1')
  await eventually(() => bob.text() === 'text 1')
  bob.type(' 2')
  await eventually(() => ada.text() === 'text 1 2')
  await eventually(async () => (await call(one, 'GET', '/api/page?path=docs/a', undefined, token)).json.page?.content === 'text 1 2')

  // Ada's save reaches the other server, and still names the version she opened.
  const save = { title: 'New title', content: 'text 1 2', expectedUpdatedAt: opened }
  expect((await call(two, 'PUT', '/api/page?path=docs/a', save, token)).status).toBe(409)
  expect((await call(two, 'PUT', '/api/page?path=docs/a', { ...save, collabSession: ada.meta('room') }, token)).status).toBe(200)

  ada.type(' 3')
  await eventually(async () => {
    const { page } = (await call(two, 'GET', '/api/page?path=docs/a', undefined, token)).json
    return page?.content === 'text 1 2 3' && page.title === 'New title'
  })
  expect([ada.meta('stale'), bob.meta('stale')]).toEqual([undefined, undefined])
}, 30_000)

test('somebody who leaves a space loses its open pages and events on every server', async () => {
  open.dir = mkdtempSync(join(tmpdir(), 'collab-routes-'))
  open.db = createDb(':memory:')
  const one = startServer()
  const two = startServer()
  const account = async (name: string): Promise<{ token: string; user: { id: string } }> =>
    (await call(one, 'POST', '/api/auth/register', { email: `${name}@example.com`, name, password: 'password' })).json
  const admin = await account('admin')
  const ada = await account('ada')
  const setRole = async (role: string) =>
    await call(one, 'PUT', '/api/spaces/team/members', { subjectType: 'user', subjectId: ada.user.id, role }, admin.token)
  await call(one, 'POST', '/api/spaces', { key: 'team', name: 'Team', access: 'members' }, admin.token)
  await call(one, 'POST', '/api/pages', { path: 'team/a', title: 'A', content: 'text', status: 'verified' }, admin.token)
  await setRole('editor')

  // Ada is on the other server, where nobody changes the membership.
  const events: string[] = []
  const stream = await fetch(new URL('/api/events', two.server!.url), { headers: { authorization: `Bearer ${ada.token}` } })
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader()
  void (async () => {
    for (let part = await reader.read(); !part.done; part = await reader.read()) events.push(part.value)
  })().catch(() => undefined)
  const editor = await edit(two, 'team/a', ada.token)
  expect(editor.text()).toBe('text')
  await call(one, 'PUT', '/api/page?path=team/a', { description: 'new' }, admin.token)
  await eventually(() => events.join('').includes('"path":"team/a"'))

  await call(one, 'DELETE', `/api/spaces/team/members?subjectType=user&subjectId=${ada.user.id}`, undefined, admin.token)
  await eventually(() => editor.closeCode() !== null)
  await eventually(() => events.join('').includes('access:changed'))
  events.length = 0
  await call(one, 'PUT', '/api/page?path=team/a', { description: 'newer' }, admin.token)
  await call(one, 'POST', '/api/pages', { path: 'docs/a', title: 'A', content: 'text', status: 'verified' }, admin.token)
  await eventually(() => events.join('').includes('docs/a'))
  expect(events.join('')).not.toContain('team')
  await reader.cancel()

  // A viewer of the space reads, but does not edit.
  await setRole('viewer')
  expect((await call(two, 'GET', '/api/page?path=team/a', undefined, ada.token)).status).toBe(200)
  expect((await call(two, 'PUT', '/api/page?path=team/a', { content: 'x' }, ada.token)).status).toBe(403)
}, 30_000)

test('a room is only the path of a page as the page has it', async () => {
  open.dir = mkdtempSync(join(tmpdir(), 'collab-routes-'))
  open.db = createDb(':memory:')
  const app = startServer()
  const account = async (name: string): Promise<{ token: string; user: { id: string } }> =>
    (await call(app, 'POST', '/api/auth/register', { email: `${name}@example.com`, name, password: 'password' })).json
  const admin = await account('admin')
  const outsider = await account('outsider') as { token: string; user: { id: string } }
  await call(app, 'PUT', '/api/admin/users/role', { userId: outsider.user.id, role: 'editor' }, admin.token)
  await call(app, 'POST', '/api/spaces', { key: 'team', name: 'Team', access: 'members' }, admin.token)
  await call(app, 'POST', '/api/pages', { path: 'team/a', title: 'A', content: 'for the team' }, admin.token)

  const closeCode = async (room: string): Promise<number> => {
    const { ticket } = (await call(app, 'POST', '/api/realtime/ticket', {}, outsider.token)).json
    const url = new URL(`/api/collab/${encodeURIComponent(room)}?ticket=${encodeURIComponent(ticket)}`, app.server!.url)
    const socket = new WebSocket(url.href.replace(/^http/, 'ws'))
    open.sockets.push(socket)
    // 0 is a socket that was let in and stays open.
    return await Promise.race([new Promise<number>((resolve) => { socket.onclose = ({ code }) => resolve(code) }), Bun.sleep(1500).then(() => 0)])
  }

  // Each of these finds the page, and none of them is under the rules of its space.
  for (const room of ['team/a', 'Team/a', 'TEAM/A', 'team/A', ' team/a', '/team/a', 'team//a']) {
    expect([room, await closeCode(room)]).toEqual([room, 4403])
  }

  // A restriction is kept by the path too.
  await call(app, 'POST', '/api/pages', { path: 'docs/plan', title: 'Plan', content: 'restricted' }, admin.token)
  await call(app, 'PUT', '/api/page/access', { path: 'docs/plan', scope: 'page', members: [{ subjectType: 'user', subjectId: admin.user.id, role: 'full' }] }, admin.token)
  for (const room of ['docs/plan', 'Docs/plan', 'docs/Plan', ' docs/plan']) {
    expect([room, await closeCode(room)]).toEqual([room, 4403])
  }
  const editor = await edit(app, 'team/a', admin.token)
  expect(editor.text()).toBe('for the team')
}, 30_000)

// A shared session saves what is typed, half typed too, and a block is shown on other pages.
test('a page that offers a synced block is published by saving, not by shared editing', async () => {
  open.dir = mkdtempSync(join(tmpdir(), 'collab-routes-'))
  open.db = createDb(':memory:')
  const app = startServer()
  const { token } = (await call(app, 'POST', '/api/auth/register', { email: 'a@example.com', name: 'A', password: 'password' })).json
  const stored = async (path: string): Promise<string> => (await call(app, 'GET', `/api/page?path=${path}`, undefined, token)).json.page.content
  const block = '<!-- kw:synced v=1 id=abcd1234 -->\n\nCall 4120\n\n<!-- /kw:synced -->\n'

  // A page that has one has no session to join.
  await call(app, 'POST', '/api/pages', { path: 'docs/offering', title: 'Offering', content: block }, token)
  const { ticket } = (await call(app, 'POST', '/api/realtime/ticket', {}, token)).json
  const url = new URL(`/api/collab/${encodeURIComponent('docs/offering')}?ticket=${encodeURIComponent(ticket)}`, app.server!.url)
  const socket = new WebSocket(url.href.replace(/^http/, 'ws'))
  open.sockets.push(socket)
  expect(await new Promise<number>((resolve) => { socket.onclose = ({ code }) => resolve(code) })).toBe(4403)

  // A session in which one is made ends without saving it.
  await call(app, 'POST', '/api/pages', { path: 'docs/plain', title: 'Plain', content: 'text' }, token)
  const editor = await edit(app, 'docs/plain', token)
  editor.type(`\n\n${block}`)
  await eventually(() => editor.meta('stale') === true)
  expect(await stored('docs/plain')).toBe('text')

  // A block that was saved by hand is not written over by what a session still holds.
  await call(app, 'POST', '/api/pages', { path: 'docs/later', title: 'Later', content: 'text' }, token)
  const late = await edit(app, 'docs/later', token)
  expect((await call(app, 'PUT', '/api/page?path=docs/later', { content: block }, token)).status).toBe(200)
  late.type(' more')
  await eventually(() => late.meta('stale') === true)
  expect(await stored('docs/later')).toBe(block)
}, 30_000)
