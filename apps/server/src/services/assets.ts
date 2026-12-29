/**
 * Asset service — records uploaded-file metadata. The bytes live behind the
 * configured asset storage boundary; this just tracks them.
 */
import { fileTypeFromBlob } from 'file-type'
import {
  type Action,
  type AppError,
  type Principal,
  type Result,
  can,
  canOnSite,
  err,
  forbidden,
  isHiddenBySpace,
  isPersonalPath,
  isPersonalSpaceKey,
  isReadOnlySpace,
  normalizePath,
  ok,
  requirePermission,
  spaceKeyOf,
  validationError,
} from '@kawaii-wiki/core'
import type { AssetRecord, AssetRepository } from '../repositories/assets.ts'
import type { AssetTextRepository } from '../repositories/asset-texts.ts'
import type { AuthzService } from './authz.ts'
import type { PageVisibility } from './page-access.ts'
import type { SearchIndexer } from './search.ts'
import { assetStorageNamesFromContent } from './asset-references.ts'

export const ASSET_MAX_SIZE = '25m' as const
export const ASSET_MAX_BYTES = 25 * 1024 * 1024
export const ASSET_HARD_MAX_SIZE = '100m' as const
export const ALLOWED_ASSET_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/zip',
  'application/x-zip-compressed',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
] as const

export type AllowedAssetMime = (typeof ALLOWED_ASSET_MIME_TYPES)[number]

const ASSET_EXTENSIONS: Record<AllowedAssetMime, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
  'application/zip': '.zip',
  'application/x-zip-compressed': '.zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.oasis.opendocument.text': '.odt',
  'application/vnd.oasis.opendocument.spreadsheet': '.ods',
  'application/vnd.oasis.opendocument.presentation': '.odp',
}

const normalizeAssetMime = (mime: string): string => mime.split(';', 1)[0]!.trim().toLowerCase()

const isAllowedAssetMime = (mime: string): mime is AllowedAssetMime =>
  ALLOWED_ASSET_MIME_TYPES.includes(mime as AllowedAssetMime)

export const assetExtensionForMime = (mime: string): string | null => {
  const normalized = normalizeAssetMime(mime)
  return isAllowedAssetMime(normalized) ? ASSET_EXTENSIONS[normalized] : null
}

const TEXT_ASSET_MIME_TYPES = new Set<AllowedAssetMime>([
  'text/plain',
  'text/markdown',
  'text/csv',
])

const ZIP_ASSET_MIME_TYPES = new Set<AllowedAssetMime>([
  'application/zip',
  'application/x-zip-compressed',
])

const fileBytes = async (file: File): Promise<Uint8Array> => new Uint8Array(await file.arrayBuffer())

