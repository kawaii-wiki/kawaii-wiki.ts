/**
 * What the two REST adapters share: signing in, reading JSON, following the
 * pages of a list and saying where a read got to. They only send GET requests,
 * through the client of the platform, which keeps to the rate limit, repeats
 * requests after 429 and 5xx answers and stays out of private networks. No
 * message here carries an address or a credential.
 */
import { err, ok, validationError, type AppError, type Result } from '@kawaii-wiki/core'
import { MigrationSourceError } from '../errors.ts'
import type { MigrationHttp } from '../source-http.ts'

const MAX_ANSWER = 16 * 1024 * 1024
const MAX_LIST_PAGES = 100_000

/** How requests are signed: a user name with a password or API token, or a token on its own (PAT, OAuth). */
export type Auth =
  | { readonly kind: 'basic'; readonly user: string; readonly secret: string }
  | { readonly kind: 'bearer'; readonly token: string }

export const authorization = (auth: Auth): string =>
  auth.kind === 'basic' ? `Basic ${Buffer.from(`${auth.user}:${auth.secret}`).toString('base64')}` : `Bearer ${auth.token}`

export type Json = Readonly<Record<string, unknown>>

export const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
export const jsonOf = (value: unknown): Json => (isJson(value) ? value : {})
export const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : [])
export const textOr = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
export const numberOr = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** The address of the site without `/` at the end. Refuses what could carry a credential into reports. */
export const parseSiteUrl = (value: unknown): Result<string, AppError> => {
  const given = String(value ?? '').trim()
  const url = URL.canParse(given) ? new URL(given) : null
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    return err(validationError('Enter the address of Confluence, such as https://example.atlassian.net', 'baseUrl'))
  }
  return ok(`${url.origin}${url.pathname.replace(/\/+$/, '')}`)
}

/** Answers that say the API is going away. */
const DEPRECATION = ['deprecation', 'sunset']

export interface RestClient {
  /** The answer to a GET below the API, or null for one of the statuses in `missing`. */
  get(path: string, query?: Readonly<Record<string, string | readonly string[] | undefined>>, missing?: readonly number[]): Promise<Json | null>
  bytes(path: string, maxBytes: number): Promise<Uint8Array>
  /** For the few answers that are a list on their own; null for one of the statuses in `missing`. */
  list(path: string, missing?: readonly number[]): Promise<Json[] | null>
  /** An answer announced that what was asked for will be removed. */
  readonly deprecated: boolean
}

const failure = (status: number): MigrationSourceError => {
  if (status === 401) return new MigrationSourceError('source-unauthorized', 'The source did not accept the credentials.')
  if (status === 403) return new MigrationSourceError('source-forbidden', 'The account may not read this from the source.')
  if (status === 404) return new MigrationSourceError('source-not-found', 'The source does not have what was asked for. Check the address and the keys of the spaces.')
  if (status === 410) return new MigrationSourceError('api-removed', 'The source no longer has the API that this importer reads.')
  return new MigrationSourceError('source-answer', `The source answered with status ${status}.`)
}

export const createRestClient = (http: MigrationHttp, base: string, auth: Auth): RestClient => {
  const headers = { authorization: authorization(auth), accept: 'application/json' }
  let deprecated = false
  // Anything but a path could move the request, and with it the credential, to another host.
  const within = (path: string): string => {
    if (!path.startsWith('/')) throw unknownAnswer()
    return `${base}${path}`
  }
  return {
    get deprecated() {
      return deprecated
    },
    async get(path, query = {}, missing = []) {
      const url = new URL(within(path))
      for (const [name, value] of Object.entries(query)) {
        for (const part of value === undefined ? [] : typeof value === 'string' ? [value] : value) url.searchParams.append(name, part)
      }
      const response = await http.get(url.href, { headers, maxBytes: MAX_ANSWER })
      if (DEPRECATION.some((name) => response.headers.has(name))) deprecated = true
      if (missing.includes(response.status)) return null
      if (response.status !== 200) throw failure(response.status)
      const value = response.json()
      if (!isJson(value)) throw unknownAnswer()
      return value
    },
    async list(path, missing = []) {
      const response = await http.get(within(path), { headers, maxBytes: MAX_ANSWER })
      if (missing.includes(response.status)) return null
      if (response.status !== 200) throw failure(response.status)
      const value = response.json()
      if (!Array.isArray(value)) throw unknownAnswer()
      return listOf(value)
    },
    async bytes(path, maxBytes) {
      const response = await http.get(within(path), { headers: { authorization: headers.authorization }, maxBytes })
      if (response.status !== 200) throw failure(response.status)
      return response.bytes
    },
  }
}

