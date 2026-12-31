import { t, type Static } from 'elysia'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import {
  can,
  cleanSpaceSettings,
  DEFAULT_SPACE_SETTINGS,
  extractSyncedContent,
  forbidden,
  isPersonalPath,
  isPersonalSpaceKey,
  normalizeLinkPath,
  normalizePath,
  parseJsonStringArray,
  parsePageFile,
  redirectPageLinks,
  remapSyncedReferences,
  requirePermission,
  serializePageFile,
  spaceKeyOf,
  SYNCED_STATE_NOTES,
  type Principal,
} from '@kawaii-wiki/core'
import { contentDisposition } from '../content-disposition.ts'
import { unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import { runPageWrite, type PageWriteEffectsInput } from '../page-write.ts'
import type { BaseApp } from '../base.ts'
import { EXPORT_SECURITY_POLICY, EXPORT_STYLES } from '../security-policy.ts'
import type { PageRecord } from '../../repositories/pages.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AssetView } from '../../services/assets.ts'
import type { Services } from '../../services/index.ts'
import { replaceMissingSpaceAdmins } from './spaces.ts'
import type { AssetStorage } from '../../storage/assets.ts'
import { lockedAgainstRestore, type RestoredBase } from '../../services/base-backup.ts'
import { exportOrigins, importOrigins } from '../../migration/origin-transfer.ts'
import type { ContentOriginRepository } from '../../repositories/migrations.ts'
import { OFFICIAL_DOCS_VERSION, officialDocumentationPages } from '../../official-docs.ts'

const optionalText = t.Optional(t.Union([t.String(), t.Null()]))
const optionalNumber = t.Optional(t.Union([t.Number(), t.Null()]))

/** What a Markdown file says about the references it held. */
const syncedModeOf = (content: string, expanded: boolean): 'references' | 'expanded' | 'partly-expanded' => {
  if (!expanded) return 'references'
  return extractSyncedContent(content).uses.length ? 'partly-expanded' : 'expanded'
}

const htmlText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const SYNCED_EXPORT_NOTE = 'Synced blocks are written into this file as they were when it was exported.'
/** What the wiki itself writes about synced blocks into a file, for a person whose language is not English. */
const EXPORT_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  ja: {
    [SYNCED_EXPORT_NOTE]: '同期ブロックは、書き出した時点の内容が入っています。',
    [SYNCED_STATE_NOTES.unavailable]: 'この同期ブロックは表示できません。',
    [SYNCED_STATE_NOTES.cycle]: 'この同期ブロックは自分自身を含むため、ここでは繰り返して表示しません。',
    [SYNCED_STATE_NOTES.deep]: 'この同期ブロックは入れ子が深すぎるため、ここでは表示しません。',
    [SYNCED_STATE_NOTES.limit]: '同期ブロックが多すぎるため、これは表示しません。',
  },
}
/** The notes of places are the only paragraphs with this class in a page: what a page writes is escaped. */
const noteIn = (lang: string | undefined) => {
  const words = EXPORT_WORDS[lang?.split('-')[0] ?? ''] ?? {}
  return (text: string): string => words[text] ?? text
}

export interface ExportImportRoutesContext {
  readonly logger: StructuredLogger
  /** Names this wiki as the origin of its reviews in an export. */
  readonly publicOrigin: string
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
  readonly assetStorage: AssetStorage
  readonly consumeRealtimeTicket: (ticket: string | null | undefined) => Promise<Principal | null>
  /** Where pages were imported from. */
  readonly contentOrigins: ContentOriginRepository
}

const importedPageSchema = t.Object({
  id: t.Optional(t.String()), path: t.String(), title: t.String(), description: t.Optional(t.String()), icon: t.Optional(t.String()),
  coverUrl: t.Optional(t.String()), coverPosition: t.Optional(t.String()), content: t.String(), labels: t.String(),
  status: t.Optional(t.Union([t.Literal('draft'), t.Literal('in-review'), t.Literal('verified'), t.Literal('outdated')])),
  locale: t.Optional(t.String()), navOrder: t.Optional(t.Union([t.Number(), t.Null()])), pinned: t.Optional(t.Boolean()),
  ownerId: optionalText, reviewAt: optionalNumber, publishAt: optionalNumber,
  reviews: t.Optional(t.Array(t.Unknown())),
  comments: t.Optional(t.Array(t.Unknown())),
  origins: t.Optional(t.Array(t.Unknown())),
})

