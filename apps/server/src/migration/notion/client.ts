/**
 * Reads the Notion API: GET requests, and the two reads that Notion wants as
 * POST (search and the query of a data source). The version is fixed. The token
 * goes to `api.notion.com` only, and is in no message.
 * https://developers.notion.com/reference/intro
 */
import { MigrationSourceError } from '../errors.ts'
import type { MigrationHttp, MigrationResponse } from '../source-http.ts'

export const NOTION_API = 'https://api.notion.com/v1'
/** https://developers.notion.com/guides/get-started/upgrade-guide-2026-12-01 */
export const NOTION_VERSION = '2026-12-01'
const PAGE_SIZE = 100
const MAX_ANSWER = 16 * 1024 * 1024
/** Lists longer than this end. No request of this importer comes near it. */
const MAX_LIST_PAGES = 10_000

export type Json = Readonly<Record<string, unknown>>

export const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
export const jsonOf = (value: unknown): Json => (isJson(value) ? value : {})
export const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : [])
export const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '')

export const unknownAnswer = (): MigrationSourceError =>
  new MigrationSourceError('api-unknown', 'Notion answered in a way that this importer does not know. It may use another version of the API.')

const failure = (response: MigrationResponse): MigrationSourceError => {
  const { status } = response
  if (status === 401) return new MigrationSourceError('source-unauthorized', 'Notion did not accept the token.')
  if (status === 403) return new MigrationSourceError('source-forbidden', 'The connection of this token may not read this from Notion.')
  if (status === 404) return new MigrationSourceError('notion-not-found', 'Notion does not have this, or it is not shared with the connection of this token.')
  return new MigrationSourceError('source-answer', `Notion answered with status ${status}.`)
}

export interface ListResult {
  readonly results: readonly Json[]
  /** The whole answer of one page of the list. */
  readonly answer: Json
}

export interface NotionClient {
  /** The object at a path below the API, or null when Notion answers with one of the statuses in `missing`. */
  get(path: string, missing?: readonly number[], query?: Readonly<Record<string, string>>): Promise<Json | null>
  /** Every page of a list that is read with GET. Null when it starts with one of the statuses in `missing`. */
  list(path: string, query?: Readonly<Record<string, string>>, missing?: readonly number[]): Promise<ListResult[] | null>
  /** Every page of a list that is read with POST. */
  search(path: string, body: Json): Promise<ListResult[]>
}

const objectOf = (response: MigrationResponse): Json => {
  const value = response.json()
  if (!isJson(value)) throw unknownAnswer()
  return value
}

export const createNotionClient = (http: MigrationHttp, token: string): NotionClient => {
  const request = { headers: { authorization: `Bearer ${token}`, 'notion-version': NOTION_VERSION, accept: 'application/json' }, maxBytes: MAX_ANSWER }

  const addressOf = (path: string, query: Readonly<Record<string, string>>): string => {
    const url = new URL(`${NOTION_API}${path}`)
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
    return url.href
  }

  /** Follows `next_cursor` to the end of a list. */
  const pages = async (read: (cursor: string | null) => Promise<Json | null>): Promise<ListResult[] | null> => {
    const found: ListResult[] = []
    const seen = new Set<string>()
    for (let cursor: string | null = null, count = 0; count < MAX_LIST_PAGES; count += 1) {
      const answer: Json | null = await read(cursor)
      if (!answer) return cursor === null ? null : found
      if (!Array.isArray(answer.results)) throw unknownAnswer()
      found.push({ results: listOf(answer.results), answer })
      if (answer.has_more !== true) return found
      cursor = stringOf(answer.next_cursor)
      // A cursor that comes back would never end.
      if (!cursor || seen.has(cursor)) throw unknownAnswer()
      seen.add(cursor)
    }
    return found
  }

  const get = async (path: string, missing: readonly number[] = [], query: Readonly<Record<string, string>> = {}): Promise<Json | null> => {
    const response = await http.get(addressOf(path, query), request)
    if (missing.includes(response.status)) return null
    if (response.status !== 200) throw failure(response)
    return objectOf(response)
  }

  return {
    get,
    list: (path, query = {}, missing = []) =>
      pages((cursor) => get(path, missing, { ...query, page_size: String(PAGE_SIZE), ...(cursor ? { start_cursor: cursor } : {}) })),
    search: async (path, body) => (await pages(async (cursor) => {
      const response = await http.query(addressOf(path, {}), { ...body, page_size: PAGE_SIZE, ...(cursor ? { start_cursor: cursor } : {}) }, request)
      if (response.status !== 200) throw failure(response)
      return objectOf(response)
    })) ?? [],
  }
}
