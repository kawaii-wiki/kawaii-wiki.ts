import { beforeEach, describe, expect, test, vi } from 'vitest'
import { Api, ApiClientError, setToken } from './api'

const eden = vi.hoisted(() => {
  let root: Record<string, unknown> = {}
  return {
    treaty: vi.fn(() => root),
    setRoot: (next: Record<string, unknown>) => {
      root = next
    },
  }
})

vi.mock('@elysia/eden', () => ({
  treaty: eden.treaty,
}))

const ok = <T>(data: T) => Promise.resolve({ data, error: null })

describe('Api client', () => {
  beforeEach(() => {
    setToken(null)
    eden.treaty.mockClear()
  })

  test('attaches the current bearer token to each fresh treaty client', async () => {
    const health = vi.fn(() => ok({ ok: true, name: 'ts-wiki', version: '0.0.0' }))
    eden.setRoot({ api: { health: { get: health } } })

    setToken('jwt-token')
    await Api.health()

    expect(eden.treaty).toHaveBeenCalledWith(expect.any(String), {
      headers: { authorization: 'Bearer jwt-token' },
      parseDate: false,
    })
    expect(health).toHaveBeenCalled()
  })

  test('sends the restrictions of a backup along, so that no restored page is open', async () => {
    const site = vi.fn(() => ok({ results: [], bases: [] }))
    const space = vi.fn(() => ok({ results: [], bases: [] }))
    eden.setRoot({ api: { import: { site: { post: site } }, spaces: () => ({ import: { post: space } }) } })
    const restrictions = [{ path: 'docs/a', scope: 'page' as const, members: [] }]

    await Api.importSite({ pages: [], restrictions })
    await Api.importSpace('docs', { pages: [], restrictions }, 'upsert')

    expect(site).toHaveBeenCalledWith({ pages: [], restrictions, conflictPolicy: 'upsert' })
    expect(space).toHaveBeenCalledWith({ pages: [], restrictions, conflictPolicy: 'upsert' })
  })

  test('keeps page delete query options in the second Eden argument', async () => {
    const deletePage = vi.fn(() => ok({ path: 'docs/a' }))
    eden.setRoot({ api: { page: { delete: deletePage } } })

    await Api.deletePage('docs/a')

    expect(deletePage).toHaveBeenCalledWith(null, { query: { path: 'docs/a' } })
  })

  test('builds representative query and body shapes', async () => {
    const popular = vi.fn(() => ok({ pages: [] }))
    const audit = vi.fn(() => ok({ events: [], total: 0, limit: 25, offset: 0 }))
    const recoveryCodes = vi.fn(() => ok({ recoveryCodes: ['ABCD-EFGH-JKLM'] }))
    eden.setRoot({
      api: {
        pages: { popular: { get: popular } },
        admin: { audit: { get: audit } },
        auth: { totp: { 'recovery-codes': { post: recoveryCodes } } },
      },
    })

    await Api.popularPages(7, 3)
    await Api.adminAudit({ action: 'page.', userId: 'u1', from: 10, to: 20, limit: 25 })
    await Api.totpRecoveryCodes('123456')

    expect(popular).toHaveBeenCalledWith({ query: { fields: 'summary', days: 7, limit: 3 } })
    expect(audit).toHaveBeenCalledWith({
      query: { action: 'page.', userId: 'u1', from: 10, to: 20, limit: 25 },
    })
    expect(recoveryCodes).toHaveBeenCalledWith({ code: '123456' })
  })

  test('lists every page of a large wiki, without their text', async () => {
    const paths = Array.from({ length: 2_300 }, (_, index) => `docs/${String(index).padStart(4, '0')}`)
    const get = vi.fn(({ query }: { query: { limit: number; offset: number } }) => {
      // Someone creates a page at the start while the list is loading.
      if (query.offset === 1_000) paths.unshift('docs/!new')
      return ok({
        pages: paths.slice(query.offset, query.offset + query.limit).map((path) => ({ path, title: path, labels: '["a"]' })),
        total: paths.length,
      })
    })
    eden.setRoot({ api: { pages: { get } } })

    const pages = await Api.listPages()

    expect(get.mock.calls.map(([{ query }]) => query)).toEqual([0, 1_000, 2_000].map((offset) => ({ fields: 'summary', limit: 1_000, offset })))
    expect(pages.map(({ path }) => path)).toEqual(paths.slice(1))
    expect(pages[0]!.labels).toEqual(['a'])
  })

  test('gives export links a one-time ticket, because the browser opens them without the sign-in', async () => {
    const post = vi.fn(() => ok({ ticket: 'once', expiresAt: 1 }))
    eden.setRoot({ api: { realtime: { ticket: { post } } } })

    expect(new URL(await Api.pageExportUrl('ガイド/a b', 'html')).searchParams.has('ticket')).toBe(false)
    expect(post).not.toHaveBeenCalled()

    setToken('jwt-token')
    const url = new URL(await Api.pageExportUrl('ガイド/a b', 'print'))
    expect(url.pathname).toBe('/api/export/page')
    expect(Object.fromEntries(url.searchParams)).toEqual({ path: 'ガイド/a b', format: 'print', lang: 'en', ticket: 'once' })
  })

  test('maps Eden error envelopes to ApiClientError', async () => {
    const deletePage = vi.fn(() => Promise.resolve({
      data: null,
      error: {
        status: 409,
        value: { error: { kind: 'conflict', message: 'Page changed', field: 'path' } },
      },
    }))
    eden.setRoot({ api: { page: { delete: deletePage } } })

    await expect(Api.deletePage('docs/a')).rejects.toMatchObject({
      name: 'ApiClientError',
      kind: 'conflict',
      status: 409,
      rawMessage: 'Page changed',
      field: 'path',
    } satisfies Partial<ApiClientError>)
  })
})
