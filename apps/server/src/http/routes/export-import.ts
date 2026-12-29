import { t, type Static } from 'elysia'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import {
  cleanSpaceSettings,
  isPersonalPath,
  isPersonalSpaceKey,
  normalizeLinkPath,
  normalizePath,
  parseJsonStringArray,
  parsePageFile,
  redirectPageLinks,
  requirePermission,
  serializePageFile,
  spaceKeyOf,
  type Principal,
} from '@kawaii-wiki/core'
import { unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import { runPageWrite, type PageWriteEffectsInput } from '../page-write.ts'
import type { BaseApp } from '../base.ts'
import type { PageRecord } from '../../repositories/pages.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AssetView } from '../../services/assets.ts'
import type { Services } from '../../services/index.ts'
import { replaceMissingSpaceAdmins } from './spaces.ts'
import type { AssetStorage } from '../../storage/assets.ts'
import { OFFICIAL_DOCS_VERSION, officialDocumentationPages } from '../../official-docs.ts'

const htmlText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** HTTP headers are ASCII only, so other characters go in the encoded form that every browser prefers. */
const contentDisposition = (type: 'inline' | 'attachment', filename: string): string => {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${type}; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encoded}`
}

export interface ExportImportRoutesContext {
  readonly logger: StructuredLogger
  /** Names this wiki as the origin of its reviews in an export. */
  readonly publicOrigin: string
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
  readonly assetStorage: AssetStorage
  readonly consumeRealtimeTicket: (ticket: string | null | undefined) => Promise<Principal | null>
}

const importedPageSchema = t.Object({
  path: t.String(), title: t.String(), description: t.Optional(t.String()), icon: t.Optional(t.String()),
  coverUrl: t.Optional(t.String()), coverPosition: t.Optional(t.String()), content: t.String(), labels: t.String(),
  status: t.Optional(t.Union([t.Literal('draft'), t.Literal('in-review'), t.Literal('verified'), t.Literal('outdated')])),
  locale: t.Optional(t.String()), navOrder: t.Optional(t.Union([t.Number(), t.Null()])), pinned: t.Optional(t.Boolean()),
  reviews: t.Optional(t.Array(t.Unknown())),
})

const importedSpaceSchema = t.Object({
  key: t.String({ minLength: 1 }),
  name: t.String(),
  description: t.String(),
  icon: t.String(),
  type: t.Union([t.Literal('team'), t.Literal('personal')]),
  access: t.Union([t.Literal('site'), t.Literal('members')]),
  state: t.Union([t.Literal('active'), t.Literal('archived'), t.Literal('deleted')]),
  ownerId: t.Union([t.String(), t.Null()]),
  settings: t.Unknown(),
  position: t.Number(),
  members: t.Array(t.Object({
    subjectType: t.Union([t.Literal('everyone'), t.Literal('group'), t.Literal('user')]),
    subjectId: t.Union([t.String(), t.Null()]),
    role: t.Union([t.Literal('viewer'), t.Literal('editor'), t.Literal('full')]),
  })),
})

export const createExportImportRoutes = ({
  logger,
  publicOrigin,
  pageWriteEffects,
  assetStorage,
  consumeRealtimeTicket,
}: ExportImportRoutesContext) => {
  const manifestOf = async (services: Services, pages: readonly PageRecord[], assets: readonly AssetView[]) => {
    const reviews = await services.reviews.exportFor(pages, publicOrigin)
    return {
      manifestVersion: 1,
      exportedAt: new Date().toISOString(),
      pages: pages.map((page) => ({
        path: page.path,
        title: page.title,
        description: page.description,
        icon: page.icon,
        coverUrl: page.coverUrl,
        coverPosition: page.coverPosition,
        content: page.content,
        labels: page.labels,
        status: page.status,
        ownerId: page.ownerId,
        reviewAt: page.reviewAt,
        publishAt: page.publishAt,
        navOrder: page.navOrder,
        pinned: page.pinned,
        spaceKey: page.spaceKey,
        locale: page.locale,
        createdAt: page.createdAt,
        updatedAt: page.updatedAt,
        reviews: reviews.get(page.id) ?? [],
      })),
      assets: assets.map((asset) => ({ ...asset, archivePath: `assets/${asset.storageName}` })),
    }
  }

  const zipResponse = async (manifest: Awaited<ReturnType<typeof manifestOf>>, name: string): Promise<Response> => {
    const entries: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    }
    for (const page of manifest.pages) {
      entries[`content/${page.path}.md`] = strToU8(serializePageFile(page))
    }
    for (const asset of manifest.assets) {
      const object = await assetStorage.get(asset.storageName)
      if (!object?.body) continue
      entries[asset.archivePath] = new Uint8Array(await new Response(object.body, { headers: object.headers }).arrayBuffer())
    }
    return new Response(zipSync(entries, { level: 6 }), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${name}-${manifest.exportedAt.slice(0, 10)}.zip"`,
      },
    })
  }

  const importPages = async (
    services: Services,
    pages: ReadonlyArray<Static<typeof importedPageSchema>>,
    principal: Principal | null,
    conflictPolicy: 'upsert' | 'skip' = 'upsert',
  ): Promise<Array<{ path: string; ok: boolean; error?: string }>> => {
    const results: Array<{ path: string; ok: boolean; error?: string }> = []
    for (const source of pages) {
      try {
        const existing = await services.pages.getByPath(source.path)
        if (conflictPolicy === 'skip' && existing.ok) {
          results.push({ path: source.path, ok: true })
          continue
        }
        const result = unwrap(await services.pages.upsertFromFile(source.path, parsePageFile(source.content), {
          title: source.title,
          description: source.description,
          icon: source.icon,
          coverUrl: source.coverUrl,
          coverPosition: source.coverPosition,
          labels: parseJsonStringArray(source.labels),
          status: source.status,
          locale: source.locale,
          navOrder: source.navOrder,
          pinned: source.pinned,
        }, principal))
        await runPageWrite(pageWriteEffects, {
          action: result.created ? 'created' : 'updated', page: result.page, principal,
          auditAction: 'page.import_site', automationType: result.created ? 'page.created' : 'page.updated',
          automationData: { source: 'site-import' }, previous: result.previous ?? null,
        })
        await services.reviews.addImported(result.page, source.reviews ?? [], principal?.id ?? null)
        results.push({ path: result.page.path, ok: true })
      } catch (error) {
        results.push({ path: source.path, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  return (app: BaseApp) => app
    .get(
      '/api/export/page',
      async ({ query, services, principal }) => {
        const reader = principal ?? await consumeRealtimeTicket(query.ticket)
        const page = unwrap(await services.pageAccess.readExact(reader, query.path))
        const htmlFormat = query.format === 'html' || query.format === 'print'
        const filename = `${page.path.split('/').at(-1) || 'page'}.${htmlFormat ? 'html' : 'md'}`
        if (htmlFormat) {
          const printCss = query.format === 'print' ? `<style>
            @page{margin:18mm}body{font:16px/1.6 system-ui,sans-serif;max-width:75ch;margin:auto;color:#111}h1,h2,h3{break-after:avoid}pre,table,blockquote{break-inside:avoid}pre{white-space:pre-wrap;border:1px solid #ddd;padding:1rem}img{max-width:100%}a{color:inherit}header{border-bottom:1px solid #ddd;margin-bottom:2rem}footer{border-top:1px solid #ddd;margin-top:3rem;font-size:.8rem;color:#555}
          </style>` : ''
          const lang = [page.locale, services.settings.public().defaultLocale].find((locale) => locale && locale !== 'und')
          return new Response(`<!doctype html><html${lang ? ` lang="${htmlText(lang)}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${htmlText(page.title)}</title>${printCss}</head><body><header><h1>${htmlText(page.title)}</h1><p>/${htmlText(page.path)}</p></header>${page.renderedHtml}<footer>/${htmlText(page.path)}</footer></body></html>`, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'content-disposition': contentDisposition(query.format === 'print' ? 'inline' : 'attachment', filename),
            },
          })
        }
        return new Response(
          serializePageFile({
            title: page.title,
            description: page.description,
            icon: page.icon,
            coverUrl: page.coverUrl,
            coverPosition: page.coverPosition,
            content: page.content,
            status: page.status,
            publishAt: page.publishAt,
          }),
          {
            headers: {
              'content-type': 'text/markdown; charset=utf-8',
              'content-disposition': contentDisposition('attachment', filename),
            },
          },
        )
      },
      {
        query: t.Object({
          path: t.String(),
          format: t.Optional(t.Union([t.Literal('markdown'), t.Literal('html'), t.Literal('print')])),
          /** One-time ticket, for links that the browser opens without an authorization header. */
          ticket: t.Optional(t.String()),
        }),
      },
    )
    .get('/api/export/site', async ({ query, services, principal }) => {
      requireHttpPermission(principal, 'admin:access')
      const personal = query.personalSpaces === 'include'
      const pages = (await services.pages.allActive()).filter(({ path }) => personal || !isPersonalPath(path))
      const spaces = await services.spaces.backup({ personal })
      if (personal) {
        audit(logger, 'export.personal_spaces', {
          userId: principal?.id ?? null,
          owners: spaces.filter(({ type }) => type === 'personal').map(({ ownerId }) => ownerId),
        })
      }
      const manifest = {
        ...await manifestOf(services, pages, unwrap(await services.assets.backup(principal, { personal }))),
        spaces,
        personalSpaces: personal ? 'included' as const : 'left-out' as const,
      }
      return query.format === 'zip' ? await zipResponse(manifest, 'kawaii-wiki.ts') : manifest
    }, {
      query: t.Object({
        format: t.Optional(t.Union([t.Literal('json'), t.Literal('zip')])),
        /** Everything that people keep in their personal spaces. The audit log says who asked for it. */
        personalSpaces: t.Optional(t.Literal('include')),
      }),
    })
    .post('/api/import/site', async ({ body, services, principal }) => {
      requireHttpPermission(principal, 'admin:access')
      const known = new Set((await services.spaces.backup({ personal: true })).map(({ key }) => key))
      const backups = (body.spaces ?? []).filter(({ key }) => body.conflictPolicy !== 'skip' || !known.has(key))
      const spaces: Array<{ key: string; restored: boolean; skippedMembers: string[] }> = []
      for (const space of backups) {
        spaces.push({ key: space.key, ...await services.spaces.restoreBackup({ ...space, settings: cleanSpaceSettings(space.settings) }) })
      }
      const restored = new Set(spaces.filter((space) => space.restored).map(({ key }) => key))
      const writer = principal && await services.spaces.asRestorer(principal, [...restored].filter(isPersonalSpaceKey))
      const results = await importPages(services, body.pages, writer, body.conflictPolicy)
      for (const { key, state } of backups) {
        if (state !== 'active' && restored.has(key)) await services.spaces.restoreState(key, state)
      }
      await replaceMissingSpaceAdmins(services, logger, principal)
      if (spaces.length) {
        audit(logger, 'space.import', { userId: principal?.id ?? null, keys: spaces.map(({ key }) => key).filter((key) => !isPersonalSpaceKey(key)) })
      }
      return { results, spaces }
    }, {
      body: t.Object({
        conflictPolicy: t.Optional(t.Union([t.Literal('upsert'), t.Literal('skip')])),
        pages: t.Array(importedPageSchema),
        spaces: t.Optional(t.Array(importedSpaceSchema)),
      }),
    })
    .get('/api/spaces/:key/export', async ({ params, query, services, principal }) => {
      const space = unwrap(await services.spaces.get(principal, params.key))
      unwrap(requirePermission(principal, 'space:manage', { path: space.key }))
      const pages = await services.pageAccess.visible(principal, (await services.pages.allActive()).filter(({ path }) => spaceKeyOf(path) === space.key))
      const paths = new Set(pages.map(({ path }) => path))
      const assets = unwrap(await services.assets.usage(principal))
        .filter(({ pages: usedBy }) => usedBy.some(({ path }) => paths.has(path)))
        .map(({ asset }) => asset)
      audit(logger, 'space.export', { userId: principal?.id ?? null, path: space.key, pages: pages.length })
      const manifest = {
        ...await manifestOf(services, pages, assets),
        spaces: await services.spaces.backup({ personal: true }, [space.key]),
      }
      return query.format === 'zip' ? await zipResponse(manifest, 'space') : manifest
    }, {
      params: t.Object({ key: t.String({ minLength: 1 }) }),
      query: t.Object({ format: t.Optional(t.Union([t.Literal('json'), t.Literal('zip')])) }),
    })
    .post('/api/spaces/:key/import', async ({ params, body, services, principal }) => {
      const space = unwrap(await services.spaces.get(principal, params.key))
      unwrap(requirePermission(principal, 'space:manage', { path: space.key }))
      // Whatever space the pages come from, they go into this one, and so do the links between them.
      const newPaths = new Map(body.pages.map(({ path }) => {
        const from = normalizePath(path)
        return [normalizeLinkPath(from), [space.key, ...from.split('/').slice(1)].join('/')]
      }))
      const pages = body.pages.map((page) => ({
        ...page,
        path: newPaths.get(normalizeLinkPath(page.path)) ?? space.key,
        content: redirectPageLinks(page.content, (path) => newPaths.get(path)),
      }))
      const results = await importPages(services, pages, principal, body.conflictPolicy)
      audit(logger, 'space.import', { userId: principal?.id ?? null, path: space.key, pages: results.filter(({ ok }) => ok).length })
      return { results }
    }, {
      params: t.Object({ key: t.String({ minLength: 1 }) }),
      body: t.Object({
        conflictPolicy: t.Optional(t.Union([t.Literal('upsert'), t.Literal('skip')])),
        pages: t.Array(importedPageSchema),
      }),
    })
    .post('/api/import/official-docs', async ({ services, principal }) => {
      requireHttpPermission(principal, 'admin:access')
      const results: Array<{ path: string; created: boolean }> = []
      for (const source of officialDocumentationPages) {
        const result = unwrap(await services.pages.upsertFromFile(source.path, {
          title: source.title,
          description: source.description,
          content: source.content,
        }, {
          labels: source.labels,
          status: source.status,
          locale: source.locale,
          navOrder: source.navOrder,
          pinned: source.path === 'docs/home',
        }, principal))
        await runPageWrite(pageWriteEffects, {
          action: result.created ? 'created' : 'updated', page: result.page, principal,
          auditAction: 'page.import_official_docs', automationType: result.created ? 'page.created' : 'page.updated',
          automationData: { source: 'bundled-official-docs', version: OFFICIAL_DOCS_VERSION }, previous: result.previous ?? null,
        })
        results.push({ path: result.page.path, created: result.created })
      }
      return { version: OFFICIAL_DOCS_VERSION, results }
    })
    .post('/api/import/bulk', async ({ body, services, principal }) => {
      requireHttpPermission(principal, 'page:write')
      const sources: Array<{ name: string; content: string }> = []
      for (const file of body.files) {
        if (file.name.toLowerCase().endsWith('.zip')) {
          const entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
          for (const [name, bytes] of Object.entries(entries)) {
            if (name.toLowerCase().endsWith('.md') && !name.includes('__MACOSX/')) sources.push({ name, content: strFromU8(bytes) })
          }
        } else if (file.name.toLowerCase().endsWith('.md')) {
          sources.push({ name: file.name, content: await file.text() })
        }
      }
      const results: Array<{ file: string; path: string; ok: boolean; error?: string }> = []
      for (const source of sources) {
        const path = normalizePath(source.name.replace(/^content\//, '').replace(/\.md$/i, ''))
        try {
          const parsed = parsePageFile(source.content)
          const result = unwrap(await services.pages.upsertFromFile(path, parsed, {}, principal))
          await runPageWrite(pageWriteEffects, {
            action: result.created ? 'created' : 'updated', page: result.page, principal,
            auditAction: 'page.import_bulk', automationType: result.created ? 'page.created' : 'page.updated',
            automationData: { source: source.name }, previous: result.previous ?? null,
          })
          results.push({ file: source.name, path: result.page.path, ok: true })
        } catch (error) {
          results.push({ file: source.name, path, ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return { results }
    }, { body: t.Object({ files: t.Files() }) })
    .post(
      '/api/import/markdown',
      async ({ body, services, principal }) => {
        requireHttpPermission(principal, 'page:write', { path: body.path })
        const parsed = parsePageFile(body.content)
        const result = unwrap(await services.pages.upsertFromFile(body.path, parsed, {
          title: body.title,
          description: body.description,
          icon: body.icon,
          coverUrl: body.coverUrl,
          coverPosition: body.coverPosition,
          labels: body.labels,
          status: body.status,
          locale: body.locale,
          navOrder: body.navOrder,
          pinned: body.pinned,
        }, principal))
        const page = result.page
        return runPageWrite(pageWriteEffects, {
          action: result.created ? 'created' : 'updated',
          page,
          principal,
          auditAction: 'page.import_markdown',
          automationType: result.created ? 'page.created' : 'page.updated',
          automationData: { source: 'markdown-import' },
          previous: result.previous ?? null,
        })
      },
      {
        body: t.Object({
          path: t.String(),
          title: t.Optional(t.String()),
          description: t.Optional(t.String()),
          icon: t.Optional(t.String()),
          coverUrl: t.Optional(t.String()),
          coverPosition: t.Optional(t.String()),
          content: t.String(),
          labels: t.Optional(t.Array(t.String())),
          status: t.Optional(t.Union([
            t.Literal('draft'),
            t.Literal('in-review'),
            t.Literal('verified'),
            t.Literal('outdated'),
          ])),
          locale: t.Optional(t.Union([t.String(), t.Null()])),
          navOrder: t.Optional(t.Union([t.Number(), t.Null()])),
          pinned: t.Optional(t.Boolean()),
        }),
      },
    )
}