export const unknownAnswer = (): MigrationSourceError =>
  new MigrationSourceError('api-unknown', 'The source answered in a way that this importer does not know. It may use another version of the API.')

export interface ListPage {
  readonly results: readonly Json[]
  /** What asked for this page; null for the first one. */
  readonly cursor: string | null
  /** The whole answer, for what stands beside the results. */
  readonly answer: Json
}

/** The cursor of the next page. The address around it is not followed: requests stay on the configured site. */
const nextCursor = (answer: Json): string | null => {
  const next = textOr(jsonOf(answer._links).next)
  if (!next) return null
  const cursor = URL.canParse(next, 'http://source.invalid') ? new URL(next, 'http://source.invalid').searchParams.get('cursor') : null
  if (!cursor) throw unknownAnswer()
  return cursor
}

/** The pages of a list with a cursor, from the page that `start` asks for. */
export async function* cursorPages(
  client: RestClient, path: string, query: Readonly<Record<string, string | readonly string[] | undefined>>, start: string | null = null,
): AsyncGenerator<ListPage> {
  let cursor = start
  for (let count = 0; count < MAX_LIST_PAGES; count += 1) {
    const answer = (await client.get(path, { ...query, ...(cursor ? { cursor } : {}) }))!
    if (!Array.isArray(answer.results)) throw unknownAnswer()
    yield { results: listOf(answer.results), cursor, answer }
    const next = nextCursor(answer)
    if (next === null) return
    // A source that gives the same cursor again would never end.
    if (next === cursor) throw unknownAnswer()
    cursor = next
  }
}

export const allResults = async (
  client: RestClient, path: string, query: Readonly<Record<string, string | readonly string[] | undefined>> = {}, max = 10_000,
): Promise<Json[]> => {
  const results: Json[] = []
  for await (const page of cursorPages(client, path, query)) {
    results.push(...page.results)
    if (results.length >= max) break
  }
  return results
}

/** The pages of a list by position, as Data Center pages most of its lists. */
export async function* offsetPages(
  client: RestClient, path: string, query: Readonly<Record<string, string | readonly string[] | undefined>>, size: number, start = 0,
): AsyncGenerator<ListPage> {
  let offset = start
  for (let count = 0; count < MAX_LIST_PAGES; count += 1) {
    const answer = (await client.get(path, { ...query, start: String(offset), limit: String(size) }))!
    if (!Array.isArray(answer.results)) throw unknownAnswer()
    const results = listOf(answer.results)
    yield { results, cursor: String(offset), answer }
    offset += results.length
    if (!results.length || !textOr(jsonOf(answer._links).next)) return
  }
}

/** Where a read got to: the list, the page of the list, and the last thing done on it. */
export interface ReadCursor {
  readonly list: number
  readonly page: string | null
  readonly last: string
}

export const encodeCursor = (cursor: ReadCursor): string => JSON.stringify(cursor)

export const decodeCursor = (cursor: string | null): ReadCursor => {
  if (!cursor) return { list: 0, page: null, last: '' }
  const value = jsonOf(JSON.parse(cursor))
  return { list: numberOr(value.list) ?? 0, page: textOr(value.page) ?? null, last: textOr(value.last) ?? '' }
}

/** What is left of a page of a list. If the last thing done is gone, all of it is read again; ids stay the same. */
export const after = <T extends Json>(results: readonly T[], last: string): readonly T[] => {
  const at = last ? results.findIndex((result) => textOr(result.id) === last) : -1
  return results.slice(at + 1)
}