const importedBaseSchema = t.Object({
  id: t.String(), page: t.String(), name: t.String(), description: t.String(), createdAt: t.Number(),
  kind: t.Union([t.Literal('page'), t.Literal('inline')]), lifecycle: t.Union([t.Literal('active'), t.Literal('archived')]),
  properties: t.Array(t.Object({ id: t.String(), name: t.String(), type: t.String(), config: t.Unknown() })),
  views: t.Array(t.Object({ id: t.String(), name: t.String(), type: t.String(), config: t.Unknown(), page: t.Union([t.String(), t.Null()]) })),
  rows: t.Array(t.Object({ page: t.String(), values: t.Record(t.String(), t.Unknown()) })),
  locked: t.Optional(t.Boolean()),
  defaultTemplate: t.Optional(t.Union([t.String(), t.Null()])),
  templates: t.Optional(t.Array(t.Object({
    id: t.String(), name: t.String(), title: t.String(), content: t.String(), values: t.Record(t.String(), t.Unknown()),
  }))),
  automations: t.Optional(t.Array(t.Object({ id: t.String(), name: t.String(), enabled: t.Boolean(), config: t.Unknown() }))),
  rowLayout: t.Optional(t.Array(t.Object({ property: t.String(), hidden: t.Optional(t.Boolean()) }))),
})
const importedRestrictionSchema = t.Object({
  path: t.String(),
  scope: t.Union([t.Literal('page'), t.Literal('subtree')]),
  members: t.Array(t.Object({
    subjectType: t.Union([t.Literal('everyone'), t.Literal('group'), t.Literal('user')]),
    subjectId: t.Union([t.String(), t.Null()]),
    role: t.Union([t.Literal('viewer'), t.Literal('editor'), t.Literal('full')]),
  })),
})
type ImportedPage = Static<typeof importedPageSchema>
type ImportedBase = Static<typeof importedBaseSchema>
type BaseImportResult = { id: string; name: string; ok: boolean; error?: string } & Partial<RestoredBase>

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
  contentOrigins,
}: ExportImportRoutesContext) => {
  const manifestOf = async (
    services: Services, principal: Principal | null, pages: readonly PageRecord[], assets: readonly AssetView[], options?: { readonly wholeSite?: boolean },
  ) => {
    const reviews = await services.reviews.exportFor(pages, publicOrigin)
    const comments = await services.comments.exportAll()
    return {
      manifestVersion: 1,
      exportedAt: new Date().toISOString(),
      // An archive holds the references, not copies: a block comes along with the page it is written in.
      syncedBlocks: 'references' as const,
      pages: pages.map((page) => ({
        id: page.id,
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
        comments: comments.get(page.id) ?? [],
      })),
      assets: assets.map((asset) => ({ ...asset, archivePath: `assets/${asset.storageName}` })),
      bases: await services.baseBackup.export(principal, pages, options),
    }
  }

  const zipResponse = async (manifest: Awaited<ReturnType<typeof manifestOf>>, name: string): Promise<Response> => {
    const entries: Record<string, Uint8Array> = {
      'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    }
    for (const page of manifest.pages) {
      const syncedBlocks = extractSyncedContent(page.content).uses.length ? 'references' as const : undefined
      entries[`content/${page.path}.md`] = strToU8(serializePageFile({ ...page, syncedBlocks }))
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

  /**
   * A reference to a synced block names its page by id, and a page is a new one here unless it is
   * there already. So the ids are settled before the first page is written: `ids` gives the id here
   * for each id in the file, `fresh` the id to create the page at a path with.
   */
  const syncedPageIds = async (services: Services, pages: readonly ImportedPage[]) => {
    const ids = new Map<string, string>()
    const fresh = new Map<string, string>()
    if (!pages.some(({ content }) => extractSyncedContent(content).uses.length)) return { ids, fresh }
    for (const source of pages) {
      if (!source.id) continue
      const existing = await services.pages.findAny(source.path)
      const here = existing?.id ?? fresh.get(source.path) ?? crypto.randomUUID()
      ids.set(source.id, here)
      if (!existing) fresh.set(source.path, here)
    }
    return { ids, fresh }
  }

  const importPages = async (
    services: Services,
    pages: readonly ImportedPage[],
    principal: Principal | null,
    conflictPolicy: 'upsert' | 'skip' = 'upsert',
    onImported: (page: PageRecord, source: ImportedPage) => Promise<void> = async () => undefined,
  ): Promise<Array<{ path: string; ok: boolean; error?: string }>> => {
    const results: Array<{ path: string; ok: boolean; error?: string }> = []
    const owners = new Set<string>()
    for (const id of new Set(pages.map(({ ownerId }) => ownerId))) if (id && await services.users.findById(id)) owners.add(id)
    const synced = await syncedPageIds(services, pages)
    for (const source of pages) {
      try {
        const existing = await services.pages.getByPath(source.path)
        if (conflictPolicy === 'skip' && existing.ok) {
          results.push({ path: source.path, ok: true })
          continue
        }
        const file = parsePageFile(source.content)
        const content = remapSyncedReferences(file.content, (id) => synced.ids.get(id))
        const result = unwrap(await services.pages.upsertFromFile(source.path, { ...file, content }, {
          id: synced.fresh.get(source.path),
          title: source.title,
          description: source.description,
          icon: source.icon,
          coverUrl: source.coverUrl,
          coverPosition: source.coverPosition,
          labels: parseJsonStringArray(source.labels),
          status: source.status,
          // An owner from another server is nobody here.
          ownerId: source.ownerId && !owners.has(source.ownerId) ? undefined : source.ownerId,
          reviewAt: source.reviewAt,
          publishAt: source.publishAt,
          locale: source.locale,
          navOrder: source.navOrder,
          pinned: source.pinned,
        }, principal))
        await runPageWrite(pageWriteEffects, {
          action: result.created ? 'created' : 'updated', page: result.page, principal,
          auditAction: 'page.import_site', automationType: result.created ? 'page.created' : 'page.updated',
          automationData: { source: 'site-import' }, previous: result.previous ?? null, imported: true,
        })
        await services.reviews.addImported(result.page, source.reviews ?? [], principal?.id ?? null)
        await services.comments.importInto(result.page, source.comments ?? [], principal?.id ?? null)
        await onImported(result.page, source)
        results.push({ path: result.page.path, ok: true })
      } catch (error) {
        results.push({ path: source.path, ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return results
  }

  /** After the pages, because a Base belongs to one and its rows are pages. */
  const importBases = async (
    services: Services,
    { pages, bases = [] }: { readonly pages: readonly ImportedPage[]; readonly bases?: readonly ImportedBase[] },
    principal: Principal | null,
    conflictPolicy: 'upsert' | 'skip' | undefined,
    /** Which Bases may be restored, or `site` when the whole site is, which may change everything. */
    mayRestore: 'site' | ((base: ImportedBase) => Promise<boolean>),
  ): Promise<BaseImportResult[]> => {
    const paths = new Map(pages.flatMap(({ id, path }) => id ? [[id, path]] : []))
    const carried = new Set(pages.map(({ path }) => path))
    // What becomes of each Base is decided first: a relation is restored as the Bases on both its sides are.
    const plans: ('refused' | 'kept' | 'locked' | 'restore')[] = []
    for (const base of bases) {
      plans.push(mayRestore !== 'site' && !await mayRestore(base) ? 'refused'
        : conflictPolicy === 'skip' && await services.baseBackup.homeOf(base.id) !== null ? 'kept'
          // A locked Base stays as it is, so the others must be restored as beside one that the file does not hold.
          : mayRestore !== 'site' && await services.baseBackup.isLocked(base.id) ? 'locked' : 'restore')
    }
    const scope = {
      bases: bases.filter((_, index) => plans[index] === 'restore'), carries: (path: string) => carried.has(path), everything: mayRestore === 'site',
    }
    const results: BaseImportResult[] = []
    for (const [index, base] of bases.entries()) {
      const { id, name } = base
      if (plans[index] === 'refused') {
        results.push({ id, name, ok: false, error: forbidden('This Base belongs to a page that you cannot change here').message })
      } else if (plans[index] === 'kept') {
        results.push({ id, name, ok: true })
      } else if (plans[index] === 'locked') {
        results.push({ id, name, ok: false, error: lockedAgainstRestore().message })
      } else {
        const restored = await services.baseBackup.restore(principal, base, (oldId) => paths.get(oldId), scope)
        results.push({ id, name, ...(restored.ok ? { ok: true, ...restored.value } : { ok: false, error: restored.error.message }) })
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
        // What the file holds where the page shows a block of another place.
        const synced = extractSyncedContent(page.content).uses.length > 0
        const htmlFormat = query.format === 'html' || query.format === 'print'
        const filename = `${page.path.split('/').at(-1) || 'page'}.${htmlFormat ? 'html' : 'md'}`
        if (htmlFormat) {
          const styles = `<meta http-equiv="Content-Security-Policy" content="${EXPORT_SECURITY_POLICY}"><style>${EXPORT_STYLES}</style>`
          const printCss = query.format === 'print' ? `<style>
            @page{margin:18mm}body{font:16px/1.6 system-ui,sans-serif;max-width:75ch;margin:auto;color:#111}h1,h2,h3{break-after:avoid}pre,table,blockquote{break-inside:avoid}pre{white-space:pre-wrap;border:1px solid #ddd;padding:1rem}img{max-width:100%}a{color:inherit}header{border-bottom:1px solid #ddd;margin-bottom:2rem}footer{border-top:1px solid #ddd;margin-top:3rem;font-size:.8rem;color:#555}
          </style>` : ''
          const lang = [page.locale, services.settings.public().defaultLocale].find((locale) => locale && locale !== 'und')
          const say = noteIn(query.lang)
          const body = synced
            ? (await services.syncedBlocks.inline(reader, page.renderedHtml))
              .replace(/<p class="wiki-media-note">([^<]*)<\/p>/g, (_, text: string) => `<p class="wiki-media-note">${say(text)}</p>`)
            : page.renderedHtml
          const note = synced ? `<p>${say(SYNCED_EXPORT_NOTE)}</p>` : ''
          return new Response(`<!doctype html><html${lang ? ` lang="${htmlText(lang)}"` : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${htmlText(page.title)}</title>${styles}${printCss}</head><body><header><h1>${htmlText(page.title)}</h1><p>/${htmlText(page.path)}</p>${note}</header>${body}<footer>/${htmlText(page.path)}</footer></body></html>`, {
            headers: {
              ...(synced ? { 'x-synced-blocks': 'expanded' } : {}),
              'content-type': 'text/html; charset=utf-8',
              'content-disposition': contentDisposition(query.format === 'print' ? 'inline' : 'attachment', filename),
            },
          })
        }
        const content = synced && query.synced === 'expand' ? await services.syncedBlocks.writer(reader)(page.content) : page.content
        const mode = synced ? syncedModeOf(content, query.synced === 'expand') : undefined
        return new Response(
          serializePageFile({
            title: page.title,
            description: page.description,
            icon: page.icon,
            coverUrl: page.coverUrl,
            coverPosition: page.coverPosition,
            content,
            status: page.status,
            publishAt: page.publishAt,
            syncedBlocks: mode,
          }),
          {
            headers: {
              ...(mode ? { 'x-synced-blocks': mode } : {}),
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
          /** `expand` writes synced blocks into a Markdown file instead of the references to them. HTML always has them. */
          synced: t.Optional(t.Union([t.Literal('references'), t.Literal('expand')])),
          /** The language of the person who asks, for the words that the wiki adds to an HTML file. */
          lang: t.Optional(t.String({ maxLength: 35 })),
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
      const exported = await manifestOf(services, principal, pages, unwrap(await services.assets.backup(principal, { personal })), { wholeSite: true })
      const origins = await exportOrigins(contentOrigins, pages)
      const manifest = {
        ...exported,
        pages: exported.pages.map((page) => ({ ...page, origins: origins.get(page.id) ?? [] })),
        spaces,
        restrictions: await services.restrictions.backup((path) => personal || !isPersonalPath(path)),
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
        const settings = cleanSpaceSettings(space.settings, { ...DEFAULT_SPACE_SETTINGS, publicSharing: space.access === 'site' })
        spaces.push({ key: space.key, ...await services.spaces.restoreBackup({ ...space, settings }) })
      }
      const restored = new Set(spaces.filter((space) => space.restored).map(({ key }) => key))
      // Before the pages, so that none of them is open while they arrive.
      const restrictions = await services.restrictions.restoreBackup(body.restrictions ?? [], principal?.id ?? null)
      const writer = principal && await services.spaces.asRestorer(principal, [...restored].filter(isPersonalSpaceKey))
      // Not when a single space is imported: an origin decides which page the next import from its source changes.
      const results = await importPages(services, body.pages, writer, body.conflictPolicy, async (page, source) => {
        if (!source.origins?.length) return
        // An automation rule may have changed labels or the status by now.
        await importOrigins(contentOrigins, await services.pages.findById(page.id) ?? page, source.origins)
      })
      const bases = await importBases(services, body, writer, body.conflictPolicy, 'site')
      for (const { key, access } of backups) {
        if (access === 'members' && restored.has(key)) await services.assets.settleSpace(key)
      }
      for (const { key, state } of backups) {
        if (state !== 'active' && restored.has(key)) await services.spaces.restoreState(key, state)
      }
      await replaceMissingSpaceAdmins(services, logger, principal)
      if (spaces.length) {
        audit(logger, 'space.import', { userId: principal?.id ?? null, keys: spaces.map(({ key }) => key).filter((key) => !isPersonalSpaceKey(key)) })
      }
      return { results, spaces, bases, restrictions }
    }, {
      body: t.Object({
        conflictPolicy: t.Optional(t.Union([t.Literal('upsert'), t.Literal('skip')])),
        pages: t.Array(importedPageSchema),
        spaces: t.Optional(t.Array(importedSpaceSchema)),
        bases: t.Optional(t.Array(importedBaseSchema)),
        restrictions: t.Optional(t.Array(importedRestrictionSchema)),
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
      const exported = await manifestOf(services, principal, pages, assets)
      // Whoever manages the space takes along what they can read, and a rule can hide comments from them.
      const showsComments = await Promise.all(pages.map(({ path }) => services.pageAccess.canReadComments(principal, path)))
      const manifest = {
        ...exported,
        pages: exported.pages.map((page, index) => (showsComments[index] ? page : { ...page, comments: [] })),
        spaces: await services.spaces.backup({ personal: true }, [space.key]),
        restrictions: await services.restrictions.backup((path) => spaceKeyOf(path) === space.key),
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
      const newPathOf = (path: string): string => [space.key, ...normalizePath(path).split('/').slice(1)].join('/')
      const newPaths = new Map(body.pages.map(({ path }) => [normalizeLinkPath(normalizePath(path)), newPathOf(path)]))
      const pages = body.pages.map((page) => ({
        ...page,
        path: newPathOf(page.path),
        content: redirectPageLinks(page.content, (path) => newPaths.get(path)),
      }))
      const mayEdit = ({ page }: { readonly page: string }): boolean => can(principal, 'page:update', { path: page })
      const bases = (body.bases ?? []).map((base) => ({
        ...base,
        page: newPathOf(base.page),
        views: base.views.flatMap((view) => {
          const page = view.page === null ? null : newPathOf(view.page)
          return page === null || mayEdit({ page }) ? [{ ...view, page }] : []
        }),
        rows: base.rows.map((row) => ({ ...row, page: newPathOf(row.page) })).filter(mayEdit),
        ...(base.templates ? { templates: base.templates.map((template) => ({ ...template, content: redirectPageLinks(template.content, (path) => newPaths.get(path)) })) } : {}),
      }))
      // Before the pages, so that none of them is open while they arrive.
      const restrictions = await services.restrictions.restoreBackup(
        (body.restrictions ?? []).map((restriction) => ({ ...restriction, path: newPathOf(restriction.path) })),
        principal?.id ?? null,
      )
      const results = await importPages(services, pages, principal, body.conflictPolicy)
      const restored = await importBases(services, { pages, bases }, principal, body.conflictPolicy, async ({ id, page }) => {
        const home = await services.baseBackup.homeOf(id)
        return mayEdit({ page }) && (home === null || (spaceKeyOf(home) === space.key && mayEdit({ page: home })))
      })
      audit(logger, 'space.import', { userId: principal?.id ?? null, path: space.key, pages: results.filter(({ ok }) => ok).length })
      return { results, bases: restored, restrictions }
    }, {
      params: t.Object({ key: t.String({ minLength: 1 }) }),
      body: t.Object({
        conflictPolicy: t.Optional(t.Union([t.Literal('upsert'), t.Literal('skip')])),
        pages: t.Array(importedPageSchema),
        bases: t.Optional(t.Array(importedBaseSchema)),
        restrictions: t.Optional(t.Array(importedRestrictionSchema)),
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
          automationData: { source: 'bundled-official-docs', version: OFFICIAL_DOCS_VERSION }, previous: result.previous ?? null, imported: true,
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
            automationData: { source: source.name }, previous: result.previous ?? null, imported: true,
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
