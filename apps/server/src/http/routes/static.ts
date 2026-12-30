import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Principal } from '@kawaii-wiki/core'
import type { Env } from '../../env.ts'
import type { Services } from '../../services/index.ts'
import type { Page } from '../../db/schema.ts'
import type { BaseApp } from '../base.ts'
import { shellSecurityPolicy } from '../security-policy.ts'

const xmlEscape = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

const absolutePageUrl = (origin: string, path: string): string =>
  `${origin.replace(/\/+$/, '')}/${path.split('/').map(encodeURIComponent).join('/')}`

interface SeoMeta {
  readonly title: string
  readonly description: string
  readonly url: string
  readonly siteName: string
  readonly image?: string | null
}

const firstImageSrc = (html: string): string | null => {
  const match = html.match(/<img\b[^>]*\bsrc=(?:"([^"]+)"|'([^']+)')/i)
  return match?.[1] ?? match?.[2] ?? null
}

const absoluteUrl = (origin: string, value: string): string => {
  try {
    return new URL(value, `${origin.replace(/\/+$/, '')}/`).toString()
  } catch {
    return value
  }
}

const seoForPage = (
  page: Page | null,
  origin: string,
  siteName: string,
  requestPath = '/',
  preferRequestUrl = false,
): SeoMeta => {
  const base = origin.replace(/\/+$/, '')
  const requestUrl = `${base}${requestPath.startsWith('/') ? requestPath : `/${requestPath}`}`
  const pageUrl = page && !preferRequestUrl ? absolutePageUrl(base, page.path) : requestUrl
  const pageTitle = page ? `${page.icon ? `${page.icon} ` : ''}${page.title}` : ''
  const title = page ? `${pageTitle} · ${siteName}` : siteName
  const description = page?.description?.trim() || siteName
  const image = page ? page.coverUrl || firstImageSrc(page.renderedHtml) : null
  return {
    title,
    description,
    url: pageUrl,
    siteName,
    image: image ? absoluteUrl(base, image) : null,
  }
}

const seoTags = (seo: SeoMeta): string => [
  `    <meta name="description" content="${xmlEscape(seo.description)}" />`,
  `    <meta property="og:site_name" content="${xmlEscape(seo.siteName)}" />`,
  `    <meta property="og:title" content="${xmlEscape(seo.title)}" />`,
  `    <meta property="og:description" content="${xmlEscape(seo.description)}" />`,
  `    <meta property="og:type" content="article" />`,
  `    <meta property="og:url" content="${xmlEscape(seo.url)}" />`,
  ...(seo.image ? [`    <meta property="og:image" content="${xmlEscape(seo.image)}" />`] : []),
  `    <meta name="twitter:card" content="${seo.image ? 'summary_large_image' : 'summary'}" />`,
  `    <meta name="twitter:title" content="${xmlEscape(seo.title)}" />`,
  `    <meta name="twitter:description" content="${xmlEscape(seo.description)}" />`,
  ...(seo.image ? [`    <meta name="twitter:image" content="${xmlEscape(seo.image)}" />`] : []),
].join('\n')

const injectSeoIntoHtml = (html: string, seo: SeoMeta): string => {
  const withTitle = /<title>.*?<\/title>/i.test(html)
    ? html.replace(/<title>.*?<\/title>/i, `<title>${xmlEscape(seo.title)}</title>`)
    : html
  return withTitle.replace('</head>', `${seoTags(seo)}\n  </head>`)
}

const pagePathForShellRequest = (pathname: string, homePath: string): string | null => {
  const raw = pathname === '/ui' ? '/' : pathname.startsWith('/ui/') ? pathname.slice('/ui'.length) : pathname
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  const trimmed = decoded.replace(/^\/+|\/+$/g, '')
  if (!trimmed) return homePath
  if (trimmed.startsWith('_') || trimmed.includes('\\') || trimmed.includes('\0')) return null
  return trimmed
}

/** The link of a `/_share/<token>` address, and the page below the shared one that it may name. */
const shareForShellRequest = (pathname: string): { token: string; pageId?: string } | null => {
  const match = /^(?:\/ui)?\/_share\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname)
  if (!match?.[1]) return null
  try {
    return { token: decodeURIComponent(match[1]), ...(match[2] ? { pageId: decodeURIComponent(match[2]) } : {}) }
  } catch {
    return null
  }
}

export interface StaticRoutesContext {
  readonly env: Env
  readonly services: Services
  readonly hasWebDist: boolean
  readonly webIndex: string
}

export const createStaticRoutes = ({
  env,
  services,
  hasWebDist,
  webIndex,
}: StaticRoutesContext) => {
  let webIndexHtmlCache: string | null = null
  const webIndexHtml = async (): Promise<string> => {
    webIndexHtmlCache ??= await Bun.file(webIndex).text()
    return webIndexHtmlCache
  }

  const shellResponse = async (pathname: string, principal: Principal | null): Promise<Response> => {
    const link = shareForShellRequest(pathname)
    const shared = link ? await services.shares.resolve(link.token, link.pageId) : null
    const pagePath = shared?.ok ? null : pagePathForShellRequest(pathname, services.settings.public().homePath)
    const resolved = pagePath ? await services.pageAccess.read(principal, pagePath) : null
    const page = shared?.ok ? shared.value.page : resolved?.ok ? resolved.value.page : null
    const seo = seoForPage(page, env.auth.publicOrigin, env.auth.siteName, pathname, Boolean(shared?.ok))
    // Whoever reads through a link gets the pictures through it as well.
    const image = link && seo.image?.replace('/assets/', `/api/shared/${encodeURIComponent(link.token)}/assets/`)
    // Search engines stay away from forms, and from public links unless somebody has asked for them.
    const isForm = /^(?:\/ui)?\/_form\//.test(pathname)
    const isHiddenFromSearch = isForm || (Boolean(link) && !(shared?.ok && shared.value.share.allowIndexing))
    const html = injectSeoIntoHtml(await webIndexHtml(), link ? { ...seo, image } : seo)
    const policy = shellSecurityPolicy(services.settings.public())
    return new Response(isHiddenFromSearch ? html.replace('</head>', '    <meta name="robots" content="noindex" />\n  </head>') : html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        ...(policy ? { 'content-security-policy': policy } : {}),
        ...(isHiddenFromSearch ? { 'x-robots-tag': 'noindex' } : {}),
      },
    })
  }

  return (app: BaseApp) =>
    app
      .get('/ui', async ({ principal }) => {
        if (!hasWebDist) return new Response('Not found', { status: 404 })
        return shellResponse('/ui', principal)
      })
      .get('/ui/*', async ({ params, principal }) => {
        if (!hasWebDist) return new Response('Not found', { status: 404 })
        const rel = params['*']
        if (!rel || rel === '/') return shellResponse('/ui', principal)
        if (rel.includes('..') || rel.includes('\\')) return new Response('Not found', { status: 404 })
        const file = join(env.webDistDir, rel)
        if (existsSync(file)) {
          return new Response(Bun.file(file), {
            headers: { 'x-content-type-options': 'nosniff' },
          })
        }
        if (rel.includes('.')) return new Response('Not found', { status: 404 })
        return shellResponse(`/ui/${rel}`, principal)
      })
      .get('*', async ({ request, principal }) => {
        if (!hasWebDist) return new Response('Not found', { status: 404 })
        const pathname = new URL(request.url).pathname
        if (['/api', '/assets', '/.well-known/'].some((prefix) => pathname.startsWith(prefix))) {
          return new Response('Not found', { status: 404 })
        }
        return shellResponse(pathname, principal)
      })
}
