/**
 * The wiki, as far as a migration job needs it. Everything is written through
 * the services that the web client uses, so that revisions, links, search,
 * reviews and webhooks work for imported pages like for any other.
 */
import type { AppError, PageInput, Principal, Result, RestrictionScope, SpaceMember } from '@kawaii-wiki/core'
import { can, isClosedSpace, isPersonalPath, spaceKeyOf } from '@kawaii-wiki/core'
import type { PageWriteEffects } from '../http/page-write.ts'
import { pageAutomation, removedPagePayload } from '../http/page-write.ts'
import { assetSnapshot } from '../http/representations.ts'
import { isAtOrBelow, type PageRestrictionRecord } from '../repositories/page-restrictions.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { normalizeAssetFolder, thumbnailStorageName, type AssetView } from '../services/assets.ts'
import type { BaseImports } from '../services/base-imports.ts'
import type { Services } from '../services/index.ts'
import type { SpaceImports } from '../services/spaces.ts'
import type { ImportedAuthorship, UpdatePagePatch } from '../services/pages.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import type { AssetStorage } from '../storage/assets.ts'
import type { CommentState } from '../services/comments.ts'
import type { TransferredComment } from '../services/comment-transfer.ts'
import { generateImageThumbnail } from '../storage/thumbnails.ts'
import { sha256Hex } from './files.ts'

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
  /** Where the pages of the import go, or an empty string for the top level. */
  readonly path: string
  readonly mime: string
  readonly bytes: Uint8Array
}

export interface MigrationTarget {
  /** The permissions that this person has now. Null when they may not import any more. */
  principalFor(actorId: string | null): Promise<Principal | null>
  /**
   * In any lifecycle state. A page in a personal space is not found, whoever owns it: every
   * administrator can read what a job says about its pages.
   */
  pageById(id: string): Promise<PageRecord | undefined>
  /** The same by path. */
  pageByPath(path: string): Promise<PageRecord | undefined>
  /** Whether any page has this id, also one that is not found. */
  isPageId(id: string): Promise<boolean>
  /** Whether not even administrators can open a page there. */
  hides(path: string): Promise<boolean>
  /** Whether an import can write there. It cannot in a personal, archived or deleted space. */
  accepts(path: string): Promise<boolean>
  /** Whether there is an account with this id that a person of a source can be. */
  isAccount(userId: string): Promise<boolean>
  /** Whether only administrators of the site can open anything in the space of this key. */
  isPrivateSpace(key: string): Promise<boolean>
  /**
   * The same for what is written at a path: its space is theirs alone, and no public link opens the
   * path, or would open a page that comes below a shared one.
   */
  isPrivatePlace(path: string): Promise<boolean>
  createPage(id: string, input: PageInput, principal: Principal, authorship?: ImportedAuthorship): Promise<Result<PageRecord, AppError>>
  /** Only while the page is as it was passed in. `updatedAt` is that of the imported text. */
  updatePage(page: PageRecord, patch: UpdatePagePatch, principal: Principal, updatedAt?: number): Promise<Result<PageRecord, AppError>>
  /** Deletes the page for good, only while it is as it was passed in. */
  deletePage(page: PageRecord, principal: Principal): Promise<Result<unknown, AppError>>
  /** Notifications, realtime events, git mirror and webhooks. */
  announcePage(announcement: PageAnnouncement, principal: Principal): Promise<void>
  addReviews(page: PageRecord, reviews: readonly unknown[], principal: Principal): Promise<void>
  commentsOf(pageId: string): Promise<CommentState[]>
  /** Adds comments that are not there yet, under their own ids. */
  addComments(page: PageRecord, comments: readonly TransferredComment[], principal: Principal): Promise<void>
  removeComment(id: string, principal: Principal): Promise<Result<unknown, AppError>>

