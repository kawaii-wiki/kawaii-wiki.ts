/** Calls that nobody waits for any more, and calls that take too long. */
import { afterEach, expect, test } from 'bun:test'
import { createDb, type DB } from '../db/client.ts'
import type { PageCommands } from '../http/page-commands.ts'
import type { LogEvent } from '../observability/logging.ts'
import { createServices } from '../db/services.ts'
import type { RpcMessage } from './protocol.ts'
import { createMcpServer, type McpCaller } from './server.ts'

const databases: DB[] = []
afterEach(() => { for (const db of databases.splice(0)) db.$client.close() })

/** A server whose database never answers a page list. */
const setUp = (toolTimeoutMs?: number) => {
  const db = createDb(':memory:')
  databases.push(db)
  const services = createServices(db)
  const events: LogEvent[] = []
  const log = (event: LogEvent): void => { events.push(event) }
  const server = createMcpServer({
    services: { ...services, pages: { ...services.pages, list: () => new Promise(() => {}) } },
    assetStorage: { get: async () => null },
    logger: { info: log, warn: log, error: log },
    version: 'test',
    commandsFor: () => ({}) as PageCommands,
    toolTimeoutMs,
  })
  return { server, outcomes: () => events.map((event) => event.outcome) }
}

const caller = (keyId = 'key-1', signal = new AbortController().signal): McpCaller => ({
  key: { keyId, name: 'Test', expiresAt: null, scopes: ['page:read'], principal: { id: 'user', role: 'viewer' } },
  signal,
  allowWrite: () => true,
  allowComment: () => true,
})
const message = (era: RpcMessage['era'], method: string, params: RpcMessage['params'], id: RpcMessage['id'] = 7): RpcMessage => ({ id, method, params, era })
const listPages = (era: RpcMessage['era']) => message(era, 'tools/call', { name: 'list_pages', arguments: {} })
const textOf = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text

test('a call that takes too long is answered', async () => {
  const { server, outcomes } = setUp(20)
  const result = await server.handle(listPages('modern'), caller())
  expect(result).toMatchObject({ isError: true })
  expect(textOf(result)).toBe('The call took too long.')
  expect(outcomes()).toEqual(['timeout'])
})

test('closing the connection cancels a call of the current revision', async () => {
  const { server, outcomes } = setUp()
  const client = new AbortController()
  const call = server.handle(listPages('modern'), caller('key-1', client.signal))
  client.abort()
  expect(textOf(await call)).toBe('The call was cancelled.')
  expect(outcomes()).toEqual(['cancelled'])
})

test('older clients cancel with a message, and only their own calls', async () => {
  const { server, outcomes } = setUp()
  const client = new AbortController()
  let answered = false
  const call = server.handle(listPages('legacy'), caller('key-1', client.signal)).finally(() => { answered = true })
  const cancel = (keyId: string, requestId: number) =>
    server.handle(message('legacy', 'notifications/cancelled', { requestId }, null), caller(keyId))

  client.abort()
  await cancel('key-2', 7)
  await cancel('key-1', 8)
  await Bun.sleep(80)
  expect(answered).toBe(false)

  await cancel('key-1', 7)
  expect(textOf(await call)).toBe('The call was cancelled.')
  expect(outcomes()).toEqual(['cancelled'])
})
