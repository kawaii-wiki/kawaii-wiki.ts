/**
 * The wiki, as far as a migration job needs it. Everything is written through
 * the services that the web client uses, so that revisions, links, search,
 * reviews and webhooks work for imported pages like for any other.
 */
import type { AppError, PageInput, Principal, Result } from '@kawaii-wiki/core'
import { can } from '@kawaii-wiki/core'
import type { PageWriteEffects } from '../http/page-write.ts'
import { pageAutomation, removedPagePayload } from '../http/page-write.ts'
import { assetSnapshot } from '../http/representations.ts'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { thumbnailStorageName, type AssetView } from '../services/assets.ts'
import type { Services } from '../services/index.ts'
import type { UpdatePagePatch } from '../services/pages.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import type { AssetStorage } from '../storage/assets.ts'
import { generateImageThumbnail } from '../storage/thumbnails.ts'

export interface PageAnnouncement {
  readonly action: 'created' | 'updated' | 'deleted'
  readonly path: string
  /** For a deleted page as it was before, or null when that is no longer known. */
  readonly page: PageRecord | null
  readonly jobId: string
  /** Always the same for the same change, so that a webhook gets it once. */
  readonly eventId: string
  readonly repeated: boolean
}

export interface NewAsset {
  readonly id: string
  readonly filename: string
  readonly storageName: string
  readonly folder: string
  readonly mime: string
  readonly bytes: Uint8Array
}

export interface MigrationTarget {
  /** The permissions that this person has now. Null when they may not import any more. */
  principalFor(actorId: string | null): Promise<Principal | null>
  pageById(id: string): Promise<PageRecord | undefined>
  /** In any lifecycle state. */
  pageByPath(path: string): Promise<PageRecord | undefined>
  createPage(id: string, input: PageInput, principal: Principal): Promise<Result<PageRecord, AppError>>
  /** Only while the page is as it was passed in. */
  updatePage(page: PageRecord, patch: UpdatePagePatch, principal: Principal): Promise<Result<PageRecord, AppError>>
  /** Deletes the page for good, only while it is as it was passed in. */
  deletePage(page: PageRecord, principal: Principal): Promise<Result<unknown, AppError>>
  /** Audit entry, notifications, git mirror and webhooks. */
  announcePage(announcement: PageAnnouncement, principal: Principal): Promise<void>
  addReviews(page: PageRecord, reviews: readonly unknown[], principal: Principal): Promise<void>

  assetMaxBytes(): number
  assetById(id: string): Promise<AssetView | null>
  trashedAssetById(id: string): Promise<AssetView | null>
  isAssetUsed(storageName: string): Promise<boolean>
  storageNameFor(id: string, filename: string, mime: string): string
  assetUrl(storageName: string): string
  createAsset(asset: NewAsset, principal: Principal): Promise<Result<AssetView, AppError>>
  /** Moves the file to the trash. */
  trashAsset(id: string, principal: Principal): Promise<Result<AssetView | null, AppError>>
  announceAsset(action: 'uploaded' | 'deleted', asset: AssetView, jobId: string, eventId: string, repeated: boolean, principal: Principal): Promise<void>
}

export interface MigrationTargetDeps {
  readonly services: Services
  readonly assetStorage: AssetStorage
  readonly logger: StructuredLogger
  readonly pageWriteEffects: PageWriteEffects
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly principalForActor: (actorId: string) => Promise<Principal | null>
}

/** Only used to look things up. Changes are made with the permissions of the person who started the job. */
const READER: Principal = { id: 'migration', role: 'admin' }
const AUDIT_ACTIONS = { created: 'page.import_migration', updated: 'page.import_migration', deleted: 'page.withdraw_migration' } as const
const DETAILS = { source: 'migration' } as const

export const createMigrationTarget = ({
  services, assetStorage, logger, pageWriteEffects, publishAutomation, principalForActor,
}: MigrationTargetDeps): MigrationTarget => {
  const fileOf = ({ bytes, filename, mime }: Pick<NewAsset, 'bytes' | 'filename' | 'mime'>): File =>
    new File([Uint8Array.from(bytes)], filename, { type: mime })

  return {
    async principalFor(actorId) {
      const principal = actorId ? await principalForActor(actorId) : null
      return principal && can(principal, 'admin:access') ? principal : null
    },
    pageById: (id) => services.pages.findById(id),
    pageByPath: (path) => services.pages.findAny(path),
    createPage: (id, input, principal) => services.pages.create(input, principal, id),
    updatePage: (page, patch, principal) => services.pages.update(page.path, { ...patch, expectedUpdatedAt: page.updatedAt }, principal),
    deletePage: (page, principal) => services.pages.purge(page.path, principal, page.updatedAt),

    async announcePage({ action, path, page, jobId, eventId, repeated }, principal) {
      const details = { ...DETAILS, migrationId: jobId }
      const automation = action === 'deleted' || !page
        ? { type: 'page.deleted', actorId: principal.id, data: { path, ...removedPagePayload(page), ...details } }
        : pageAutomation(`page.${action}`, principal, page, details)
      await pageWriteEffects({
        action,
        path,
        ...(action !== 'deleted' && page ? { page } : {}),
        principal,
        auditAction: AUDIT_ACTIONS[action],
        auditData: { migrationId: jobId, action },
        automation: { ...automation, id: eventId },
        repeated,
      })
    },
    addReviews: (page, reviews, principal) => services.reviews.addImported(page, reviews, principal.id),

    assetMaxBytes: () => services.settings.public().assetMaxBytes,
    async assetById(id) {
      const asset = await services.assets.findById(id, READER)
      return asset.ok ? asset.value : null
    },
    async trashedAssetById(id) {
      const asset = await services.assets.findDeletedById(id, READER)
      return asset.ok ? asset.value : null
    },
    isAssetUsed: async (storageName) => (await services.assets.accessPaths(storageName)).length > 0,
    storageNameFor: (id, filename, mime) => assetStorage.storageNameForUpload(id, fileOf({ bytes: new Uint8Array(), filename, mime }), mime),
    assetUrl: (storageName) => assetStorage.url(storageName),
    async createAsset({ id, filename, storageName, folder, mime, bytes }, principal) {
      const file = fileOf({ bytes, filename, mime })
      await assetStorage.put({ storageName, file, contentType: mime })
      const thumbnail = await generateImageThumbnail(file, mime)
      if (thumbnail) await assetStorage.put({ storageName: thumbnailStorageName(storageName), file: thumbnail, contentType: 'image/webp' })
      return services.assets.record({
        id, filename, storageName, folder, mime, size: bytes.byteLength, authorId: principal.id, isUnused: true,
      }, principal)
    },
    trashAsset: (id, principal) => services.assets.remove(id, principal),
    async announceAsset(action, asset, jobId, eventId, repeated, principal) {
      if (!repeated) {
        audit(logger, action === 'uploaded' ? 'asset.import_migration' : 'asset.withdraw_migration', {
          userId: principal.id, assetId: asset.id, filename: asset.filename, migrationId: jobId,
        })
      }
      await publishAutomation({
        id: eventId,
        type: `asset.${action}`,
        actorId: principal.id,
        data: { asset: assetSnapshot(asset), ...DETAILS, migrationId: jobId },
      })
    },
  }
}
