/** The endpoint speaks revision 2026-07-28 of the protocol, and the two revisions before it. */
import { afterEach, describe, expect, test } from 'bun:test'
import {
  ALL_SCOPES, callTool, closeWikis, createWiki, modernRequest, post, rpc, type Json,
} from './mcp-test-support.ts'

const VERSION = '2026-07-28'
const SUPPORTED = ['2026-07-28', '2025-11-25', '2025-06-18']
const errorOf = (body: Json | null) => body?.error as Json
const resultOf = (body: Json | null) => body?.result as Json

afterEach(closeWikis)

const setUp = async (change?: Parameters<typeof createWiki>[0]) => {
  const wiki = createWiki(change)
  const admin = await wiki.account('admin')
  return { wiki, admin, key: await wiki.key(admin) }
}
const headersFor = (method: string, more: Record<string, string> = {}) =>
  ({ 'mcp-protocol-version': VERSION, 'mcp-method': method, ...more })

describe('revision 2026-07-28', () => {
  test('server/discover names versions, capabilities and the server', async () => {
    const { wiki, key } = await setUp()
    const { status, body, headers } = await rpc(wiki, key.secret, 'server/discover')
    expect(status).toBe(200)
    expect(headers.get('content-type')).toContain('application/json')
    expect(headers.get('mcp-session-id')).toBeNull()
    expect(body).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        resultType: 'complete', supportedVersions: SUPPORTED, capabilities: { tools: {} }, cacheScope: 'private',
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'kawaii-wiki.ts', version: expect.any(String) } },
      },
    })
    expect(resultOf(body).ttlMs).toBeGreaterThanOrEqual(0)
  })

  test('tools/list describes every tool completely and in the same order each time', async () => {
    const { wiki, key } = await setUp()
    const { body } = await rpc(wiki, key.secret, 'tools/list')
    expect(resultOf(body)).toMatchObject({ resultType: 'complete', cacheScope: 'private', ttlMs: expect.any(Number) })
    expect(resultOf((await rpc(wiki, key.secret, 'tools/list')).body)).toEqual(resultOf(body))

    const tools = resultOf(body).tools as Json[]
    expect(tools.map((tool) => tool.name)).toEqual([
      'get_current_user', 'list_spaces', 'list_pages', 'get_page', 'search', 'list_comments', 'list_attachments',
      'read_attachment', 'list_members', 'create_page', 'update_page', 'move_page', 'delete_page', 'add_comment',
    ])
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_.-]{1,128}$/)
      expect(tool.description).toBeString()
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
      const writes = ['create_page', 'update_page', 'move_page', 'delete_page', 'add_comment'].includes(tool.name as string)
      expect(tool.annotations).toMatchObject({ readOnlyHint: !writes, idempotentHint: true, openWorldHint: false })
      // Every change names its page and carries a key against doing it twice.
      if (writes) expect((tool.inputSchema as Json).required).toEqual(expect.arrayContaining(['path', 'idempotencyKey']))
    }
    const destructive = tools.filter((tool) => (tool.annotations as Json).destructiveHint).map((tool) => tool.name)
    expect(destructive).toEqual(['update_page', 'move_page', 'delete_page'])

    expect(errorOf((await rpc(wiki, key.secret, 'tools/list', { cursor: 'made-up' })).body).code).toBe(-32602)
  })

  test('tools/call answers with text and structured content, and with errors a model can act on', async () => {
    const { wiki, key } = await setUp()
    const { body } = await rpc(wiki, key.secret, 'tools/call', { name: 'get_current_user', arguments: {} })
    const result = resultOf(body)
    expect(result).toMatchObject({ resultType: 'complete', isError: false, structuredContent: { name: 'admin', role: 'admin' } })
    expect(JSON.parse((result.content as Json[])[0]!.text as string)).toEqual(result.structuredContent)

    const invalid = await rpc(wiki, key.secret, 'tools/call', { name: 'get_page', arguments: { path: 5 } })
    expect(resultOf(invalid.body)).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringContaining('/path') }] })
    const unknown = await rpc(wiki, key.secret, 'tools/call', { name: 'drop_database', arguments: {} })
    expect(unknown.status).toBe(400)
    expect(errorOf(unknown.body).code).toBe(-32602)
  })

  test('refuses requests whose headers and body disagree', async () => {
    const { wiki, key } = await setUp()
    const call = modernRequest('tools/call', { name: 'list_pages', arguments: {} })
    const cases: [Record<string, string>, number][] = [
      [{}, -32020],
      [headersFor('tools/call'), -32020],
      [headersFor('tools/list', { 'mcp-name': 'list_pages' }), -32020],
      [headersFor('tools/call', { 'mcp-name': 'get_current_user' }), -32020],
      [headersFor('tools/call', { 'mcp-name': 'list_pages', 'mcp-protocol-version': '2099-01-01' }), -32020],
    ]
    for (const [headers, code] of cases) {
      const { status, body } = await post(wiki, key.secret, call, headers)
      expect([status, errorOf(body).code]).toEqual([400, code])
      expect(body?.id).toBe(1)
    }
    expect((await post(wiki, key.secret, call, headersFor('tools/call', { 'mcp-name': 'list_pages' }))).status).toBe(200)
    const encoded = `=?base64?${Buffer.from('list_pages').toString('base64')}?=`
    expect((await post(wiki, key.secret, call, headersFor('tools/call', { 'mcp-name': encoded }))).status).toBe(200)
  })

  test('refuses missing metadata, unknown versions and unknown methods as the specification says', async () => {
    const { wiki, key } = await setUp()
    const bare = await post(wiki, key.secret, { jsonrpc: '2.0', id: 'a', method: 'tools/list' }, headersFor('tools/list'))
    expect([bare.status, errorOf(bare.body).code, bare.body?.id]).toEqual([400, -32602, 'a'])

    const future = modernRequest('tools/list')
    future.params._meta['io.modelcontextprotocol/protocolVersion'] = '2099-01-01'
    const unsupported = await post(wiki, key.secret, future, headersFor('tools/list', { 'mcp-protocol-version': '2099-01-01' }))
    expect(unsupported.status).toBe(400)
    expect(errorOf(unsupported.body)).toMatchObject({ code: -32022, data: { supported: SUPPORTED, requested: '2099-01-01' } })

    for (const method of ['resources/list', 'ping', 'initialize']) {
      const unknown = await rpc(wiki, key.secret, method)
      expect([unknown.status, errorOf(unknown.body).code]).toEqual([404, -32601])
    }
  })

  test('accepts notifications without an answer', async () => {
    const { wiki, key } = await setUp()
    const { id: _id, ...notification } = modernRequest('notifications/cancelled', { requestId: 1 })
    expect(await post(wiki, key.secret, notification, headersFor('notifications/cancelled'))).toMatchObject({ status: 202, body: null })
  })
})