  assetMaxBytes(): number
  assetById(id: string): Promise<AssetView | null>
  trashedAssetById(id: string): Promise<AssetView | null>
  /** By a page, a Base or as the logo of the wiki. */
  isAssetUsed(asset: AssetView): Promise<boolean>
  storageNameFor(id: string, filename: string, mime: string): string
  assetUrl(storageName: string): string
  /** Whether the file is where an import with this folder put it. A space that is not open to the site keeps its files in a folder of its own. */
  isInFolder(asset: AssetView, folder: string): Promise<boolean>
  createAsset(asset: NewAsset, principal: Principal): Promise<Result<AssetView, AppError>>
  /** Note that a page holds a file that its content names, so that the file has the readers of the page. */
  attachAsset(assetId: string, pageId: string): Promise<void>
  /** Whether there is a group with this key that a restriction can name. */
  isGroup(key: string): Promise<boolean>
  /** What stands at exactly this path. */
  restrictionsAt(path: string): Promise<PageRestrictionRecord[]>
  /** Everything that holds at this path, from above too. */
  restrictionsHolding(path: string): Promise<PageRestrictionRecord[]>
  /** Puts these in the place of what stands at the path. */
  setRestrictions(path: string, restrictions: readonly PageRestrictionRecord[]): Promise<void>
  isRestrictionInUse(path: string, scope: RestrictionScope, exceptPageId?: string): Promise<boolean>
  /** Moves the file to the trash. */
  trashAsset(id: string, principal: Principal): Promise<Result<AssetView | null, AppError>>
  announceAsset(action: 'uploaded' | 'deleted', asset: AssetView, jobId: string, eventId: string, principal: Principal): Promise<void>
  /** Spaces, for a job that carries the space permissions of its source over. */
  readonly spaces: SpaceImports
  /** Whether this member is one person who administers the site. */
  isAdministrator(member: Pick<SpaceMember, 'subjectType' | 'subjectId'>): Promise<boolean>
  /** What the accounts and groups among these are called here, in the same order; null for everyone and for those that are gone. */
  memberNames(members: ReadonlyArray<Pick<SpaceMember, 'subjectType' | 'subjectId'>>): Promise<Array<string | null>>
  /** The pages of the space of this key, also archived ones and those in the trash. */
  pageIdsIn(key: string): Promise<string[]>
  /** Whether a file is kept in the space of this key. */
  hasFilesIn(key: string): Promise<boolean>
  /** Puts the files of a space that is for members only where only they reach them. */
  settleSpace(key: string): Promise<void>
  /** Bases are written quietly, as pages are. */
  readonly bases: BaseImports
  /** The pages that show a file, and so decide who may open it. */
  accessPaths(storageName: string): Promise<string[]>
  /** Whether somebody who is signed in, and nothing more, can read the page at this path. For the checks. */
  isReadableByViewers(path: string): Promise<boolean>
  /** Whether somebody who is not signed in can read the page at this path, which is worth saying before pages go there. */
  isReadableByGuests(path: string): Promise<boolean>
  /** Whether nobody has said who may read a space: it is not for members only, and no restriction holds all of it. */
  isOpenSpace(key: string): Promise<boolean>
  /** The SHA-256 of a file as the storage has it now, or null when it is not there. */
  assetSha256(asset: AssetView): Promise<string | null>
}

export interface MigrationTargetDeps {
  readonly services: Services
  readonly assetStorage: AssetStorage
  readonly pageWriteEffects: PageWriteEffects
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly principalForActor: (actorId: string) => Promise<Principal | null>
}

/** Only used to look things up. Changes are made with the permissions of the person who started the job. */
const READER: Principal = { id: 'migration', role: 'admin' }
const DETAILS = { source: 'migration' } as const

