/** A wiki with SAML, LDAP or SCIM configured, and ways to talk to it. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type DB } from '../db/client.ts'
import type { AuthEnv } from '../env.ts'
import { loadIdentityEnv } from '../services/identity/config.ts'
import type { LdapConnector } from '../services/identity/ldap-client.ts'
import { type App, createApp } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { testEnv } from './test-support.ts'

const opened: Array<{ db: DB; app: App; dir: string }> = []

export const closeWikis = (): void => {
  for (const { db, app, dir } of opened.splice(0)) {
    app.server?.stop(true)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

export interface Answer {
  readonly status: number
  readonly body: any
  readonly headers: Headers
  readonly text: string
}

export interface SendOptions {
  readonly token?: string
  readonly headers?: Record<string, string>
  /** An object is sent as JSON, a string as it is. */
  readonly body?: unknown
}

export interface WikiOptions {
  readonly ldapConnector?: LdapConnector
  readonly publicOrigin?: string
  readonly oidcProviders?: AuthEnv['oidcProviders']
}

export const startWiki = async (variables: Record<string, string>, { ldapConnector, publicOrigin = 'http://localhost', oidcProviders = [] }: WikiOptions = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'identity-http-'))
  mkdirSync(join(dir, 'web-dist'), { recursive: true })
  writeFileSync(join(dir, 'web-dist', 'index.html'), '<!doctype html><html><head><title>t</title></head><body></body></html>')
  const db = createDb(':memory:', { ftsTokenizer: 'unicode61' })
  const base = testEnv(dir)
  const identity = loadIdentityEnv(variables, oidcProviders.map(({ id }) => id), publicOrigin)
  const env = { ...base, auth: { ...base.auth, publicOrigin, oidcProviders, identity } }
  const logs: Array<Record<string, unknown>> = []
  const log = (entry: Record<string, unknown>): void => { logs.push(entry) }
  const database = createSqliteDatabaseAdapter(db)
  const app = createApp({ database, env, ldapConnector, logger: { info: log, warn: log, error: log } })
  opened.push({ db, app, dir })

  const send = async (method: string, path: string, { token, headers = {}, body }: SendOptions = {}): Promise<Answer> => {
    const json = body !== undefined && typeof body !== 'string'
    const response = await app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(json ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: json ? JSON.stringify(body) : body as string }),
    }))
    const text = await response.text()
    const isJson = response.headers.get('content-type')?.includes('json')
    return { status: response.status, body: isJson && text ? JSON.parse(text) : text, headers: response.headers, text }
  }

  const must = async (method: string, path: string, options: SendOptions = {}): Promise<any> => {
    const { status, body } = await send(method, path, options)
    if (status >= 300) throw new Error(`${method} ${path}: ${status} ${JSON.stringify(body)}`)
    return body
  }

  /** The first account is the administrator. */
  const register = async (name: string, email = `${name}@example.com`) => {
    const body = await must('POST', '/api/auth/register', { body: { email, name, password: 'password' } })
    return { id: body.user.id as string, token: body.token as string }
  }
  const admin = await register('admin')

  const users = async (): Promise<Array<{ id: string; email: string; name: string; role: string; groups: string[]; disabledAt: number | null }>> =>
    (await must('GET', '/api/admin/users', { token: admin.token })).users
  const userByEmail = async (email: string) => (await users()).find((user) => user.email === email)

  const page = (path: string) =>
    must('POST', '/api/pages', { token: admin.token, body: { path, title: path, content: `secret of ${path}`, status: 'verified' } })
  const restrict = (path: string, members: Array<{ subjectType: string; subjectId?: string; role: string }>) =>
    must('PUT', '/api/page/access', { token: admin.token, body: { path, scope: 'subtree', members } })
  const reads = async (token: string, path: string): Promise<number> =>
    (await send('GET', `/api/page?path=${encodeURIComponent(path)}`, { token })).status
  const audits = (action: string) => logs.filter((entry) => entry.type === 'audit' && entry.action === action)

  return { env, app, db, logs, send, must, register, admin, users, userByEmail, page, restrict, reads, audits }
}

export type Wiki = Awaited<ReturnType<typeof startWiki>>