const decodeUtf8 = (bytes: Uint8Array): string | null => {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

const validateTextAsset = async (file: File, mime: AllowedAssetMime): Promise<boolean> => {
  const text = decodeUtf8(await fileBytes(file))
  if (text === null) return false
  if (mime !== 'application/json') return true
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

const assetMimeMatches = (declared: AllowedAssetMime, detected: string): boolean =>
  declared === detected ||
  (ZIP_ASSET_MIME_TYPES.has(declared) && detected === 'application/zip')

export const validateAssetUpload = async (file: File): Promise<Result<AllowedAssetMime, AppError>> => {
  const declared = normalizeAssetMime(file.type)
  if (!isAllowedAssetMime(declared)) {
    return err(validationError('Unsupported asset type', 'file'))
  }

  if (TEXT_ASSET_MIME_TYPES.has(declared) || declared === 'application/json') {
    return (await validateTextAsset(file, declared))
      ? ok(declared)
      : err(validationError('Asset contents do not match the declared type', 'file'))
  }

  const detected = await fileTypeFromBlob(file).catch(() => undefined)
  if (!detected || !assetMimeMatches(declared, detected.mime)) {
    return err(validationError('Asset contents do not match the declared type', 'file'))
  }

  return ok(declared)
}

export const safeAssetFilename = (file: File, mime: string = file.type): string => {
  const stem =
    file.name
      .replace(/\.[^.]*$/, '')
      .replace(/[^\w.-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'upload'
  const extension = assetExtensionForMime(mime) ?? '.bin'
  return `${stem}${extension}`
}

export const safeAssetStorageName = (
  file: File,
  id: string = crypto.randomUUID(),
  mime: string = file.type,
): string =>
  `${id}-${safeAssetFilename(file, mime)}`

export const normalizeAssetFolder = (folder: string | null | undefined): string =>
  normalizePath((folder ?? '').replace(/\\/g, '/'))

export interface RecordAssetInput {
  readonly id?: string
  readonly filename: string
  readonly storageName: string
  readonly folder?: string | null
  readonly mime: string
  readonly size: number
  readonly authorId: string | null
  /** The page that the file is for. In a space that is not open to the site the file belongs to that space. */
  readonly path?: string
}

export interface UpdateAssetInput {
  readonly filename?: string
  readonly folder?: string | null
}

export interface AssetView {
  readonly id: string
  readonly filename: string
  readonly storageName: string
  readonly folder: string
  readonly mime: string
  readonly size: number
  readonly authorId: string | null
  readonly createdAt: number
  readonly deletedAt: number | null
  readonly url: string
  readonly thumbUrl: string | null
}

export interface AssetUsagePage {
  readonly path: string
  readonly title: string
}

export interface AssetUsageView {
  readonly asset: AssetView
  readonly pages: AssetUsagePage[]
}

export interface AssetService {
  /** Where a new file goes, when this person may add one there. */
  folderFor(principal: Principal | null, input: Pick<RecordAssetInput, 'folder' | 'path'>): Promise<Result<string, AppError>>
  record(input: RecordAssetInput, principal: Principal | null): Promise<Result<AssetView, AppError>>
  list(principal: Principal | null, folder?: string | null, query?: string | null): Promise<Result<AssetView[], AppError>>
  folders(principal: Principal | null): Promise<Result<string[], AppError>>
  trash(principal: Principal | null): Promise<Result<AssetView[], AppError>>
  usage(principal: Principal | null, path?: string): Promise<Result<AssetUsageView[], AppError>>
  orphans(principal: Principal | null): Promise<Result<AssetView[], AppError>>
  findById(id: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  /** Those of these assets that the principal would see in a listing: not one that only hidden pages use. */
  findVisible(ids: readonly string[], principal: Principal | null): Promise<AssetView[]>
  findDeletedById(id: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  accessPaths(storageName: string): Promise<string[]>
  /** Whether a file that no page uses belongs to a space that the reader must not learn about. */
  isHidden(principal: Principal | null, storageName: string): Promise<boolean>
  /**
   * Call after a page was written. Files that only the pages of a personal space
   * use belong to it, and one that a shared page uses does not.
   */
  settle(page: { readonly id: string; readonly path: string }): Promise<void>
  /** Forget the files that belong to a space and that no page elsewhere uses. Their bytes are left to the caller. */
  eraseSpace(key: string): Promise<AssetView[]>
  /** Every file for a backup of the site, those of personal spaces only on request. */
  backup(principal: Principal | null, include: { readonly personal: boolean }): Promise<Result<AssetView[], AppError>>
  /**
   * The name a stored file was uploaded with, and whether it is in the trash, where only those who
   * can bring it back can still look at it.
   */
  stored(principal: Principal | null, storageName: string): Promise<{ filename: string; withheld: boolean } | null>
  update(id: string, input: UpdateAssetInput, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  rename(id: string, filename: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  remove(id: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  restore(id: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
  purge(id: string, principal: Principal | null): Promise<Result<AssetView | null, AppError>>
}

export interface AssetServiceOptions {
  readonly urlForStorageName?: (storageName: string) => string
  readonly searchIndexer?: SearchIndexer
  /** Text that was read from assets, deleted together with them. */
  readonly texts?: Pick<AssetTextRepository, 'remove'>
  /** Page visibility for listings. Defaults to the principal's own path rules. */
  readonly canSeePage?: (principal: Principal | null, page: PageVisibility) => Promise<boolean>
  /** The spaces, for files that belong to one. */
  readonly authz?: Pick<AuthzService, 'hides' | 'policy'>
}

const encodeAssetPath = (storageName: string): string =>
  storageName.split('/').map(encodeURIComponent).join('/')

export const defaultAssetUrl = (storageName: string): string => `/assets/${encodeAssetPath(storageName)}`

export const isImageAssetMime = (mime: string): boolean => normalizeAssetMime(mime).startsWith('image/')

export const thumbnailStorageName = (storageName: string): string => {
  if (storageName.includes('/')) {
    const parts = storageName.split('/')
    parts[parts.length - 1] = 'thumb.webp'
    return parts.join('/')
  }
  return `${storageName.replace(/\.[^.]+$/, '')}.thumb.webp`
}

const toView = (asset: AssetRecord, urlForStorageName: (storageName: string) => string): AssetView => ({
  ...asset,
  url: urlForStorageName(asset.storageName),
  thumbUrl: isImageAssetMime(asset.mime) ? `${defaultAssetUrl(asset.storageName)}?size=thumb` : null,
})

export const createAssetService = (repository: AssetRepository, options: AssetServiceOptions = {}): AssetService => {
  const urlForStorageName = options.urlForStorageName ?? defaultAssetUrl
  const searchIndexer = options.searchIndexer
  const requireAssetPermission = (principal: Principal | null, action: Action, path?: string): Result<true, AppError> =>
    requirePermission(principal, action, path ? { path } : {})
  const matchesAssetQuery = (asset: AssetRecord, query?: string | null): boolean => {
    const needle = query?.trim().toLowerCase()
    if (!needle) return true
    return `${asset.filename} ${asset.folder} ${asset.mime} ${asset.storageName}`.toLowerCase().includes(needle)
  }
  const activeRecords = async (folder?: string | null, query?: string | null): Promise<AssetRecord[]> => {
    const normalizedFolder = folder === undefined ? undefined : normalizeAssetFolder(folder)
    return (await repository.listActive(normalizedFolder)).filter((asset) => matchesAssetQuery(asset, query))
  }
  const deletedRecords = () => repository.listDeleted()
  const findActive = (id: string) => repository.findActive(id)
  const findDeleted = (id: string) => repository.findDeleted(id)
  const canSeePage = options.canSeePage
    ?? (async (principal: Principal | null, page: PageVisibility) => can(principal, 'page:read', { path: page.path }))
  const hides = options.authz?.hides ?? (async (principal: Principal | null, path: string) => isHiddenBySpace(principal, path))
  /** The folder of a file starts with the key of the space that it belongs to. */
  const isInHiddenSpace = async (principal: Principal | null, asset: AssetRecord): Promise<boolean> =>
    asset.folder !== '' && await hides(principal, asset.folder)
  const mayManageUnused = async (principal: Principal | null, asset: AssetRecord): Promise<boolean> =>
    !await isInHiddenSpace(principal, asset)
    && (canOnSite(principal, 'asset:write') || (principal !== null && asset.authorId === principal.id) || can(principal, 'space:manage', { path: asset.folder }))
  /** Deleted files are for administrators, except those of a personal space. */
  const mayManageDeleted = (principal: Principal | null, asset: AssetRecord): boolean =>
    isPersonalPath(asset.folder) ? can(principal, 'space:manage', { path: asset.folder }) : can(principal, 'admin:access')
  /**
   * Assets the principal may list, with the pages that use them. An asset used
   * only by hidden pages is hidden too, and an asset that no page uses yet is
   * only listed for people who can manage assets.
   */
  const visibleUsage = async (principal: Principal | null, records: readonly AssetRecord[]): Promise<AssetUsageView[]> => {
    const activePages = await repository.listActivePages()
    const seen = await Promise.all(activePages.map((page) => canSeePage(principal, page)))
    const visibleById = new Map(activePages.filter((_, index) => seen[index]).map((page) => [page.id, page]))
    const pageIdsByAsset = new Map<string, string[]>()
    for (const { assetId, pageId } of await repository.listReferences(activePages.map((page) => page.id))) {
      pageIdsByAsset.set(assetId, [...(pageIdsByAsset.get(assetId) ?? []), pageId])
    }
    const unused = records.filter((asset) => !pageIdsByAsset.has(asset.id))
    const manageable = await Promise.all(unused.map((asset) => mayManageUnused(principal, asset)))
    const listedUnused = new Set(unused.filter((_, index) => manageable[index]))
    // The folder can name a space that the reader is not in, when a page elsewhere uses the file too.
    const inHiddenSpace = new Set((await Promise.all(records.map(async (asset) => await isInHiddenSpace(principal, asset) ? [asset] : []))).flat())

    return records.flatMap((asset) => {
      const pageIds = pageIdsByAsset.get(asset.id) ?? []
      const usedBy = pageIds.flatMap((id) => {
        const page = visibleById.get(id)
        return page ? [{ path: page.path, title: page.title }] : []
      })
      const listed = pageIds.length ? usedBy.length > 0 : listedUnused.has(asset)
      const shown = inHiddenSpace.has(asset) ? { ...asset, folder: '' } : asset
      return listed ? [{ asset: toView(shown, urlForStorageName), pages: usedBy }] : []
    })
  }
  const attachExistingPages = async (asset: AssetRecord): Promise<void> => {
    const matchingPages = (await repository.listActivePages())
      .filter((page) => assetStorageNamesFromContent(page.content).includes(asset.storageName))
    await repository.insertReferences(matchingPages.map((page) => page.id), asset.id)
  }
  const refreshPagesForAsset = async (...records: AssetRecord[]): Promise<void> => {
    const ids = new Set((await Promise.all(records.map((asset) => repository.listAffectedPageIds(asset.id)))).flat())
    for (const id of ids) await searchIndexer?.indexPageById(id)
  }
  /** An asset that this person may change. One that only hidden pages use does not exist for them. */
  const findChangeable = async (principal: Principal | null, id: string, action: Action): Promise<Result<AssetRecord | null, AppError>> => {
    const allowed = requireAssetPermission(principal, action)
    if (!allowed.ok) return allowed
    const asset = await findActive(id)
    if (!asset) return ok(null)
    const paths = await repository.listAccessPaths(asset.storageName)
    const hidden = await Promise.all((paths.length ? paths : [asset.folder].filter(Boolean)).map((path) => hides(principal, path)))
    if (hidden.length && hidden.every(Boolean)) return ok(null)
    const policy = await options.authz?.policy()
    if (paths.some((path) => isReadOnlySpace(path, policy))) return err(forbidden('A page of an archived space uses this file'))
    const isOwn = principal !== null && asset.authorId === principal.id
    const isInOwnPages = paths.length > 0 && paths.every((path) => can(principal, action, { path }))
    return canOnSite(principal, action) || isOwn || isInOwnPages ? ok(asset) : err(forbidden())
  }
  const folderFor: AssetService['folderFor'] = async (principal, input) => {
    const folder = normalizeAssetFolder(input.folder)
    const spaces = (await options.authz?.policy())?.spaces
    const isSpace = (path: string): boolean => isPersonalPath(path) || Boolean(spaces?.has(spaceKeyOf(path)))
    const place = normalizePath(input.path ?? '') || (isSpace(folder) ? folder : '')
    const allowed = requireAssetPermission(principal, 'asset:write', place)
    if (!allowed.ok) return place && await hides(principal, place) ? err(validationError('Unknown folder', 'folder')) : allowed
    const key = spaceKeyOf(place)
    const isClosed = isPersonalSpaceKey(key) || spaces?.get(key)?.access === 'members'
    return ok(isClosed && spaceKeyOf(folder) !== key ? [key, folder].filter(Boolean).join('/') : folder)
  }
  return {
    folderFor,
    async record(input, principal) {
      const folder = await folderFor(principal, input)
      if (!folder.ok) return folder
      const asset: AssetRecord = {
        id: input.id ?? crypto.randomUUID(),
        filename: input.filename,
        storageName: input.storageName,
        folder: folder.value,
        mime: input.mime,
        size: input.size,
        authorId: input.authorId,
        createdAt: Date.now(),
        deletedAt: null,
      }
      await repository.insert(asset)
      await attachExistingPages(asset)
      await refreshPagesForAsset(asset)
      return ok(toView(asset, urlForStorageName))
    },
    async list(principal, folder, query) {
      const allowed = requireAssetPermission(principal, 'asset:read')
      if (!allowed.ok) return allowed
      return ok((await visibleUsage(principal, await activeRecords(folder, query))).map((entry) => entry.asset))
    },
    async folders(principal) {
      const allowed = requireAssetPermission(principal, 'asset:read')
      if (!allowed.ok) return allowed
      const visible = await visibleUsage(principal, await activeRecords())
      return ok([...new Set(visible.map((entry) => entry.asset.folder).filter(Boolean))].sort())
    },
    async trash(principal) {
      const deleted = (await deletedRecords()).filter((asset) => mayManageDeleted(principal, asset))
      const allowed = requireAssetPermission(principal, 'admin:access')
      return allowed.ok || deleted.length ? ok(deleted.map((asset) => toView(asset, urlForStorageName))) : allowed
    },
    async usage(principal, path) {
      const allowed = requireAssetPermission(principal, 'asset:read')
      if (!allowed.ok) return allowed
      const targetPath = path ? normalizePath(path) : null
      if (targetPath) {
        const pageAllowed = requireAssetPermission(principal, 'page:read', targetPath)
        if (!pageAllowed.ok) return pageAllowed
      }

      const usage = await visibleUsage(principal, await activeRecords())
      return ok(targetPath
        ? usage.map((entry) => ({ ...entry, pages: entry.pages.filter((page) => page.path === targetPath) }))
        : usage)
    },
    async orphans(principal) {
      const allowed = requireAssetPermission(principal, 'asset:read')
      if (!allowed.ok) return allowed
      // Counts every page, also hidden ones: a page the caller cannot read still needs its assets.
      const pageIds = (await repository.listActivePages()).map((page) => page.id)
      const used = new Set((await repository.listReferences(pageIds)).map((reference) => reference.assetId))
      const unused = (await activeRecords()).filter((asset) => !used.has(asset.id))
      const manageable = await Promise.all(unused.map((asset) => mayManageUnused(principal, asset)))
      return ok(unused.filter((_, index) => manageable[index]).map((asset) => toView(asset, urlForStorageName)))
    },
    async findById(id, principal) {
      const allowed = requireAssetPermission(principal, 'asset:read')
      if (!allowed.ok) return allowed
      const asset = await findActive(id)
      return ok(asset && (await visibleUsage(principal, [asset])).length ? toView(asset, urlForStorageName) : null)
    },
    async findVisible(ids, principal) {
      if (!ids.length || !can(principal, 'asset:read')) return []
      const wanted = new Set(ids)
      const records = (await repository.listActive()).filter((asset) => wanted.has(asset.id))
      const uses = await repository.listPagesOfAssets(records.map((asset) => asset.id))
      const pages = new Map(uses.map(({ page }) => [page.id, page]))
      const seen = new Set((await Promise.all([...pages.values()].map(async (page) => await canSeePage(principal, page) ? page.id : null))))
      const managesAssets = can(principal, 'asset:write')
      return records.filter((asset) => {
        const own = uses.filter((use) => use.assetId === asset.id)
        return own.length ? own.some((use) => seen.has(use.page.id)) : managesAssets
      }).map((asset) => toView(asset, urlForStorageName))
    },
    async findDeletedById(id, principal) {
      const asset = await findDeleted(id)
      if (asset && mayManageDeleted(principal, asset)) return ok(toView(asset, urlForStorageName))
      const allowed = requireAssetPermission(principal, 'admin:access')
      return allowed.ok ? ok(null) : allowed
    },
    async stored(principal, storageName) {
      const asset = await repository.findByStorageName(storageName)
      return asset ? { filename: asset.filename, withheld: asset.deletedAt !== null && !mayManageDeleted(principal, asset) } : null
    },
    async accessPaths(storageName) {
      return await repository.listAccessPaths(storageName)
    },
    async isHidden(principal, storageName) {
      const asset = await repository.findByStorageName(storageName)
      return Boolean(asset) && await isInHiddenSpace(principal, asset!)
    },
    async settle(page) {
      const key = spaceKeyOf(page.path)
      for (const { assetId } of await repository.listReferences([page.id])) {
        const asset = await findActive(assetId)
        if (!asset || spaceKeyOf(asset.folder) === key) continue
        if (isPersonalPath(asset.folder) && !isPersonalSpaceKey(key)) {
          await repository.update(assetId, { folder: asset.folder.split('/').slice(1).join('/') })
        } else if (isPersonalSpaceKey(key) && (await repository.listAccessPaths(asset.storageName)).every((path) => spaceKeyOf(path) === key)) {
          const folder = isPersonalPath(asset.folder) ? asset.folder.split('/').slice(1).join('/') : asset.folder
          await repository.update(assetId, { folder: [key, folder].filter(Boolean).join('/') })
        }
      }
    },
    async eraseSpace(key) {
      const erased: AssetView[] = []
      for (const asset of [...await repository.listActive(), ...await repository.listDeleted()]) {
        if (spaceKeyOf(asset.folder) !== key) continue
        if ((await repository.listAccessPaths(asset.storageName)).some((path) => spaceKeyOf(path) !== key)) continue
        await repository.delete(asset.id)
        await options.texts?.remove(asset.id)
        erased.push(toView(asset, urlForStorageName))
      }
      return erased
    },
    async backup(principal, { personal }) {
      const allowed = requireAssetPermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      return ok((await activeRecords())
        .filter((asset) => personal || !isPersonalPath(asset.folder))
        .map((asset) => toView(asset, urlForStorageName)))
    },
    async update(id, input, principal) {
      const found = await findChangeable(principal, id, 'asset:write')
      if (!found.ok || !found.value) return found.ok ? ok(null) : found
      const asset = found.value
      const patch: { filename?: string; folder?: string } = {}
      if (input.filename !== undefined) {
        const clean = input.filename.trim()
        if (!clean) return err(validationError('Filename is required', 'filename'))
        patch.filename = clean
      }
      if (input.folder !== undefined) {
        patch.folder = normalizeAssetFolder(input.folder)
        if (patch.folder && await hides(principal, patch.folder)) return err(validationError('Unknown folder', 'folder'))
        if (isPersonalPath(asset.folder) && spaceKeyOf(patch.folder) !== spaceKeyOf(asset.folder)) {
          patch.folder = [spaceKeyOf(asset.folder), patch.folder].filter(Boolean).join('/')
        }
      }
      if (Object.keys(patch).length === 0) return ok(toView(asset, urlForStorageName))
      await repository.update(id, patch)
      const updated = { ...asset, ...patch }
      await refreshPagesForAsset(asset, updated)
      return ok(toView(updated, urlForStorageName))
    },
    async rename(id, filename, principal) {
      return await this.update(id, { filename }, principal)
    },
    async remove(id, principal) {
      const found = await findChangeable(principal, id, 'asset:delete')
      if (!found.ok || !found.value) return found.ok ? ok(null) : found
      const asset = found.value
      const deletedAt = Date.now()
      await repository.update(id, { deletedAt })
      await refreshPagesForAsset(asset)
      return ok(toView({ ...asset, deletedAt }, urlForStorageName))
    },
    async restore(id, principal) {
      const asset = await findDeleted(id)
      if (!asset || !mayManageDeleted(principal, asset)) {
        const allowed = requireAssetPermission(principal, 'admin:access')
        return allowed.ok ? ok(null) : allowed
      }
      await repository.update(id, { deletedAt: null })
      await attachExistingPages(asset)
      await refreshPagesForAsset({ ...asset, deletedAt: null })
      return ok(toView({ ...asset, deletedAt: null }, urlForStorageName))
    },
    async purge(id, principal) {
      const asset = await findDeleted(id)
      if (!asset || !mayManageDeleted(principal, asset)) {
        const allowed = requireAssetPermission(principal, 'admin:access')
        return allowed.ok ? ok(null) : allowed
      }
      await repository.delete(id)
      await options.texts?.remove(id)
      await refreshPagesForAsset({ ...asset, deletedAt: null })
      return ok(toView(asset, urlForStorageName))
    },
  }
}