export const createMigrationTarget = ({
  services, assetStorage, pageWriteEffects, publishAutomation, principalForActor,
}: MigrationTargetDeps): MigrationTarget => {
  const fileOf = ({ bytes, filename, mime }: Pick<NewAsset, 'bytes' | 'filename' | 'mime'>): File =>
    new File([Uint8Array.from(bytes)], filename, { type: mime })

  const unlessPersonal = (page: PageRecord | undefined): PageRecord | undefined => (page && isPersonalPath(page.path) ? undefined : page)

  /** Somebody who is in a space as a person, and can open every team space anyway. */
  const isAdministrator = async ({ subjectType, subjectId }: Pick<SpaceMember, 'subjectType' | 'subjectId'>): Promise<boolean> => {
    if (subjectType !== 'user' || subjectId === null) return false
    const user = await services.users.findById(subjectId)
    return Boolean(user) && can(await services.authz.principalForUser(user!), 'admin:access')
  }

  const isPrivateSpace = async (key: string): Promise<boolean> => {
    const space = (await services.authz.policy()).spaces?.get(key)
    if (space?.type !== 'team' || space.access !== 'members' || space.state !== 'active') return false
    // A group or everybody does not count: who is in them can change without anybody looking at this space.
    return (await Promise.all(space.members.map(isAdministrator))).every(Boolean)
  }

  return {
    bases: services.bases.imports,
    spaces: services.spaces.imports,
    isAdministrator,
    async memberNames(members) {
      const groups = await services.authz.listGroups(await services.authz.systemPrincipal(READER.id))
      const groupNames = new Map(groups.ok ? groups.value.map(({ key, name }) => [key, name]) : [])
      const users = new Map<string, Promise<string | null>>()
      const userName = (id: string): Promise<string | null> => {
        let name = users.get(id)
        if (!name) users.set(id, name = services.users.findById(id).then((user) => user?.name ?? null))
        return name
      }
      return await Promise.all(members.map(async ({ subjectType, subjectId }) => {
        if (subjectId === null) return null
        return subjectType === 'group' ? groupNames.get(subjectId) ?? subjectId : await userName(subjectId)
      }))
    },
    pageIdsIn: (key) => services.assets.pageIdsIn(key),
    async hasFilesIn(key) {
      const listed = await services.assets.list(await services.authz.systemPrincipal(READER.id))
      // Not knowing counts as holding some.
      return !listed.ok || listed.value.some(({ folder }) => spaceKeyOf(folder) === key)
    },
    settleSpace: (key) => services.assets.settleSpace(key),
    async principalFor(actorId) {
      const principal = actorId ? await principalForActor(actorId) : null
      return principal && can(principal, 'admin:access') ? principal : null
    },
    pageById: async (id) => unlessPersonal(await services.pages.findById(id)),
    pageByPath: async (path) => unlessPersonal(await services.pages.findAny(path)),
    isPageId: async (id) => await services.pages.findById(id) !== undefined,
    hides: async (path) => await services.pageAccess.hides(await services.authz.systemPrincipal(READER.id), path),
    accepts: async (path) => can(await services.authz.systemPrincipal(READER.id), 'page:create', { path }),
    isAccount: async (userId) => await services.users.findById(userId) !== undefined,
    isPrivateSpace,
    async isPrivatePlace(path) {
      // Also a link that is turned off for now: turning public links on again opens it.
      const linked = await services.shares.activeLinkPaths()
      return !linked.some((root) => isAtOrBelow(path, root)) && await isPrivateSpace(spaceKeyOf(path))
    },
    createPage: (id, input, principal, authorship) => services.pages.create(input, principal, undefined, id, authorship),
    updatePage: (page, patch, principal, updatedAt) =>
      services.pages.update(page.path, { ...patch, expectedUpdatedAt: page.updatedAt }, principal, updatedAt),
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
        // One entry for each of many thousand pages would push everything else out of the audit log.
        auditAction: null,
        automation: { ...automation, id: eventId },
        repeated,
      })
    },
    addReviews: (page, reviews, principal) => services.reviews.addImported(page, reviews, principal.id),
    commentsOf: (pageId) => services.comments.statesOf(pageId),
    addComments: async (page, comments, principal) => {
      await services.comments.importInto(page, comments, principal.id)
    },
    removeComment: (id, principal) => services.comments.remove(id, principal),

    assetMaxBytes: () => services.settings.public().assetMaxBytes,
    async assetById(id) {
      const asset = await services.assets.findById(id, READER)
      return asset.ok ? asset.value : null
    },
    async trashedAssetById(id) {
      const asset = await services.assets.findDeletedById(id, READER)
      return asset.ok ? asset.value : null
    },
    isAssetUsed: async ({ id, storageName }) =>
      services.settings.public().logoUrl.includes(id) || (await services.assets.accessPaths(storageName)).length > 0,
    storageNameFor: (id, filename, mime) => assetStorage.storageNameForUpload(id, fileOf({ bytes: new Uint8Array(), filename, mime }), mime),
    assetUrl: (storageName) => assetStorage.url(storageName),
    async isInFolder(asset, folder) {
      const wanted = normalizeAssetFolder(folder)
      if (asset.folder === wanted) return true
      return isClosedSpace(asset.folder, await services.authz.policy())
        && asset.folder === [spaceKeyOf(asset.folder), wanted].filter(Boolean).join('/')
    },
    async createAsset({ id, filename, storageName, folder, path, mime, bytes }, principal) {
      const file = fileOf({ bytes, filename, mime })
      await assetStorage.put({ storageName, file, contentType: mime })
      const thumbnail = await generateImageThumbnail(file, mime)
      if (thumbnail) await assetStorage.put({ storageName: thumbnailStorageName(storageName), file: thumbnail, contentType: 'image/webp' })
      return services.assets.record({
        id, filename, storageName, folder, path, mime, size: bytes.byteLength, authorId: principal.id, isUnused: true,
      }, principal)
    },
    attachAsset: (assetId, pageId) => services.assets.attach(assetId, pageId),
    accessPaths: (storageName) => services.assets.accessPaths(storageName),
    async isReadableByViewers(path) {
      const [viewer] = await services.authz.principalsForUsers([{ id: READER.id, role: 'viewer' }], [])
      return can(viewer!, 'page:read', { path })
    },
    async isReadableByGuests(path) {
      return !services.settings.public().privateWiki && await services.authz.canAnonymous('page:read', path)
    },
    async isOpenSpace(key) {
      if ((await services.authz.policy()).spaces?.get(key)?.access === 'members') return false
      return !(await services.restrictions.holdingAt(key)).some(({ scope }) => scope === 'subtree')
    },
    async assetSha256({ storageName }) {
      const stored = await assetStorage.get(storageName)
      return stored ? sha256Hex(new Uint8Array(await new Response(stored.body).arrayBuffer())) : null
    },
    async isGroup(key) {
      // Anonymous readers get into no restriction.
      if (key === 'guests') return false
      const groups = await services.authz.listGroups(await services.authz.systemPrincipal(READER.id))
      return groups.ok && groups.value.some((group) => group.key === key)
    },
    restrictionsAt: (path) => services.restrictions.standingAt(path),
    restrictionsHolding: (path) => services.restrictions.holdingAt(path),
    setRestrictions: (path, restrictions) => services.restrictions.place(path, restrictions),
    isRestrictionInUse: (path, scope, exceptPageId) => services.restrictions.isInUse(path, scope, exceptPageId),
    trashAsset: (id, principal) => services.assets.remove(id, principal),
    async announceAsset(action, asset, jobId, eventId, principal) {
      await publishAutomation({
        id: eventId,
        type: `asset.${action}`,
        actorId: principal.id,
        data: { asset: assetSnapshot(asset), ...DETAILS, migrationId: jobId },
      })
    },
  }
}