describe('revisions with a handshake', () => {
  const initialize = (protocolVersion: string) =>
    ({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } } })

  test.each(['2025-11-25', '2025-06-18'])('%s works without a session', async (version) => {
    const { wiki, key } = await setUp()
    const started = await post(wiki, key.secret, initialize(version))
    expect(resultOf(started.body)).toMatchObject({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'kawaii-wiki.ts' } })
    expect(started.headers.get('mcp-session-id')).toBeNull()

    const headers = { 'mcp-protocol-version': version }
    const send = (method: string, params: Json = {}) => post(wiki, key.secret, { jsonrpc: '2.0', id: 2, method, params }, headers)
    expect((await post(wiki, key.secret, { jsonrpc: '2.0', method: 'notifications/initialized' }, headers)).status).toBe(202)
    expect(resultOf((await send('ping')).body)).toEqual({})
    expect(resultOf((await send('tools/list')).body).tools).toHaveLength(14)
    expect(resultOf((await send('tools/call', { name: 'get_current_user' })).body)).toMatchObject({ isError: false })
    expect(errorOf((await send('resources/list')).body).code).toBe(-32601)
  })

  test('an unknown version gets the newest one with a handshake', async () => {
    const { wiki, key } = await setUp()
    expect(resultOf((await post(wiki, key.secret, initialize('2024-11-05'))).body).protocolVersion).toBe('2025-11-25')
  })
})

