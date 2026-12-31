/** A wiki with accounts, and an MCP client, for tests over HTTP. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApiKeyScope } from '@kawaii-wiki/core'
import { createDb } from '../db/client.ts'
import type { Env } from '../env.ts'
import { MODERN_VERSION } from '../mcp/protocol.ts'
import type { LogEvent } from '../observability/logging.ts'
import { createApp, type App, type AppDeps } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

export type Json = Record<string, unknown>
export interface Account { readonly token: string; readonly id: string }
export interface IssuedKey { readonly id: string; readonly secret: string }

export const ALL_SCOPES: readonly ApiKeyScope[] = [
  'page:read', 'search:read', 'comment:read', 'asset:read', 'member:read', 'page:write', 'page:delete', 'comment:write',
]

const cleanups: (() => void)[] = []
export const closeWikis = (): void => { for (const cleanup of cleanups.splice(0)) cleanup() }

export const createWiki = (change: (env: Env) => Env = (env) => env, options: Partial<AppDeps> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'))
  const db = createDb(':memory:', { ftsTokenizer: 'unicode61' })
  const events: LogEvent[] = []
  const log = (event: LogEvent): void => { events.push(event) }
  const app: App = createApp({
    database: createSqliteDatabaseAdapter(db),
    env: change(testEnv(dir)),
    logger: { info: log, warn: log, error: log },
    ...options,
  })
  cleanups.push(() => {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const request = async (method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const response = await app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }))
    return { status: response.status, body: await response.json() as Json }
  }
  const must = async (method: string, path: string, token?: string, body?: unknown): Promise<Json> => {
    const answer = await request(method, path, token, body)
    if (answer.status !== 200) throw new Error(`${method} ${path}: ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body
  }

  return {
    app,
    db,
    events,
    request,
    must,
    /** The first account is the administrator. */
    async account(name: string): Promise<Account> {
      const { body } = await request('POST', '/api/auth/register', undefined, { email: `${name.replace(/\s+/g, '.')}@example.test`, name, password: 'password' })
      return { token: body.token as string, id: (body.user as Json).id as string }
    },
    async editor(admin: Account, name: string): Promise<Account> {
      const account = await this.account(name)
      await must('PUT', '/api/admin/users/role', admin.token, { userId: account.id, role: 'editor' })
      return account
    },
    async key({ token }: Account, scopes: readonly ApiKeyScope[] = ALL_SCOPES, expiresAt: number | null = null): Promise<IssuedKey> {
      const body = await must('POST', '/api/me/api-keys', token, { name: 'Test client', scopes, expiresAt })
      return { id: (body.apiKey as Json).id as string, secret: body.secret as string }
    },
    /** Forbid an action below a path for everyone with this role group. */
    async deny(admin: Account, action: string, pattern: string, group = 'editors'): Promise<void> {
      await must('POST', '/api/admin/page-rules', admin.token, {
        subjectType: 'group', subjectId: group, action, effect: 'deny', matcher: 'prefix', pattern,
      })
    },
  }
}
export type Wiki = ReturnType<typeof createWiki>

const encodeHeader = (value: string): string =>
  /^[\x21-\x7e]*$/.test(value) ? value : `=?base64?${Buffer.from(value).toString('base64')}?=`

export const modernRequest = (method: string, params: Json = {}, id: string | number = 1) => ({
  jsonrpc: '2.0',
  id,
  method,
  params: {
    ...params,
    _meta: {
      'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  },
})

export interface McpAnswer { readonly status: number; readonly headers: Headers; readonly body: Json | null }

export const post = async (
  { app }: Pick<Wiki, 'app'>,
  secret: string | null,
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<McpAnswer> => {
  const response = await app.handle(new Request('http://localhost/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(secret === null ? {} : { authorization: `Bearer ${secret}` }),
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  }))
  const text = await response.text()
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) as Json : null }
}

/** Send a request of the current revision with the headers that belong to it. */
export const rpc = (wiki: Pick<Wiki, 'app'>, secret: string, method: string, params: Json = {}, signal?: AbortSignal): Promise<McpAnswer> =>
  post(wiki, secret, modernRequest(method, params), {
    'mcp-protocol-version': MODERN_VERSION,
    'mcp-method': method,
    ...(typeof params.name === 'string' ? { 'mcp-name': encodeHeader(params.name) } : {}),
  }, signal)

export interface ToolAnswer { readonly status: number; readonly refusal: string | null; readonly data: Json; readonly content: Json[] }

export const callTool = async (wiki: Pick<Wiki, 'app'>, { secret }: IssuedKey, name: string, args: Json = {}): Promise<ToolAnswer> => {
  const { status, body } = await rpc(wiki, secret, 'tools/call', { name, arguments: args })
  if (status !== 200) return { status, refusal: ((body?.error ?? {}) as Json).message as string, data: {}, content: [] }
  const result = body?.result as Json
  const content = result.content as Json[]
  return { status, refusal: result.isError ? content[0]?.text as string : null, data: (result.structuredContent ?? {}) as Json, content }
}
