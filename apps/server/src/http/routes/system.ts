import { createHash, timingSafeEqual } from 'node:crypto'
import { t } from 'elysia'
import type { Principal, PublicSettings } from '@kawaii-wiki/core'
import type { Env } from '../../env.ts'
import type { Services } from '../../services/index.ts'
import { APP_VERSION } from '../../version.ts'
import type { Metrics } from '../../observability/metrics.ts'
import type { PageSummary, RecentChange } from '../../services/pages.ts'
import type { BaseApp } from '../base.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import { unwrap } from '../errors.ts'

const FEED_CACHE_TTL_MS = 60_000

const xmlEscape = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

/** Compared as hashes, so that the time it takes says nothing about the secret or its length. */
const sameSecret = (given: string, expected: string): boolean => {
  const hash = (value: string): Buffer => createHash('sha256').update(value).digest()
  return timingSafeEqual(hash(given), hash(expected))
}

const atomDate = (ms: number): string => new Date(ms).toISOString()

const absolutePageUrl = (origin: string, path: string): string =>
  `${origin.replace(/\/+$/, '')}/${path.split('/').map(encodeURIComponent).join('/')}`

const atomFeedXml = ({
  changes,
  origin,
  siteName,
}: {
  readonly changes: RecentChange[]
  readonly origin: string
  readonly siteName: string
}): string => {
  const base = origin.replace(/\/+$/, '')
  const feedUrl = `${base}/feed.xml`
  const updated = atomDate(changes[0]?.createdAt ?? Date.now())
  const entries = changes.map((change) => {
    const pageUrl = absolutePageUrl(base, change.path)
    const title = `${change.title || change.path} ${change.action}`
    const summary = `${change.action} /${change.path}${change.authorName ? ` by ${change.authorName}` : ''}`
    return [
      '  <entry>',
      `    <title>${xmlEscape(title)}</title>`,
      `    <link href="${xmlEscape(pageUrl)}" />`,
      `    <id>${xmlEscape(`${pageUrl}#revision-${change.id}`)}</id>`,
      `    <updated>${atomDate(change.createdAt)}</updated>`,
      `    <author><name>${xmlEscape(change.authorName ?? siteName)}</name></author>`,
      `    <summary>${xmlEscape(summary)}</summary>`,
      '  </entry>',
    ].join('\n')
  }).join('\n')

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <title>${xmlEscape(`${siteName} recent changes`)}</title>`,
    `  <id>${xmlEscape(feedUrl)}</id>`,
    `  <link rel="self" href="${xmlEscape(feedUrl)}" />`,
    `  <link href="${xmlEscape(base)}" />`,
    `  <updated>${updated}</updated>`,
    `  <author><name>${xmlEscape(siteName)}</name></author>`,
    entries,
    '</feed>',
  ].filter(Boolean).join('\n')
}

const sitemapXml = (pages: PageSummary[], origin: string): string => {
  const base = origin.replace(/\/+$/, '')
  const urls = pages.map((page) => [
    '  <url>',
    `    <loc>${xmlEscape(absolutePageUrl(base, page.path))}</loc>`,
    `    <lastmod>${atomDate(page.updatedAt)}</lastmod>`,
    '  </url>',
  ].join('\n')).join('\n')
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    '</urlset>',
  ].filter(Boolean).join('\n')
}

const robotsTxt = (origin: string, privateWiki: boolean): string =>
  privateWiki
    ? 'User-agent: *\nDisallow: /\n'
    : `User-agent: *\nAllow: /\nSitemap: ${origin.replace(/\/+$/, '')}/sitemap.xml\n`

export interface SystemRoutesContext {
  readonly env: Env
  readonly services: Services
  readonly publicSettings: () => PublicSettings
  readonly feedCache: Map<string, { createdAt: number; xml: string }>
  readonly enforceUnfurlLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ) => void
  readonly metrics: Metrics
}

export const createSystemRoutes = ({
  env,
  services,
  publicSettings,
  feedCache,
  enforceUnfurlLimit,
  metrics,
}: SystemRoutesContext) => (app: BaseApp) => {
  const feedResponse = async (principal: Principal | null): Promise<Response> => {
    unwrap(await services.pageAccess.requireRead(principal))
    const cacheKey = principal ? `user:${principal.id}` : 'anonymous'
    const cached = feedCache.get(cacheKey)
    const now = Date.now()
    if (cached && now - cached.createdAt < FEED_CACHE_TTL_MS) {
      return new Response(cached.xml, {
        headers: {
          'content-type': 'application/atom+xml; charset=utf-8',
          'cache-control': `${principal ? 'private' : 'public'}, max-age=60`,
        },
      })
    }

    const changes = await services.pageAccess.recentChanges(principal, 50)
    const xml = atomFeedXml({
      changes,
      origin: env.auth.publicOrigin,
      siteName: env.auth.siteName,
    })
    feedCache.set(cacheKey, { createdAt: now, xml })
    return new Response(xml, {
      headers: {
        'content-type': 'application/atom+xml; charset=utf-8',
        'cache-control': `${principal ? 'private' : 'public'}, max-age=60`,
      },
    })
  }

  const sitemapResponse = async (): Promise<Response> => {
    if (publicSettings().privateWiki) return new Response('Not found', { status: 404 })
    const publicPages = await services.pageAccess.visible(null, await services.pages.list())
    return new Response(sitemapXml(publicPages, env.auth.publicOrigin), {
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': 'public, max-age=300',
      },
    })
  }

  const robotsResponse = (): Response =>
    new Response(robotsTxt(env.auth.publicOrigin, publicSettings().privateWiki), {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'public, max-age=300',
      },
    })

  return app
    .get('/api/health', async () => {
      await services.ping()
      return { ok: true as const, name: 'kawaii-wiki.ts', version: APP_VERSION }
    })
    .get('/api/metrics', ({ request }) => {
      const token = env.observability?.metricsToken
      if (!token) return new Response('Not found', { status: 404 })
      if (!sameSecret(request.headers.get('authorization') ?? '', `Bearer ${token}`)) {
        return new Response('Unauthorized', { status: 401, headers: { 'www-authenticate': 'Bearer' } })
      }
      return new Response(metrics.render({ version: APP_VERSION }), {
        headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' },
      })
    })
    .get('/api/settings/public', () => publicSettings())
    .get(
      '/api/unfurl',
      async ({ query, services, principal, request, server }) => {
        enforceUnfurlLimit(request, server, principal)
        return { preview: unwrap(await services.linkPreviews.unfurl(principal, query.url)) }
      },
      { query: t.Object({ url: t.String() }) },
    )
    .get(
      '/api/youtube/latest',
      async ({ query, services, principal }) => {
        unwrap(await services.pageAccess.requireRead(principal))
        return {
          channel: unwrap(await services.linkPreviews.youtubeLatest(principal, query.channelId, query.limit)),
        }
      },
      {
        query: t.Object({
          channelId: t.String(),
          limit: t.Optional(t.Numeric()),
        }),
      },
    )
    .get('/feed.xml', ({ principal }) => feedResponse(principal))
    .get('/sitemap.xml', () => sitemapResponse())
    .get('/robots.txt', () => robotsResponse())
}