describe('transport', () => {
  test('only POST is offered', async () => {
    const { wiki } = await setUp()
    for (const method of ['GET', 'DELETE']) {
      const response = await wiki.app.handle(new Request('http://localhost/api/mcp', { method }))
      expect([response.status, response.headers.get('allow')]).toEqual([405, 'POST'])
    }
  })

  test('refuses other sites, other content types, batches, broken JSON and oversized bodies', async () => {
    const { wiki, key } = await setUp()
    const good = modernRequest('tools/list')
    const headers = headersFor('tools/list')
    const statusOf = async (body: unknown, more: Record<string, string> = {}) =>
      (await post(wiki, key.secret, body, { ...headers, ...more })).status

    expect(await statusOf(good, { origin: 'http://localhost' })).toBe(200)
    expect(await statusOf(good, { origin: 'http://evil.example' })).toBe(403)
    expect(await statusOf(good, { origin: 'null' })).toBe(403)
    expect(await statusOf(good, { 'content-type': 'text/plain' })).toBe(415)
    expect(await statusOf([good])).toBe(400)
    expect(await statusOf({ ...good, id: null })).toBe(400)
    expect(errorOf((await post(wiki, key.secret, '{', headers)).body).code).toBe(-32700)
    expect(await statusOf({ ...good, padding: 'x'.repeat(2 * 1024 * 1024) })).toBe(413)
  })

  test('allows a site that the wiki trusts', async () => {
    const { wiki, key } = await setUp((env) => ({ ...env, cors: { origins: ['https://tools.example'] } }))
    const send = (origin: string) => post(wiki, key.secret, modernRequest('tools/list'), headersFor('tools/list', { origin }))
    expect((await send('https://tools.example')).status).toBe(200)
    expect((await send('https://evil.example')).status).toBe(403)
  })

  test('limits calls and changes per key', async () => {
    const { wiki, admin, key } = await setUp()
    const change = () => callTool(wiki, key, 'update_page', { path: 'none', expectedUpdatedAt: 1, idempotencyKey: crypto.randomUUID() })
    const changes = await Promise.all(Array.from({ length: 31 }, change))
    expect(changes.filter(({ status }) => status === 429)).toHaveLength(1)
    // Reading goes on until the limit of the key.
    const reads = await Promise.all(Array.from({ length: 90 }, () => rpc(wiki, key.secret, 'tools/list')))
    expect(reads.filter(({ status }) => status === 200)).toHaveLength(89)
    expect(reads.find(({ status }) => status === 429)?.headers.get('retry-after')).toBe('60')
    // Another key of the same person has its own allowance.
    expect((await rpc(wiki, (await wiki.key(admin)).secret, 'tools/list')).status).toBe(200)
  })

  test('a client that is gone changes nothing', async () => {
    const { wiki, admin, key } = await setUp()
    const gone = new AbortController()
    gone.abort()
    const args = { path: 'docs/late', title: 'Late', content: '', idempotencyKey: 'late-page-1' }
    await rpc(wiki, key.secret, 'tools/call', { name: 'create_page', arguments: args }, gone.signal)
    expect((await wiki.request('GET', '/api/page?path=docs/late', admin.token)).status).toBe(404)
    // The key was not used up, so the same call can be made again.
    expect(await callTool(wiki, key, 'create_page', args)).toMatchObject({ refusal: null, data: { replayed: false } })
  })

  test('the documented scopes are the ones a key can have', async () => {
    const { wiki, admin } = await setUp()
    const listed = (await wiki.must('GET', '/api/me/api-keys', admin.token)).apiKeys as Json[]
    expect(listed[0]?.scopes).toEqual([...ALL_SCOPES])
  })
})
