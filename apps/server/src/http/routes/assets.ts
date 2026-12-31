import { t } from 'elysia'
import {
  type Principal,
  validationError,
} from '@kawaii-wiki/core'
import type { Services } from '../../services/index.ts'
import type { AssetStorage, AssetObject } from '../../storage/assets.ts'
import {
  ASSET_HARD_MAX_SIZE,
  thumbnailStorageName,
  validateAssetUpload,
  type AssetView,
} from '../../services/assets.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import { MIGRATION_OBJECT_PREFIX } from '../../migration/files.ts'
import { generateImageThumbnail } from '../../storage/thumbnails.ts'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import { contentDisposition } from '../content-disposition.ts'
import { HttpError, unwrap } from '../errors.ts'
import { requireHttpPermission } from '../permissions.ts'
import type { RequestIpServer } from '../rate-limit.ts'
import { assetSnapshot } from '../representations.ts'
import { FILE_SECURITY_POLICY, READER_FILE_SECURITY_POLICY } from '../security-policy.ts'
import { removeFile } from '../asset-files.ts'
import type { BaseApp } from '../base.ts'

const ASSET_RESPONSE_HEADER_ALLOWLIST = [
  'cache-control',
  'content-length',
  'content-type',
  'etag',
  'last-modified',
] as const

const assetResponse = (asset: AssetObject, filename?: string): Response => {
  const headers = new Headers()
  for (const header of ASSET_RESPONSE_HEADER_ALLOWLIST) {
    const value = asset.headers.get(header)
    if (value) headers.set(header, value)
  }
  headers.set('x-content-type-options', 'nosniff')
  headers.set('content-security-policy', FILE_SECURITY_POLICY)
  const contentType = headers.get('content-type') ?? ''
  // The address holds an ASCII form of the name; the header gives the one it was uploaded with.
  const disposition = contentType.startsWith('image/') ? 'inline' : 'attachment'
  headers.set('content-disposition', filename ? contentDisposition(disposition, filename) : disposition)
  return new Response(asset.body, { headers })
}

/** Not to be kept: whoever signs in next, here or behind the same cache, may be allowed to see the file. */
const noFile = (): Response => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })

const formatBytes = (bytes: number): string => {
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)}MB`
  if (bytes % 1024 === 0) return `${bytes / 1024}KB`
  return `${bytes}B`
}

const safeAssetRequestPath = (rawPath: string): string | null => {
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return null
  }
  if (!decoded || decoded.startsWith('/') || decoded.includes('\\') || decoded.includes('\0')) return null
  if (decoded.split('/').some((part) => part === '.' || part === '..' || part.length === 0)) return null
  return decoded
}

const pagedAssets = (assets: AssetView[], limit = 100, offset = 0) => {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1_000)
  const safeOffset = Math.max(Math.trunc(offset), 0)
  return { assets: assets.slice(safeOffset, safeOffset + safeLimit), total: assets.length, limit: safeLimit, offset: safeOffset }
}

export interface AssetRoutesContext {
  readonly logger: StructuredLogger
  readonly assetStorage: AssetStorage
  readonly assetPolicy: () => { readonly maxBytes: number }
  readonly requireAssetRead: (principal: Principal | null) => Promise<void>
  readonly enforceAssetUploadLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    principal: Principal | null,
  ) => void
  readonly enforceShareLimit: (kind: 'read', request: Request, server: RequestIpServer | null | undefined, principal: null) => void
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
}

export const createAssetRoutes = ({
  logger,
  assetStorage,
  assetPolicy,
  requireAssetRead,
  enforceAssetUploadLimit,
  enforceShareLimit,
  publishAutomation,
}: AssetRoutesContext) => {
  /** The bytes of a file that the reader may have, the small picture of it when that is asked for. */
  const fileResponse = async (storageName: string, filename: string | undefined, size: string | undefined): Promise<Response> => {
    const thumbnail = size === 'thumb' ? await assetStorage.get(thumbnailStorageName(storageName)) : null
    const asset = thumbnail ?? await assetStorage.get(storageName)
    return asset ? assetResponse(asset, filename) : noFile()
  }
  /** The bucket also holds what migration jobs have read but not yet published. */
  const requestedFile = (raw: string): string | null => {
    const storageName = safeAssetRequestPath(raw)
    return storageName?.startsWith(MIGRATION_OBJECT_PREFIX) ? null : storageName
  }
  const updateAssetMetadata = async (
    id: string,
    body: { filename?: string; folder?: string },
    principal: Principal | null,
    services: Services,
  ): Promise<{ asset: AssetView }> => {
    requireHttpPermission(principal, 'asset:write')
    if (body.filename === undefined && body.folder === undefined) {
      throw new HttpError(validationError('Filename or folder is required', 'asset'))
    }
    const asset = unwrap(await services.assets.update(id, body, principal))
    if (!asset) throw new HttpError(validationError('Asset not found', 'id'))
    audit(logger, 'asset.rename', {
      userId: principal?.id ?? null,
      assetId: asset.id,
      filename: asset.filename,
      folder: asset.folder,
    })
    await publishAutomation({
      type: 'asset.renamed',
      actorId: principal?.id ?? null,
      data: { asset: assetSnapshot(asset) },
    })
    return { asset }
  }

  return (app: BaseApp) =>
    app
      .get('/api/assets', async ({ query, services, principal }) => {
        await requireAssetRead(principal)
        return pagedAssets(unwrap(await services.assets.list(principal, query.folder, query.q)), query.limit, query.offset)
      }, { query: t.Object({ folder: t.Optional(t.String()), q: t.Optional(t.String()), limit: t.Optional(t.Numeric()), offset: t.Optional(t.Numeric()) }) })
      .get('/api/assets/folders', async ({ services, principal }) => {
        await requireAssetRead(principal)
        return { folders: unwrap(await services.assets.folders(principal)) }
      })
      .get('/api/assets/trash', async ({ query, services, principal }) => {
        return pagedAssets(unwrap(await services.assets.trash(principal)), query.limit, query.offset)
      }, { query: t.Object({ limit: t.Optional(t.Numeric()), offset: t.Optional(t.Numeric()) }) })
      .get(
        '/api/assets/usage',
        async ({ query, services, principal }) => {
          await requireAssetRead(principal)
          return { usage: unwrap(await services.assets.usage(principal, query.path)) }
        },
        { query: t.Object({ path: t.Optional(t.String()) }) },
      )
      .get('/api/assets/orphans', async ({ services, principal }) => {
        requireHttpPermission(principal, 'admin:access')
        return { assets: unwrap(await services.assets.orphans(principal)) }
      })
      .post(
        '/api/assets/orphans/delete',
        async ({ body, services, principal }) => {
          requireHttpPermission(principal, 'admin:access')
          const requestedIds = new Set(body.ids)
          const currentOrphans = unwrap(await services.assets.orphans(principal))
          const currentOrphanIds = new Set(currentOrphans.map((asset) => asset.id))
          const targets = currentOrphans.filter((asset) => requestedIds.has(asset.id))
          const removed: AssetView[] = []
          for (const asset of targets) {
            const removedAsset = unwrap(await services.assets.remove(asset.id, principal))
            if (!removedAsset) continue
            removed.push(removedAsset)
            await publishAutomation({
              type: 'asset.deleted',
              actorId: principal?.id ?? null,
              data: { asset: assetSnapshot(removedAsset) },
            })
          }
          const skipped = [...requestedIds].filter((id) => !currentOrphanIds.has(id)).length
          audit(logger, 'asset.orphans.delete', {
            userId: principal?.id ?? null,
            requested: requestedIds.size,
            deleted: removed.length,
            skipped,
          })
          return { assets: removed, skipped }
        },
        { body: t.Object({ ids: t.Array(t.String()) }) },
      )
      .post(
        '/api/assets',
        async ({ body, services, principal, request, server }) => {
          enforceAssetUploadLimit(request, server, principal)
          requireHttpPermission(principal, 'asset:write')
          const file = body.file
          const maxBytes = assetPolicy().maxBytes
          if (file.size > maxBytes) {
            throw new HttpError(validationError(`Asset must be ${formatBytes(maxBytes)} or smaller`, 'file'))
          }
          unwrap(await services.assets.folderFor(principal, body))
          const mime = unwrap(await validateAssetUpload(file))
          const id = crypto.randomUUID()
          const storageName = assetStorage.storageNameForUpload(id, file, mime)
          await assetStorage.put({ storageName, file, contentType: mime })
          const thumbnail = await generateImageThumbnail(file, mime)
          if (thumbnail) {
            await assetStorage.put({
              storageName: thumbnailStorageName(storageName),
              file: thumbnail,
              contentType: 'image/webp',
            })
          }
          const asset = unwrap(await services.assets.record({
            id,
            filename: file.name,
            storageName,
            folder: body.folder,
            path: body.path,
            mime,
            size: file.size,
            authorId: principal?.id ?? null,
          }, principal))
          audit(logger, 'asset.upload', {
            userId: principal?.id ?? null,
            assetId: asset.id,
            filename: asset.filename,
            folder: asset.folder,
            size: asset.size,
          })
          await publishAutomation({
            type: 'asset.uploaded',
            actorId: principal?.id ?? null,
            data: { asset: assetSnapshot(asset) },
          })
          return { id: asset.id, filename: asset.filename, folder: asset.folder, url: asset.url }
        },
        {
          body: t.Object({
            file: t.File({ maxSize: ASSET_HARD_MAX_SIZE }),
            folder: t.Optional(t.String()),
            /** The page that the file is for. Needed in a space that is not open to the site. */
            path: t.Optional(t.String()),
          }),
        },
      )
      .post(
        '/api/assets/:id/restore',
        async ({ params, services, principal }) => {
          const asset = unwrap(await services.assets.restore(params.id, principal))
          if (!asset) throw new HttpError(validationError('Asset not found in trash', 'id'))
          audit(logger, 'asset.restore', {
            userId: principal?.id ?? null,
            assetId: asset.id,
            filename: asset.filename,
            folder: asset.folder,
          })
          await publishAutomation({
            type: 'asset.restored',
            actorId: principal?.id ?? null,
            data: { asset: assetSnapshot(asset) },
          })
          return { asset }
        },
        { params: t.Object({ id: t.String() }) },
      )
      .delete(
        '/api/assets/:id/purge',
        async ({ params, services, principal }) => {
          const asset = unwrap(await services.assets.findDeletedById(params.id, principal))
          if (!asset) throw new HttpError(validationError('Asset not found in trash', 'id'))
          await removeFile(assetStorage, asset)
          const purged = unwrap(await services.assets.purge(params.id, principal)) ?? asset
          audit(logger, 'asset.purge', {
            userId: principal?.id ?? null,
            assetId: purged.id,
            filename: purged.filename,
            folder: purged.folder,
          })
          await publishAutomation({
            type: 'asset.purged',
            actorId: principal?.id ?? null,
            data: { asset: assetSnapshot(purged) },
          })
          return { asset: purged }
        },
        { params: t.Object({ id: t.String() }) },
      )
      .delete(
        '/api/assets/:id',
        async ({ params, services, principal }) => {
          requireHttpPermission(principal, 'asset:delete')
          const asset = unwrap(await services.assets.findById(params.id, principal))
          if (!asset) throw new HttpError(validationError('Asset not found', 'id'))
          const removed = unwrap(await services.assets.remove(params.id, principal)) ?? asset
          audit(logger, 'asset.delete', {
            userId: principal?.id ?? null,
            assetId: removed.id,
            filename: removed.filename,
            folder: removed.folder,
          })
          await publishAutomation({
            type: 'asset.deleted',
            actorId: principal?.id ?? null,
            data: { asset: assetSnapshot(removed) },
          })
          return { asset: removed }
        },
        { params: t.Object({ id: t.String() }) },
      )
      .put(
        '/api/assets/:id',
        async ({ params, body, principal, services }) => updateAssetMetadata(params.id, body, principal, services),
        {
          params: t.Object({ id: t.String() }),
          body: t.Object({
            filename: t.Optional(t.String({ minLength: 1 })),
            folder: t.Optional(t.String()),
          }),
        },
      )
      .patch(
        '/api/assets/:id',
        async ({ params, body, principal, services }) => updateAssetMetadata(params.id, body, principal, services),
        {
          params: t.Object({ id: t.String() }),
          body: t.Object({
            filename: t.Optional(t.String({ minLength: 1 })),
            folder: t.Optional(t.String()),
          }),
        },
      )
      .get('/assets/*', async ({ params, query, principal, services }) => {
        await requireAssetRead(principal)
        const storageName = requestedFile(params['*'])
        if (!storageName || !await services.assets.canOpen(principal, storageName)) return noFile()
        const stored = await services.assets.stored(principal, storageName)
        const response = await fileResponse(storageName, stored?.filename, query.size)
        if (principal) {
          // What one reader may open is not for the next one at this browser, nor for a shared cache.
          response.headers.set('cache-control', 'private, no-store')
          response.headers.set('cross-origin-resource-policy', 'same-origin')
          response.headers.set('content-security-policy', READER_FILE_SECURITY_POLICY)
        }
        return response
      }, { query: t.Object({ size: t.Optional(t.String()) }) })
      // The files of the pages that a public link opens, for readers who have nothing but the link.
      .get('/api/shared/:token/assets/*', async ({ params, query, services, request, server }) => {
        enforceShareLimit('read', request, server, null)
        const storageName = requestedFile(params['*'])
        const stored = storageName ? await services.assets.stored(null, storageName) : null
        const isShown = storageName && stored && !stored.withheld
          && await services.shares.opensFile(params.token, storageName, await services.assets.accessPaths(storageName))
        if (!isShown) return new Response('Not found', { status: 404 })
        const response = await fileResponse(storageName, stored.filename, query.size)
        response.headers.set('cache-control', 'private, no-store')
        response.headers.set('x-robots-tag', 'noindex')
        return response
      }, { params: t.Object({ token: t.String({ minLength: 16 }), '*': t.String() }), query: t.Object({ size: t.Optional(t.String()) }) })
}
