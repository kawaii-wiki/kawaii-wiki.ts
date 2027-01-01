/**
 * Typed API client via Eden Treaty. The `App` type comes straight from the
 * server with no codegen, so every *request* below — path, query, and body —
 * is checked against the real routes. Change a route signature and this file
 * stops compiling.
 *
 * Note on response typing: because the server uses a global `onError` that
 * returns a JSON body, Elysia unions that error shape into each route's success
 * type. Rather than narrow that union at every call site, we state the expected
 * success shape once per method via `call<T>()` and unwrap Eden's envelope here.
 */
import { activeLocale, t, type Locale } from './i18n'
import { treaty } from '@elysia/eden'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/browser'
import type { App } from '@kawaii-wiki/server/app'
import type {
  AutomationTrigger,
  Page as ServerPage,
  PageSummary as ServerPageSummary,
  SearchResponse as ServerSearchResponse,
  PageGraph as ServerPageGraph,
  PageBacklink as ServerPageBacklink,
  AssetView as ServerAssetView,
  AttachmentTextList as ServerAttachmentTextList,
  CommentView as ServerCommentView,
  AdminUserView as ServerAdminUserView,
  OwnedPersonalApiKeyView,
  PersonalApiKeyView,
  WebhookDeliveryView as ServerWebhookDeliveryView,
  BaseDetail,
  BaseOfPage,
  BaseQueryAnswer,
  BaseReferences,
  BaseRowView,
  BaseSummary,
  BaseView,
  PropertyAudience,
  PropertyChange,
  PageReviewView,
  ReviewerView,
  ReviewOverview,
  ReviewOverviewShow,
  ReviewPolicyView,
  ReviewSummary,
  WaitingReview,
  MigrationAdapterView,
  MigrationChecks,
  MigrationComparison,
  MigrationPublished,
  RollBackForecast,
  MigrationGroupList,
  MigrationIdentityList,
  MigrationImportedView,
  MigrationItemView,
  MigrationJobDetails,
  MigrationJobView,
  MigrationLogView,
  AbandonedSpace,
  AccessCheck,
  ActivePageShareView,
  CopyPreview,
  MovePreview,
  PageShareView,
  RestrictionImpact,
  RestrictionSubjectView,
  RestrictionView,
  ShareBlock,
  SharedTreeEntry,
  SpaceMemberView,
  SpaceSubjectView,
  SpaceView,
  FoundSyncedBlocks,
  PageSyncedBlocks,
  SyncedBlockAnswer,
  SyncedImpact,
  IdentityLinkRequestView,
  IdentityOverview,
  LdapSyncReport,
} from '@kawaii-wiki/server/contracts'
import type {
  Action,
  AnchorState,
  ApiKeyScope,
  CommentAnchor,
  Json,
  RowLayoutEntry,
  ViewConfig,
  ExtractedCalendarEvent,
  PublicAuthProvider,
  PublicSettings,
  Role,
  ReviewerRef,
  SettingsPatch,
  SiteSettings,
  SyncedRef,
  PropertyAccess,
} from '@kawaii-wiki/core'
import { API_BASE_URL } from './url'
import { dropAssetSession, syncAssetSession } from './assetSession'
import { friendlyErrorMessage } from './friendlyErrors'

export type { OwnedPersonalApiKeyView, PersonalApiKeyView } from '@kawaii-wiki/server/contracts'
export type {
  IdentityLinkRequestView, IdentityOverview, IdentityProviderView, IdentityWarning, LdapSyncReport,
} from '@kawaii-wiki/server/contracts'
export type {
  ExternalReviewView,
  PageReviewView,
  ReviewerView,
  ReviewOverview,
  ReviewOverviewItem,
  ReviewOverviewShow,
  ReviewPolicyView,
  ReviewSummary,
  WaitingReview,
  MigrationAdapterView,
  CheckSeverity,
  MigrationCheck,
  MigrationChecks,
  MigrationComparison,
  MigrationExpectation,
  RollBackForecast,
  MigrationCapability,
  MigrationField,
  MigrationGroupList,
  MigrationIdentityList,
  MigrationImportedView,
  MigrationItemView,
  MigrationJobAction,
  MigrationJobDetails,
  MigrationJobView,
  MigrationLogView,
  AbandonedSpace,
  CopyPreview,
  MovePreview,
  SpaceMemberView,
  SpaceSubjectView,
  SpaceView,
} from '@kawaii-wiki/server/contracts'
import type { AiAdminView, AiAnswer, AiAssistResult, AiConversation, AiConversationSummary, AiSearchResult, AiStatus } from '@kawaii-wiki/server/contracts'
import type { AiAssistAction } from '@kawaii-wiki/core'
export type {
  AiAdminView, AiAnswer, AiAssistResult, AiCitation, AiConversation, AiConversationMessage, AiConversationSummary, AiEndpointView,
  AiProviderDescription, AiSearchHit, AiSearchResult, AiStatus,
} from '@kawaii-wiki/server/contracts'
export type { FoundSyncedBlock, FoundSyncedBlocks, PageSyncedBlocks, SyncedBlockAnswer, SyncedImpact, SyncedLimit } from '@kawaii-wiki/server/contracts'
export type {
  AccessCheck, ActivePageShareView, PageShareView, RestrictionImpact, RestrictionSubjectView, RestrictionView, ShareBlock, SharedTreeEntry,
} from '@kawaii-wiki/server/contracts'
export type {
  BuiltInNavItem,
  BuiltInNavKey,
  NavLink,
  PublicAuthProvider,
  PublicSettings,
  SettingsPatch,
  SiteSettings,
} from '@kawaii-wiki/core'

const memoryStorage = new Map<string, string>()
const browserStorage = typeof window === 'undefined' ? undefined : window.localStorage
const tokenStorage = !browserStorage
  ? {
      getItem: (key: string): string | null => memoryStorage.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        memoryStorage.set(key, value)
      },
      removeItem: (key: string): void => {
        memoryStorage.delete(key)
      },
    }
  : browserStorage

let authToken: string | null = tokenStorage.getItem('token')
/** The token of this browser, which another tab can have changed. */
const storedToken = (): string | null => tokenStorage.getItem('token')

/** Has the cookie for files match the stored token. Also for a session that is older than the cookie. */
export const renewAssetSession = (): Promise<void> => syncAssetSession(storedToken)
/** A browser that stores no token has no session, whatever cookie is left over from one. */
export const dropOrphanedAssetSession = (): void => {
  if (!storedToken()) dropAssetSession()
}
/** The cookie of the session before stops working here and now; the server is told after that. */
const replaceAssetSession = (): void => {
  dropAssetSession()
  void renewAssetSession()
}

export const getToken = (): string | null => authToken
const tokenListeners = new Set<() => void>()
/** Told when somebody signs in or out, so that what was read with other rights is read again. */
export const onTokenChange = (listener: () => void): (() => void) => {
  tokenListeners.add(listener)
  return () => tokenListeners.delete(listener)
}
export const setToken = (token: string | null): void => {
  const changed = authToken !== token
  const replaced = token !== storedToken()
  authToken = token
  if (token) tokenStorage.setItem('token', token)
  else tokenStorage.removeItem('token')
  if (replaced) replaceAssetSession()
  if (changed) for (const listener of tokenListeners) listener()
}
/** Forgets a token that the server refused. One that another tab has stored since then stays. */
export const forgetToken = (refused: string): void => {
  const changed = authToken === refused
  if (changed) authToken = null
  if (storedToken() === refused) {
    tokenStorage.removeItem('token')
    replaceAssetSession()
  }
  if (changed) for (const listener of tokenListeners) listener()
}

export interface MigrationJobInput {
  adapter: string
  name?: string
  target?: { pathPrefix?: string; conflicts?: 'keep' | 'replace' | 'review'; defaultStatus?: Page['status']; restrictedSpace?: string; mapRestrictions?: boolean; mapSpacePermissions?: boolean }
  /** Id of the earlier import that the source is a newer version of. */
  continues?: string
  options?: Record<string, string | boolean>
  secrets?: Record<string, string>
}

export interface MigrationItemQuery {
  kind?: MigrationItemView['kind']
  state?: MigrationItemView['state']
  action?: MigrationItemView['action']
  withIssues?: boolean
  /** Items that an administrator can decide either way. */
  conflicts?: boolean
  limit?: number
  offset?: number
}

/** A fresh treaty instance per call so the current token is always attached. */
const client = () =>
  treaty<App>(API_BASE_URL, {
    headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
    // A title or a value that reads like a date stays the text it is.
    parseDate: false,
  })

export interface NotionRemark {
  readonly code: string
  readonly column?: string
  readonly count?: number
  readonly names?: readonly string[]
}

export interface NotionPreview {
  readonly parent: { readonly title: string }
  /** The database of this Base that is below the page already. */
  readonly existing: { readonly url: string; readonly rows: number; readonly missing: number } | null
  readonly rows: number
  readonly columns: ReadonlyArray<{ readonly name: string; readonly kind: string }>
  readonly remarks: readonly NotionRemark[]
  /** What to send back to say that this preview is what is wanted. */
  readonly confirm: string
}

export interface NotionReport {
  readonly url: string
  readonly rows: number
  readonly added: number
  readonly alreadyThere: number
  readonly matching: number
  readonly differing: ReadonlyArray<{ readonly title: string; readonly columns: readonly string[]; readonly url: string }>
  readonly differingCount: number
  readonly missing: readonly string[]
  readonly missingCount: number
  readonly extra: number
  readonly textNotSent: readonly string[]
  readonly textNotSentCount: number
  readonly unlinked: number
  readonly columnsNotSent: readonly string[]
}

export interface NotionSendStatus {
  readonly state: 'none' | 'running' | 'done' | 'failed'
  readonly phase?: 'reading' | 'rows' | 'links' | 'checking'
  readonly done?: number
  readonly total?: number
  readonly endedAt?: number
  /** All of these only for the one who sent. */
  readonly report?: NotionReport
  readonly failure?: { readonly code: string; readonly message: string }
  readonly parent?: { readonly address: string; readonly title: string }
  readonly remarks?: readonly NotionRemark[]
  readonly url?: string
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly kind?: string,
    readonly status?: number,
    readonly rawMessage?: string,
    readonly field?: string,
  ) {
    super(message)
    this.name = 'ApiClientError'
  }
}

const errorOf = (error: unknown): ApiClientError => {
  const e = error as
    | { value?: { error?: { kind?: string; message?: string; field?: string }; message?: string }; status?: number }
    | null
    | undefined
  const kind = e?.value?.error?.kind
  const status = e?.status
  const rawMessage = e?.value?.error?.message ?? e?.value?.message
  const field = e?.value?.error?.field
  return new ApiClientError(friendlyErrorMessage({ kind, status, message: rawMessage, field }), kind, status, rawMessage, field)
}

/** For files, which the typed client would turn into text. */
const send = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const response = await fetch(new URL(path, API_BASE_URL), {
    ...init, headers: { ...init.headers, ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) },
  })
  if (!response.ok) throw errorOf({ status: response.status, value: await response.json().catch(() => null) as unknown })
  return response
}

type ResponseGuard<T> = (value: unknown) => value is T

/** Await an Eden call, throw on error, and optionally validate its success body. */
const call = async <T>(
  promise: Promise<{ data: unknown; error: unknown }>,
  guard?: ResponseGuard<T>,
): Promise<T> => {
  const res = await promise
  if (res.error) throw errorOf(res.error)
  if (guard && !guard(res.data)) {
    throw new ApiClientError(
      friendlyErrorMessage({ kind: 'internal' }),
      'invalid_response',
      502,
      'The server returned an unexpected response.',
    )
  }
  return res.data as T
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

const parseStringArray = (value: unknown): string[] => {
  if (isStringArray(value)) return value
  if (typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value) as unknown
    return isStringArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export interface SiteManifestPage {
  id?: string; ownerId?: string | null; reviewAt?: number | null; publishAt?: number | null
  path: string; title: string; description?: string; icon?: string; coverUrl?: string; coverPosition?: string
  content: string; labels: string; status?: 'draft' | 'in-review' | 'verified' | 'outdated'; locale?: string; navOrder?: number | null; pinned?: boolean
  reviews?: unknown[]
  comments?: unknown[]
  origins?: unknown[]
}
type SiteImport = Parameters<ReturnType<typeof client>['api']['import']['site']['post']>[0]
type SiteManifestSpace = NonNullable<SiteImport['spaces']>[number]
/** Missing in backups of older versions. */
type SiteManifestBase = NonNullable<SiteImport['bases']>[number]
type SiteManifestRestriction = NonNullable<SiteImport['restrictions']>[number]
export interface ImportResult {
  path: string
  ok: boolean
  error?: string
}
export interface BackupImportResult {
  results: ImportResult[]
  bases: BaseImportResult[]
  restrictions?: { restored: number; skippedMembers: string[] }
}
export interface BaseImportResult {
  name: string
  ok: boolean
  error?: string
  skippedRows?: number
  skippedValues?: number
}

const download = async (path: string): Promise<Blob> => {
  const response = await fetch(new URL(path, API_BASE_URL), {
    headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
  })
  if (!response.ok) throw new ApiClientError(t('exportFailed'), 'export_failed', response.status)
  return response.blob()
}

export type PageExportFormat = 'markdown' | 'html' | 'print'
export interface TocItem {
  id: string
  text: string
  level: number
}

const parseToc = (value: unknown): TocItem[] => {
  if (typeof value === 'string') {
    try {
      return parseToc(JSON.parse(value) as unknown)
    } catch {
      return []
    }
  }
  return Array.isArray(value)
    ? value.filter((item): item is TocItem =>
        isRecord(item)
        && typeof item.id === 'string'
        && typeof item.text === 'string'
        && typeof item.level === 'number',
      )
    : []
}

// ── Domain types (the shapes the server returns) ─────────────────────────────
export interface PublicUser {
  id: string
  email: string
  name: string
  role: 'admin' | 'editor' | 'viewer'
  totpEnabled: boolean
  profileBio: string
  profileCoverUrl: string
  profileLinks: ProfileLink[]
  profileFavoritePages: string[]
}
export interface ProfileLink {
  label: string
  url: string
}
export interface PublicUserProfile {
  id: string
  name: string
  role: 'admin' | 'editor' | 'viewer'
  profileBio: string
  profileCoverUrl: string
  profileLinks: ProfileLink[]
  profileFavoritePages: string[]
  createdAt: number
}
export interface UserProfileResponse {
  profile: PublicUserProfile
  favoritePages: PageSummary[]
  authoredPages: PageSummary[]
}
export interface PasskeyView {
  id: string
  name: string
  deviceType: string
  backedUp: boolean
  transports: string[]
  createdAt: number
  lastUsedAt: number | null
}
export interface Page {
  id: string
  path: string
  title: string
  description: string
  icon: string
  coverUrl: string
  coverPosition: string
  content: string
  renderedHtml: string
  toc: TocItem[]
  contentType: string
  lifecycle: 'active' | 'archived' | 'deleted'
  status: 'draft' | 'in-review' | 'verified' | 'outdated'
  labels: string[]
  ownerId: string | null
  authorId: string | null
  reviewAt: number | null
  publishAt: number | null
  navOrder: number | null
  pinned: boolean
  spaceKey: string
  locale: string
  createdAt: number
  updatedAt: number
}
export interface PageLookup {
  page: Page
  review?: ReviewSummary | null
  redirectedFrom: string[]
}
export interface PageSummary {
  path: string
  title: string
  description: string
  icon: string
  coverUrl: string
  coverPosition: string
  lifecycle: 'active' | 'archived' | 'deleted'
  status: 'draft' | 'in-review' | 'verified' | 'outdated'
  labels: string[]
  ownerId: string | null
  authorId: string | null
  reviewAt: number | null
  publishAt: number | null
  navOrder: number | null
  pinned: boolean
  spaceKey: string
  locale: string
  updatedAt: number
  /** A restriction holds on the page. */
  restricted?: boolean
}
export interface PageTemplateMetadata {
  title?: string
  path?: string
  labels?: string[]
  status?: Page['status']
  locale?: string
  reviewAt?: number | null
}
export interface PageTemplate {
  id: string
  name: string
  description: string
  icon: string
  content: string
  metadata: PageTemplateMetadata
  createdBy: string | null
  createdAt: number
  updatedAt: number
}
export interface LinkPreviewView {
  url: string
  provider: string
  title: string
  description: string
  image: string | null
  author: string | null
  siteName: string | null
  contentType: string | null
  fetchedAt: number
  expiresAt: number
}
export interface YoutubeLatestVideo {
  id: string
  title: string
  url: string
  author: string
  publishedAt: string
  thumbnail: string | null
}
export interface YoutubeLatestView {
  channelId: string
  videos: YoutubeLatestVideo[]
  fetchedAt: number
  expiresAt: number
}
export type SpaceSubject = Pick<SpaceMemberView, 'subjectType' | 'subjectId'>
export interface SpaceDetails {
  name?: string
  description?: string
  icon?: string
  access?: SpaceView['access']
  publicSharing?: boolean
  aiPolicy?: SpaceView['aiPolicy']
}
export interface SearchHit {
  path: string
  title: string
  icon: string
  coverUrl: string
  coverPosition: string
  snippet: string
  rank: number
  /** `property`: the match is in a value that the page has as a row of a Base. */
  kind: 'page' | 'comment' | 'asset' | 'property'
  anchor?: string
  updatedAt: number
  /** Set when the match is in the text or name of a file. The other fields describe a page that uses it. */
  attachment?: { id: string; filename: string; mime: string; url: string }
}
import type { AutomationRunView, AutomationView, BaseTemplate, FormPublication, FormToFill, PressedRow } from '@kawaii-wiki/server/contracts'
export type {
  AutomationRunView, AutomationView, BaseDetail, BaseOfPage, BaseQueryAnswer, BaseReferences, BaseRowGroup, BaseRowView, BaseSummary, BaseTemplate, BaseView,
  FormPublication, FormQuestion, FormToFill, PressedRow, PropertyChange,
} from '@kawaii-wiki/server/contracts'
export interface AutomationBody {
  name?: string
  enabled?: boolean
  trigger?: unknown
  actions?: unknown
}
export interface BaseRowAnswer {
  row: BaseRowView
  references: BaseReferences
}
/** What a page has to do with Bases: those that belong to it, and the one it is a row of. */
export interface PageBases {
  bases: BaseOfPage[]
  row: (BaseRowAnswer & { base: BaseDetail }) | null
}
export type { PropertyAudience }
/** A person or group that a property can be limited to. */
export interface AccessCandidate {
  type: 'user' | 'group'
  /** The id of a user, or the key of a group. */
  id: string
  name: string
  disabled?: boolean
  members?: number
}
export interface PropertyBody {
  name: string
  type: string
  config?: unknown
  /** Who may see the property. `null` in a change lifts the limit; left out, it stays as it is. */
  access?: PropertyAccess | null
}
export interface PropertyPatchBody extends Partial<PropertyBody> {
  after?: string | null
  expectedVersion: number
  dryRun?: boolean
  acceptLoss?: boolean
}
export interface BaseQueryBody {
  view?: string
  filter?: unknown
  sorts?: unknown
  groupBy?: unknown
  aggregates?: unknown
  group?: (string | null)[]
  search?: string
  cursor?: string | null
  limit?: number
  count?: boolean
  timeZone?: string
  /** Rows whose dates touch these days. */
  range?: { property: string; end?: string; from: string; to: string }
  groupDates?: string
}
export interface BaseTemplateBody {
  name?: string
  title?: string
  content?: string
  values?: Record<string, Json>
}
export interface BaseTemplates {
  templates: BaseTemplate[]
  references: BaseReferences
}
export interface BaseButtonAnswer extends BaseRowAnswer {
  created: PressedRow[]
}

/** Which rows go into a file, and which properties. */
export interface CsvExportBody extends Pick<BaseQueryBody, 'view' | 'filter' | 'sorts' | 'search' | 'timeZone'> {
  columns?: string[]
}
export interface CsvImportBody {
  columns: (string | { name: string; type: string } | null)[]
  rows: string[][]
  format?: { dateOrder?: string; decimal?: string; timeZone?: string }
  firstRow?: number
  importId?: string
  dryRun?: boolean
}
export interface CsvProblem {
  row: number
  column: number | null
  text: string
  message: string
}
export interface CsvImportAnswer {
  created: number
  skipped: number
  problems: CsvProblem[]
  problemCount: number
  newOptions: string[][]
}

export type SearchResultType = 'page' | 'attachment'
export type SearchFileType = 'pdf' | 'docx'
export type SearchScope = 'all' | 'title'
export type SearchSort = 'relevance' | 'recent'
export type FtsTokenizer = 'unicode61' | 'trigram'
export interface SearchTokenizerHint {
  kind: 'cjk-tokenizer'
  tokenizer: FtsTokenizer
  recommendedTokenizer: 'trigram'
  message: string
}
export interface SearchShortQueryHint {
  kind: 'trigram-short-query'
  tokenizer: 'trigram'
  terms: string[]
  message: string
}
export interface SearchResponse {
  query: string
  hits: SearchHit[]
  total: number
  limit: number
  offset: number
  hasMore: boolean
  tokenizerHint?: SearchTokenizerHint
  shortQueryHint?: SearchShortQueryHint
  truncatedTerms?: string[]
}
export type AttachmentTextState = 'pending' | 'done' | 'no-text' | 'encrypted' | 'corrupt' | 'too-large' | 'failed'
export interface AttachmentTextView {
  assetId: string
  filename: string
  mime: string
  size: number
  state: AttachmentTextState
  reason:
    | 'damaged' | 'wrong-type' | 'doctype'
    | 'file-size' | 'entry-count' | 'expanded-size' | 'expansion-ratio' | 'memory'
    | 'timeout' | 'crash' | 'missing-file' | 'storage'
    | null
  hash: string | null
  characters: number
  truncated: boolean
  attempts: number
  updatedAt: number
}
export interface AttachmentTextList {
  enabled: boolean
  counts: Partial<Record<AttachmentTextState, number>>
  attachments: AttachmentTextView[]
  total: number
  limit: number
  offset: number
}
export interface PageGraphNode {
  path: string
  title: string
  kind: 'page' | 'missing'
}
export interface PageGraphEdge {
  source: string
  target: string
  kind: 'wikilink' | 'markdown'
}
export interface PageGraph {
  nodes: PageGraphNode[]
  edges: PageGraphEdge[]
}
export interface PageBacklink {
  path: string
  title: string
  label: string
  kind: 'wikilink' | 'markdown'
}
export interface LabelCount {
  label: string
  count: number
}
export interface BrokenLink {
  path: string
  title: string
  target: string
  label: string
  kind: 'wikilink' | 'markdown'
}
export interface RecentChange {
  id: string
  path: string
  title: string
  action: 'created' | 'updated' | 'moved' | 'deleted' | 'archived' | 'restored' | 'purged' | 'submitted'
  authorId: string | null
  authorName: string | null
  createdAt: number
}
export interface PopularPage extends PageSummary {
  views: number
  lastViewedAt: number | null
}
export interface PageInsightContributor {
  authorId: string | null
  authorName: string
  /** As in `PageRevision`. */
  imported?: boolean
  revisions: number
  lastContributionAt: number
}
export interface PageInsight {
  path: string
  views: number
  lastViewedAt: number | null
  revisionCount: number
  contributors: PageInsightContributor[]
}
export interface PageRedirectView {
  fromPath: string
  toPath: string
  createdAt: number
}
export interface PageRevision {
  id: string
  path: string
  title: string
  description: string
  content: string
  authorId: string | null
  authorName: string | null
  /** The name is the one the source of an import gave. No account here stands behind it. */
  imported?: boolean
  action: 'created' | 'updated' | 'moved' | 'deleted' | 'archived' | 'restored' | 'purged' | 'submitted'
  createdAt: number
}
export type UserPreferenceKey = 'nav:collapsed' | 'nav:starred' | 'nav:page-order' | 'editor:mode'
export type UserPreferenceMap = Partial<Record<UserPreferenceKey, unknown>>
export interface AssetUpload {
  id: string
  filename: string
  folder: string
  url: string
}
export interface AssetView {
  id: string
  filename: string
  storageName: string
  folder: string
  mime: string
  size: number
  authorId: string | null
  createdAt: number
  deletedAt: number | null
  url: string
  thumbUrl: string | null
}
export interface AssetUsagePage {
  path: string
  title: string
}
export interface AssetUsage {
  asset: AssetView
  pages: AssetUsagePage[]
}
export interface PageComment {
  id: string
  path: string
  body: string
  authorId: string | null
  authorName: string | null
  mentions: string[]
  resolvedAt: number | null
  createdAt: number
  updatedAt: number
  threadId: string | null
  anchor: CommentAnchorView | null
  mentionedUsers: MentionedUser[]
  deleted: boolean
  importedAt: number | null
}
/** Where a thread is on the page now, and what it was about at first (`quote`). */
export interface CommentAnchorView extends CommentAnchor {
  state: AnchorState
}
export interface CommentPlace {
  blockId: string
  exact?: string
  prefix?: string
  suffix?: string
}
export interface MentionedUser {
  id: string
  name: string
}
export interface MentionSuggestions {
  users: MentionedUser[]
  pages: Array<{ path: string; title: string }>
}
export interface SharedPage {
  share: PageShareView
  page: Page
  /** The page that the link is for. */
  root: Pick<Page, 'path' | 'title' | 'icon'> & { id: string }
  /** The pages below it that the link opens. */
  pages: SharedTreeEntry[]
}
export interface CurrentPageShare {
  /** Whether blocks of pages outside the link are shown on this page, or below it. */
  borrows: { page: boolean; subpages: boolean }
  share: ActivePageShareView | null
  /** The pages above whose link opens this one too. */
  openedBy: Array<{ path: string; title: string }>
  blockedBy: ShareBlock | null
}
export interface PageShareOptions {
  expiresAt?: number | null
  includeSubpages?: boolean
  allowIndexing?: boolean
}
export interface RestrictionInput {
  scope: 'page' | 'subtree'
  members: Array<{ subjectType: 'user' | 'group' | 'everyone'; subjectId: string | null; role: 'viewer' | 'editor' | 'full' }>
}
export interface AdminUserView {
  id: string
  email: string
  name: string
  role: 'admin' | 'editor' | 'viewer'
  groups: string[]
  disabledAt: number | null
  /** The identity source that switched the account off and may switch it on again. */
  deactivatedBy: string | null
  tokenInvalidBefore: number
  createdAt: number
}
export interface AdminStats {
  users: number
  pages: number
  revisions: number
}
export interface SystemBackendsStatus {
  database: { driver: 'sqlite' | 'libsql' | 'postgres' | 'mysql'; healthy: boolean }
  search:
    | { backend: 'builtin'; engine: 'fts5' | 'tsvector' | 'fulltext'; healthy: boolean }
    | {
        backend: 'elasticsearch'
        engine: 'elasticsearch'
        healthy: boolean
        index: string | null
        pending: number
        deadLettered: number
      }
  assets: { backend: 'local' | 'r2'; healthy: boolean }
}
export interface SearchIndexStatus {
  backend: 'builtin' | 'elasticsearch'
  tokenizer: FtsTokenizer
  configuredTokenizer: FtsTokenizer
  totalPages: number
  cjkPages: number
  cjkPageRatio: number
  indexedCharacters: number
  cjkCharacters: number
  cjkCharacterRatio: number
  recommendedTokenizer: FtsTokenizer
  needsTrigram: boolean
}
export interface AdminHistoryStats {
  revisions: number
  historyBytes: number
}
export interface PurgeHistoryResult extends AdminHistoryStats {
  deleted: number
  olderThan: number
  keepLatest: number
}
export interface AdminPageView {
  path: string
  title: string
  status: Page['status']
  labels: string[]
  ownerId: string | null
  authorId: string | null
  authorName: string | null
  spaceKey: string
  locale: string
  updatedAt: number
}
export interface AdminPageList {
  pages: AdminPageView[]
  total: number
  limit: number
  offset: number
}
export interface AdminAuditEvent {
  id: number
  action: string
  userId: string | null
  path: string | null
  data: Record<string, unknown>
  createdAt: number
}
export interface AdminAuditList {
  events: AdminAuditEvent[]
  total: number
  limit: number
  offset: number
}
export interface AuthzGroupView {
  id: string
  key: string
  name: string
  description: string
  members: number
  createdAt: number
}
export interface PageRuleView {
  id: string
  subjectType: 'user' | 'group' | 'anonymous'
  subjectId: string | null
  /** Who manages a space is decided by its members, not by a rule. */
  action: Exclude<Action, 'space:manage'>
  effect: 'allow' | 'deny'
  matcher: 'exact' | 'prefix' | 'suffix' | 'regex'
  pattern: string
  createdAt: number
}
export interface ApiKeyView {
  id: string
  name: string
  role: Role
  expiresAt: number | null
  lastUsedAt: number | null
  revokedAt: number | null
  createdAt: number
}
export interface WebhookSubscriptionView {
  id: string
  name: string
  targetUrl: string
  eventTypes: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
}
export interface WebhookDeliveryView {
  id: string
  subscriptionId: string
  subscriptionName: string | null
  eventId: string
  eventType: string
  status: 'pending' | 'succeeded' | 'failed'
  attempts: number
  nextAttemptAt: number | null
  responseStatus: number | null
  responseBody: string | null
  error: string | null
  createdAt: number
  updatedAt: number
  deliveredAt: number | null
}
export interface AutomationRuleView {
  id: string
  name: string
  type: 'event-rule' | 'page-updated-metadata'
  enabled: boolean
  priority: number
  stopOnMatch: boolean
  config: {
    trigger: AutomationTrigger
    conditions: {
      pathPrefix?: string
      label?: string
      status?: Page['status']
      authorId?: string
      locale?: string
      spaceKey?: string
    }
    actions: {
      addLabel?: string
      setStatus?: Page['status']
      setReviewAt?: number | null
      moveToPath?: string
      fireWebhookEvent?: string
    }
  }
  createdAt: number
  updatedAt: number
}
export type AutomationRuleInput = {
  name?: string
  type: AutomationRuleView['type']
  enabled?: boolean
  priority?: number
  stopOnMatch?: boolean
  config:
    | AutomationRuleView['config']
    | { pathPrefix: string; label?: string; status?: Page['status'] }
}
export interface AnalyticsSummary {
  totalViews: number
  topPages: Array<{ path: string; views: number; lastViewedAt: number | null }>
}
export interface RealtimeTicket {
  ticket: string
  expiresAt: number
}
export interface GitStatus {
  enabled: boolean
  sourceOfTruth: boolean
  dir: string
  branch: string
  remote: string | null
  remoteUrl: string | null
  head: string | null
  clean: boolean
  lastSuccessAt: number | null
  lastErrorAt: number | null
  lastError: string | null
}
export interface CommentPolicyView {
  mode: 'off' | 'read-only' | 'authenticated' | 'group' | 'open'
  visible: boolean
  writable: boolean
  groupKey: string | null
  manageable: boolean
  archived: boolean
}
export interface NotificationView {
  id: string
  kind: string
  path: string | null
  message: string
  payload: Record<string, unknown>
  readAt: number | null
  createdAt: number
}
export interface NotificationList {
  notifications: NotificationView[]
  unread: number
}
export interface SetupStatus {
  needsSetup: boolean
}
export interface SetupInput {
  email: string
  name: string
  password: string
  siteTitle: string
  theme: 'system' | 'light' | 'dark'
  tokenizer: FtsTokenizer
  sampleContent: boolean
  locale?: Locale
}
interface AuthResult {
  token: string
  user: PublicUser
}
export type TotpEnableResult = ({ user: PublicUser } | AuthResult) & { recoveryCodes: string[] }
export interface SetupResult extends AuthResult {
  settings: SiteSettings
  home: Page
  searchIndex: SearchIndexStatus
}
export interface VerificationRequiredResult {
  verificationRequired: true
}
export interface TwoFactorSetupRequiredResult {
  twoFactorSetupRequired: true
  setupToken: string
  user: PublicUser
}

type RawPage = Omit<Page, 'labels' | 'toc'> & { labels: string | string[]; toc: string | TocItem[] }
type RawPageSummary = Omit<PageSummary, 'labels'> & { labels: string | string[] }
type RawAdminPageView = Omit<AdminPageView, 'labels'> & { labels: string | string[] }

const isRawPage = (value: unknown): value is RawPage =>
  isRecord(value)
  && typeof value.id === 'string'
  && typeof value.path === 'string'
  && typeof value.title === 'string'
  && typeof value.content === 'string'
  && typeof value.renderedHtml === 'string'
  && (typeof value.labels === 'string' || isStringArray(value.labels))
  && (typeof value.toc === 'string' || Array.isArray(value.toc))

const pageOf = (page: RawPage): Page => ({
  ...page,
  labels: parseStringArray(page.labels),
  toc: parseToc(page.toc),
})

const pageSummaryOf = (page: RawPageSummary): PageSummary => ({
  ...page,
  labels: parseStringArray(page.labels),
})

const adminPageOf = (page: RawAdminPageView): AdminPageView => ({
  ...page,
  labels: parseStringArray(page.labels),
})

const isPublicSettings = (value: unknown): value is PublicSettings =>
  isRecord(value)
  && typeof value.siteTitle === 'string'
  && typeof value.accentColor === 'string'
  && typeof value.homePath === 'string'
  && Array.isArray(value.navItems)
  && Array.isArray(value.navLinks)

const isSearchResponse = (value: unknown): value is SearchResponse =>
  isRecord(value)
  && typeof value.query === 'string'
  && Array.isArray(value.hits)
  && typeof value.total === 'number'
  && typeof value.limit === 'number'
  && typeof value.offset === 'number'

const isPageEnvelope = (value: unknown): value is { page: RawPage } =>
  isRecord(value) && isRawPage(value.page)

const isPageLookupEnvelope = (value: unknown): value is { page: RawPage; redirectedFrom: string[] } =>
  isRecord(value) && isRawPage(value.page) && isStringArray(value.redirectedFrom)

type ContractMatches<Client, Server> = Client extends Server ? true : false
type AssertContract<T extends true> = T
type ServerShapedPage = Omit<Page, 'labels' | 'toc'> & { labels: string; toc: string }
type ServerShapedPageSummary = Omit<PageSummary, 'labels'> & { labels: string }
type _PageContract = AssertContract<ContractMatches<ServerShapedPage, ServerPage>>
type _PageSummaryContract = AssertContract<ContractMatches<ServerShapedPageSummary, ServerPageSummary>>
type _SearchContract = AssertContract<ContractMatches<SearchResponse, ServerSearchResponse>>
type _GraphContract = AssertContract<ContractMatches<PageGraph, ServerPageGraph>>
type _BacklinkContract = AssertContract<ContractMatches<PageBacklink, ServerPageBacklink>>
type _AssetContract = AssertContract<ContractMatches<AssetView, ServerAssetView>>
type _AttachmentTextContract = AssertContract<ContractMatches<ServerAttachmentTextList, AttachmentTextList>>
type _CommentContract = AssertContract<ContractMatches<PageComment, ServerCommentView>>
type _AdminUserContract = AssertContract<ContractMatches<AdminUserView, ServerAdminUserView>>
type _WebhookDeliveryContract = AssertContract<ContractMatches<WebhookDeliveryView, ServerWebhookDeliveryView>>
type ApiContracts = [
  _PageContract,
  _PageSummaryContract,
  _SearchContract,
  _GraphContract,
  _BacklinkContract,
  _AssetContract,
  _AttachmentTextContract,
  _CommentContract,
  _AdminUserContract,
  _WebhookDeliveryContract,
]
void (0 as unknown as ApiContracts)

/** The server answers with at most 1,000 pages at a time. */
const allPages = async (options: { withoutBaseRows?: boolean } = {}): Promise<PageSummary[]> => {
  const pages = new Map<string, PageSummary>()
  for (let offset = 0; ;) {
    const batch = await call<{ pages: RawPageSummary[]; total: number }>(
      client().api.pages.get({ query: { fields: 'summary', limit: 1_000, offset, ...(options.withoutBaseRows ? { rows: 'exclude' } : {}) } }),
    )
    // A page created in the meantime moves the others along, so one can come twice.
    for (const page of batch.pages) pages.set(page.path, pageSummaryOf(page))
    offset += batch.pages.length
    if (!batch.pages.length || offset >= batch.total) return [...pages.values()]
  }
}

export const Api = {
  health: () => call<{ ok: true; name: string; version: string }>(client().api.health.get()),
  publicSettings: () => call<PublicSettings>(client().api.settings.public.get(), isPublicSettings),
  /** The bytes of a file of this wiki, with the rights of who is signed in. Other hosts are not told who asks. */
  assetBlob: async (url: string): Promise<Blob> => {
    const target = new URL(url, API_BASE_URL)
    const own = target.origin === new URL(API_BASE_URL).origin
    const response = own ? await send(url) : await fetch(target, { credentials: 'omit' })
    if (!response.ok) throw errorOf({ status: response.status, value: null })
    return response.blob()
  },
  unfurl: (url: string) =>
    call<{ preview: LinkPreviewView }>(client().api.unfurl.get({ query: { url } })).then((d) => d.preview),
  youtubeLatest: (channelId: string, limit?: number) =>
    call<{ channel: YoutubeLatestView }>(
      client().api.youtube.latest.get({ query: { channelId, ...(limit ? { limit } : {}) } }),
    ).then((d) => d.channel),
  setupStatus: () => call<SetupStatus>(client().api.setup.status.get()),
  completeSetup: (body: SetupInput) =>
    call<Omit<SetupResult, 'home'> & { home: RawPage }>(client().api.setup.complete.post(body))
      .then((result) => ({ ...result, home: pageOf(result.home) })),
  realtimeTicket: () => call<RealtimeTicket>(client().api.realtime.ticket.post()),
  gitStatus: () => call<GitStatus>(client().api.git.status.get()),
  gitSync: () => call<{ enabled: boolean; pulled: boolean; pushed: boolean; upserted: string[]; deleted: string[] }>(client().api.git.sync.post()),
  notifications: (limit = 50) => call<NotificationList>(client().api.notifications.get({ query: { limit } })),
  markNotificationsRead: (id?: string) => call<{ readAt: number }>(client().api.notifications.read.post({ id })),
  pageWatch: (path: string) => call<{ path: string; watching: boolean }>(client().api.page.watch.get({ query: { path } })),
  setPageWatch: (path: string, watching: boolean) => call<{ path: string; watching: boolean }>(client().api.page.watch.post({ path, watching })),

  // Auth
  register: (body: { email: string; name: string; password: string }) =>
    call<AuthResult | VerificationRequiredResult>(client().api.auth.register.post(body)),
  login: (body: { email: string; password: string; totpCode?: string }) =>
    call<AuthResult | TwoFactorSetupRequiredResult>(client().api.auth.login.post(body)),
  forgotPassword: (email: string) =>
    call<{ ok: true }>(client().api.auth.forgot.post({ email })),
  resetPassword: (token: string, password: string) =>
    call<{ userId: string }>(client().api.auth.reset.post({ token, password })),
  verifyEmail: (token: string) =>
    call<{ userId: string }>(client().api.auth.email.verify.post({ token })),
  requestEmailVerification: () =>
    call<{ sent: boolean }>(client().api.auth.email.verification.post()),
  me: () => call<{ user: PublicUser }>(client().api.auth.me.get()).then((d) => d.user),
  preferences: () =>
    call<{ preferences: UserPreferenceMap }>(client().api.me.preferences.get()).then((d) => d.preferences),
  updatePreferences: (preferences: UserPreferenceMap) =>
    call<{ preferences: UserPreferenceMap }>(client().api.me.preferences.put({ preferences })).then((d) => d.preferences),
  updateProfile: (body: {
    name?: string
    bio?: string
    coverUrl?: string
    links?: ProfileLink[]
    favoritePages?: string[]
  }) =>
    call<{ user: PublicUser }>(client().api.auth.profile.put(body)).then((d) => d.user),
  userProfile: (id: string) =>
    call<UserProfileResponse>(client().api.users({ id }).profile.get({ query: { fields: 'summary' } })),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    call<{ user: PublicUser }>(client().api.auth.password.put(body)).then((d) => d.user),
  authProviders: () =>
    call<{ providers: PublicAuthProvider[] }>(client().api.auth.providers.get()).then((d) => d.providers),
  /**
   * Whether this browser is the one that the server gave this session token to.
   * Asked of the page's own address, which is where the sign-in came back to.
   */
  acceptHandover: async (token: string): Promise<boolean> =>
    (await fetch(new URL('/api/auth/handover', window.location.origin), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    })).ok,
  /** Providers that sign in addresses of this domain. */
  authDiscovery: (email: string) =>
    call<{ providers: string[] }>(client().api.auth.discovery.get({ query: { email } })).then((d) => d.providers),
  ldapLogin: (provider: string, body: { username: string; password: string; totpCode?: string }) =>
    call<AuthResult | TwoFactorSetupRequiredResult>(client().api.auth.ldap({ provider }).login.post(body)),
  totpSetup: (setupToken?: string) =>
    call<{ secret: string; otpauthUrl: string }>(client().api.auth.totp.setup.post(setupToken ? { setupToken } : undefined)),
  totpEnable: (code: string, setupToken?: string) =>
    call<TotpEnableResult>(client().api.auth.totp.enable.post(setupToken ? { code, setupToken } : { code })),
  totpRecoveryCodes: (code: string) =>
    call<{ recoveryCodes: string[] }>(client().api.auth.totp['recovery-codes'].post({ code })).then((d) => d.recoveryCodes),
  totpDisable: (code?: string) =>
    call<{ user: PublicUser }>(client().api.auth.totp.disable.post({ code })).then((d) => d.user),
  passkeys: () =>
    call<{ passkeys: PasskeyView[] }>(client().api.auth.passkeys.get()).then((d) => d.passkeys),
  passkeyRegistrationOptions: () =>
    call<{ options: unknown }>(client().api.auth.passkeys.register.options.post()).then((d) => d.options),
  passkeyVerifyRegistration: (response: RegistrationResponseJSON, name?: string) =>
    call<{ passkey: PasskeyView }>(client().api.auth.passkeys.register.verify.post({ response, name })).then((d) => d.passkey),
  passkeyDelete: (id: string) =>
    call<{ id: string }>(client().api.auth.passkeys({ id }).delete()),
  passkeyLoginOptions: (email?: string) =>
    call<{ options: unknown }>(client().api.auth.passkeys.login.options.post({ email })).then((d) => d.options),
  passkeyLoginVerify: (response: AuthenticationResponseJSON) =>
    call<AuthResult & { passkey: PasskeyView }>(client().api.auth.passkeys.login.verify.post({ response })),

  // Pages
  listPages: allPages,
  /** The browser opens this address itself and cannot send our sign-in, so a one-time ticket goes along. */
  pageExportUrl: async (path: string, format: PageExportFormat, options: { expandSynced?: boolean } = {}): Promise<string> => {
    const url = new URL('/api/export/page', API_BASE_URL)
    // The words that the wiki adds to a file are written in the language of the person who asks for it.
    url.search = new URLSearchParams({ path, format, lang: activeLocale(), ...(options.expandSynced ? { synced: 'expand' } : {}) }).toString()
    if (getToken()) url.searchParams.set('ticket', (await Api.realtimeTicket()).ticket)
    return url.href
  },
  trashPages: () => call<{ pages: RawPageSummary[] }>(client().api.pages.trash.get({ query: { limit: 1_000 } })).then((d) => d.pages.map(pageSummaryOf)),
  getPageResult: (path: string) =>
    call<{ page: RawPage; redirectedFrom: string[]; review?: ReviewSummary | null }>(client().api.page.get({ query: { path } }), isPageLookupEnvelope)
      .then((result): PageLookup => ({ ...result, page: pageOf(result.page) })),
  getPage: (path: string) =>
    Api.getPageResult(path).then((d) => d.page),
  /** `pageId` names a page below the shared one. */
  sharedPage: (token: string, pageId?: string) =>
    call<Omit<SharedPage, 'page'> & { page: RawPage }>(
      pageId ? client().api.shared({ token }).pages({ id: pageId }).get() : client().api.shared({ token }).get(),
    ).then((result) => ({ ...result, page: pageOf(result.page) })),
  /** Where a file of a shared page is read through its link. Other addresses stay as they are. */
  sharedAssetUrl: (token: string, url: string): string =>
    url.startsWith('/assets/') ? new URL(`/api/shared/${encodeURIComponent(token)}${url}`, API_BASE_URL).href : url,
  currentPageShare: (path: string) =>
    call<CurrentPageShare>(client().api.page.share.get({ query: { path } })),
  createPageShare: (path: string, options: PageShareOptions = {}) =>
    call<{ share: PageShareView }>(client().api.page.share.post({ path, ...options })).then((d) => d.share),
  updatePageShare: (token: string, options: PageShareOptions) =>
    call<{ share: PageShareView }>(client().api.page.share({ token }).patch(options)).then((d) => d.share),
  rotatePageShare: (token: string) =>
    call<{ share: PageShareView }>(client().api.page.share({ token }).rotate.post()).then((d) => d.share),
  revokePageShare: (token: string) =>
    call<{ share: PageShareView }>(client().api.page.share({ token }).delete()).then((d) => d.share),
  pageAccess: (path: string) =>
    call<{ access: RestrictionView }>(client().api.page.access.get({ query: { path } })).then((d) => d.access),
  /** Without an input the question is what taking the restriction away would do. */
  previewPageAccess: (path: string, input: RestrictionInput | null) =>
    call<{ impact: RestrictionImpact }>(client().api.page.access.preview.post({ path, ...input })).then((d) => d.impact),
  restrictPage: (path: string, input: RestrictionInput, confirm: boolean) =>
    call<{ access: RestrictionView }>(client().api.page.access.put({ path, ...input, confirm })).then((d) => d.access),
  unrestrictPage: (path: string, confirm: boolean) =>
    call<{ access: RestrictionView }>(client().api.page.access.delete(null, {
      query: { path, ...(confirm ? { confirm: 'true' } : {}) },
    })).then((d) => d.access),
  pageAccessCandidates: (path: string) =>
    call<{ subjects: RestrictionSubjectView[] }>(client().api.page.access.candidates.get({ query: { path } })).then((d) => d.subjects),
  /** `userId` null asks about visitors who are not signed in. */
  explainPageAccess: (path: string, userId: string | null) =>
    call<{ check: AccessCheck }>(client().api.page.access.explain.get({ query: { path, ...(userId ? { userId } : {}) } })).then((d) => d.check),
  createPage: (body: {
    path: string
    title: string
    content: string
    description?: string
    icon?: string
    coverUrl?: string
    coverPosition?: string
    labels?: string[]
    status?: Page['status']
    ownerId?: string | null
    reviewAt?: number | null
    publishAt?: number | null
    locale?: string | null
    navOrder?: number | null
    pinned?: boolean
  }) =>
    call<{ page: RawPage }>(client().api.pages.post(body), isPageEnvelope).then((d) => pageOf(d.page)),
  copyPage: (fromPath: string, newPath: string, keepStatus = false) =>
    call<{ page: RawPage }>(client().api.page.copy.post({ fromPath, newPath, keepStatus }), isPageEnvelope).then((d) => pageOf(d.page)),
  updatePage: (path: string, body: {
    title?: string
    content?: string
    description?: string
    icon?: string
    coverUrl?: string
    coverPosition?: string
    labels?: string[]
    status?: Page['status']
    ownerId?: string | null
    reviewAt?: number | null
    publishAt?: number | null
    locale?: string | null
    navOrder?: number | null
    pinned?: boolean
    expectedUpdatedAt?: number | null
    collabSession?: string
  }) =>
    call<{ page: RawPage }>(client().api.page.put(body, { query: { path } }), isPageEnvelope).then((d) => pageOf(d.page)),
  restoreRevision: (path: string, revisionId: string) =>
    call<{ page: RawPage }>(client().api.page['restore-revision'].post({ path, revisionId }), isPageEnvelope).then((d) => pageOf(d.page)),
  archivePage: (path: string) =>
    call<{ page: RawPage }>(client().api.page.archive.post({ path }), isPageEnvelope).then((d) => pageOf(d.page)),
  restorePage: (path: string) =>
    call<{ page: RawPage }>(client().api.page.restore.post({ path }), isPageEnvelope).then((d) => pageOf(d.page)),
  purgePage: (path: string) =>
    call<{ path: string }>(client().api.page.purge.delete(null, { query: { path } })),
  movePage: (oldPath: string, newPath: string) =>
    call<{ page: RawPage }>(client().api.page.move.post({ oldPath, newPath }), isPageEnvelope).then((d) => pageOf(d.page)),
  /** A page with the pages below it. There does not have to be a page at the path itself. */
  movePageTree: (oldPath: string, newPath: string) =>
    call<{ pages: Array<{ path: string }> }>(client().api.page.move.post({ oldPath, newPath, subtree: true })).then((d) => d.pages.length),
  previewMove: (oldPath: string, newPath: string, subtree: boolean) =>
    call<{ preview: MovePreview }>(client().api.page.move.preview.post({ oldPath, newPath, subtree })).then((d) => d.preview),
  copyPageTree: (fromPath: string, newPath: string) =>
    call<{ pages: Array<{ path: string }> }>(client().api.page.copy.post({ fromPath, newPath, subtree: true })).then((d) => d.pages.length),
  previewCopy: (fromPath: string, newPath: string, subtree: boolean) =>
    call<{ preview: CopyPreview }>(client().api.page.copy.preview.post({ fromPath, newPath, subtree })).then((d) => d.preview),
  deletePage: (path: string) =>
    call<{ path: string }>(client().api.page.delete(null, { query: { path } })),
  graph: () => call<PageGraph>(client().api.graph.get()),
  spaces: (state?: 'deleted') =>
    call<{ spaces: SpaceView[] }>(client().api.spaces.get({ query: { limit: 1_000, ...(state ? { state } : {}) } })).then((d) => d.spaces),
  space: (key: string) => call<{ space: SpaceView }>(client().api.spaces({ key }).get()).then((d) => d.space),
  createSpace: (body: SpaceDetails & { key?: string; name: string }) =>
    call<{ space: SpaceView }>(client().api.spaces.post(body)).then((d) => d.space),
  openPersonalSpace: (name?: string) =>
    call<{ space: SpaceView; created: boolean }>(client().api.spaces.personal.post(name ? { name } : {})),
  updateSpace: (key: string, body: SpaceDetails & { ownerId?: string | null }) =>
    call<{ space: SpaceView }>(client().api.spaces({ key }).patch(body)).then((d) => d.space),
  orderSpaces: (keys: string[]) => call<{ spaces: SpaceView[] }>(client().api.spaces.order.put({ keys })).then((d) => d.spaces),
  archiveSpace: (key: string) => call<{ space: SpaceView }>(client().api.spaces({ key }).archive.post()).then((d) => d.space),
  unarchiveSpace: (key: string) => call<{ space: SpaceView }>(client().api.spaces({ key }).unarchive.post()).then((d) => d.space),
  deleteSpace: (key: string) => call<{ space: SpaceView }>(client().api.spaces({ key }).delete()).then((d) => d.space),
  restoreSpace: (key: string) => call<{ space: SpaceView }>(client().api.spaces({ key }).restore.post()).then((d) => d.space),
  purgeSpace: (key: string) => call<{ key: string; pages: number }>(client().api.spaces({ key }).purge.delete()),
  spaceMembers: (key: string) =>
    call<{ members: SpaceMemberView[] }>(client().api.spaces({ key }).members.get()).then((d) => d.members),
  spaceCandidates: (key: string) =>
    call<{ candidates: SpaceSubjectView[] }>(client().api.spaces({ key }).candidates.get()).then((d) => d.candidates),
  setSpaceMember: (key: string, member: SpaceSubject, role: SpaceMemberView['role']) =>
    call<{ members: SpaceMemberView[] }>(client().api.spaces({ key }).members.put({ ...member, role })).then((d) => d.members),
  removeSpaceMember: (key: string, { subjectType, subjectId }: SpaceSubject) =>
    call<{ members: SpaceMemberView[] }>(client().api.spaces({ key }).members.delete(null, {
      query: { subjectType, ...(subjectId ? { subjectId } : {}) },
    })).then((d) => d.members),
  exportSpace: (key: string, format: 'json' | 'zip') => download(`/api/spaces/${encodeURIComponent(key)}/export?format=${format}`),
  importSpace: (key: string, manifest: { pages: SiteManifestPage[]; bases?: SiteManifestBase[]; restrictions?: SiteManifestRestriction[] }, conflictPolicy: 'upsert' | 'skip') =>
    call<BackupImportResult>(client().api.spaces({ key }).import.post({
      pages: manifest.pages,
      ...(manifest.bases ? { bases: manifest.bases } : {}),
      // Without them the restored pages would be open to everybody who can open their space.
      ...(manifest.restrictions ? { restrictions: manifest.restrictions } : {}),
      conflictPolicy,
    })),
  abandonedSpaces: () =>
    call<{ spaces: AbandonedSpace[] }>(client().api.admin['personal-spaces'].get()).then((d) => d.spaces),
  handOverSpace: (key: string, toPath: string) =>
    call<{ pages: string[] }>(client().api.admin['personal-spaces']({ key })['hand-over'].post({ toPath })).then((d) => d.pages),
  deleteAbandonedSpace: (key: string) =>
    call<{ pages: number }>(client().api.admin['personal-spaces']({ key }).delete()),
  events: () =>
    call<{ events: ExtractedCalendarEvent[] }>(client().api.events.index.get()).then((d) => d.events),
  labels: () => call<{ labels: LabelCount[] }>(client().api.labels.get()).then((d) => d.labels),
  brokenLinks: () =>
    call<{ links: BrokenLink[] }>(client().api.links.broken.get()).then((d) => d.links),
  recentChanges: (limit?: number, before?: number) =>
    call<{ changes: RecentChange[] }>(client().api.changes.get({ query: { ...(limit ? { limit } : {}), ...(before ? { before } : {}) } })).then(
      (d) => d.changes,
    ),
  popularPages: (days?: number, limit?: number) =>
    call<{ pages: Array<Omit<PopularPage, 'labels'> & { labels: string | string[] }> }>(
      client().api.pages.popular.get({ query: { fields: 'summary', ...(days ? { days } : {}), ...(limit ? { limit } : {}) } }),
    ).then((d) => d.pages.map((page) => ({ ...page, labels: parseStringArray(page.labels) }))),
  pageInsights: (path: string) =>
    call<PageInsight>(client().api.page.insights.get({ query: { path } })),
  redirects: () =>
    call<{ redirects: PageRedirectView[] }>(client().api.redirects.get()).then((d) => d.redirects),
  createRedirect: (fromPath: string, toPath: string) =>
    call<{ redirect: PageRedirectView }>(client().api.redirects.post({ fromPath, toPath })).then((d) => d.redirect),
  deleteRedirect: (fromPath: string) =>
    call<{ fromPath: string }>(client().api.redirects.delete(null, { query: { fromPath } })),
  backlinks: (path: string) =>
    call<{ backlinks: PageBacklink[] }>(client().api.page.backlinks.get({ query: { path } })).then(
      (d) => d.backlinks,
    ),
  history: (path: string) =>
    call<{ revisions: PageRevision[] }>(client().api.page.history.get({ query: { path } })).then(
      (d) => d.revisions,
    ),
  comments: (path: string) =>
    call<{ comments: PageComment[]; policy: CommentPolicyView }>(client().api.page.comments.get({ query: { path } })),
  createComment: (path: string, body: string, about: { threadId?: string; anchor?: CommentPlace } = {}) =>
    call<{ comment: PageComment }>(client().api.page.comments.post({ path, body, ...about })).then(
      (d) => d.comment,
    ),
  updateComment: (id: string, body: string) =>
    call<{ comment: PageComment }>(client().api.page.comments({ id }).put({ body })).then((d) => d.comment),
  resolveComment: (id: string) =>
    call<{ comment: PageComment }>(client().api.page.comments({ id }).resolve.post()).then((d) => d.comment),
  reopenComment: (id: string) =>
    call<{ comment: PageComment }>(client().api.page.comments({ id }).reopen.post()).then((d) => d.comment),
  attachComment: (id: string, place: CommentPlace) =>
    call<{ comment: PageComment }>(client().api.page.comments({ id }).anchor.put(place)).then((d) => d.comment),
  mentions: (path: string, q: string, where: 'page' | 'comment') =>
    call<MentionSuggestions>(client().api.mentions.get({ query: { path, q, in: where } })),
  deleteComment: (id: string) =>
    call<{ id: string }>(client().api.page.comments({ id }).delete()),
  templates: () =>
    call<{ templates: PageTemplate[] }>(client().api.templates.get()).then((d) => d.templates),
  createTemplate: (body: {
    name?: string
    description?: string
    icon?: string
    content?: string
    metadata?: PageTemplateMetadata | null
  }) =>
    call<{ template: PageTemplate }>(client().api.templates.post(body)).then((d) => d.template),
  updateTemplate: (id: string, body: {
    name?: string
    description?: string
    icon?: string
    content?: string
    metadata?: PageTemplateMetadata | null
  }) =>
    call<{ template: PageTemplate }>(client().api.templates({ id }).put(body)).then((d) => d.template),
  deleteTemplate: (id: string) =>
    call<{ id: string }>(client().api.templates({ id }).delete()),
  exportSite: (withPersonalSpaces = false) => call<{
    manifestVersion: number
    exportedAt: string
    pages: Array<{
      path: string
      title: string
      description: string
      icon: string
      coverUrl: string
      coverPosition: string
      content: string
      labels: string
      status: Page['status']
      ownerId: string | null
      reviewAt: number | null
      publishAt: number | null
      navOrder: number | null
      pinned: boolean
      spaceKey: string
      locale: string
      createdAt: number
      updatedAt: number
    }>
    assets: AssetView[]
  }>(client().api.export.site.get({ query: { format: 'json', ...(withPersonalSpaces ? { personalSpaces: 'include' as const } : {}) } })),
  exportSiteZip: (withPersonalSpaces = false) =>
    download(`/api/export/site?format=zip${withPersonalSpaces ? '&personalSpaces=include' : ''}`),
  importSite: (manifest: { pages: SiteManifestPage[]; spaces?: SiteManifestSpace[]; bases?: SiteManifestBase[]; restrictions?: SiteManifestRestriction[] }, conflictPolicy: 'upsert' | 'skip' = 'upsert') =>
    call<BackupImportResult>(client().api.import.site.post({
      pages: manifest.pages,
      ...(manifest.spaces ? { spaces: manifest.spaces } : {}),
      ...(manifest.bases ? { bases: manifest.bases } : {}),
      ...(manifest.restrictions ? { restrictions: manifest.restrictions } : {}),
      conflictPolicy,
    })),
  importBulk: (files: File[]) =>
    call<{ results: Array<{ file: string; path: string; ok: boolean; error?: string }> }>(client().api.import.bulk.post({ files })),
  importMarkdown: (body: {
    path: string
    title?: string
    description?: string
    icon?: string
    coverUrl?: string
    coverPosition?: string
    content: string
    labels?: string[]
    status?: Page['status']
    locale?: string | null
    navOrder?: number | null
    pinned?: boolean
  }) =>
    call<{ page: RawPage }>(client().api.import.markdown.post(body), isPageEnvelope).then((d) => pageOf(d.page)),
  /** `path` is where the file is used, which decides the space it belongs to. */
  uploadAsset: (file: File, folder?: string, path?: string) =>
    call<AssetUpload>(client().api.assets.post({ file, folder, path })),
  listAssets: (folder?: string, q?: string) =>
    call<{ assets: AssetView[] }>(client().api.assets.get({ query: { ...(folder ? { folder } : {}), ...(q ? { q } : {}), limit: 1_000 } })).then((d) => d.assets),
  assetFolders: () =>
    call<{ folders: string[] }>(client().api.assets.folders.get()).then((d) => d.folders),
  trashAssets: () => call<{ assets: AssetView[] }>(client().api.assets.trash.get({ query: { limit: 1_000 } })).then((d) => d.assets),
  assetUsage: (path?: string) =>
    call<{ usage: AssetUsage[] }>(client().api.assets.usage.get({ query: path ? { path } : {} })).then(
      (d) => d.usage,
    ),
  orphanAssets: () =>
    call<{ assets: AssetView[] }>(client().api.assets.orphans.get()).then((d) => d.assets),
  deleteOrphanAssets: (ids: string[]) =>
    call<{ assets: AssetView[]; skipped: number }>(client().api.assets.orphans.delete.post({ ids })),
  deleteAsset: (id: string) =>
    call<{ asset: AssetView }>(client().api.assets({ id }).delete()).then((d) => d.asset),
  restoreAsset: (id: string) =>
    call<{ asset: AssetView }>(client().api.assets({ id }).restore.post()).then((d) => d.asset),
  purgeAsset: (id: string) =>
    call<{ asset: AssetView }>(client().api.assets({ id }).purge.delete()).then((d) => d.asset),
  updateAsset: (id: string, body: { filename?: string; folder?: string }) =>
    call<{ asset: AssetView }>(client().api.assets({ id }).patch(body)).then((d) => d.asset),
  renameAsset: (id: string, filename: string) =>
    Api.updateAsset(id, { filename }),

  syncedBlocks: {
    /** What these references show to who is signed in. */
    resolve: (blocks: SyncedRef[]) =>
      call<{ blocks: SyncedBlockAnswer[] }>(client().api['synced-blocks'].resolve.post({ blocks })).then((d) => d.blocks),
    /** The blocks that a page offers, and where each is shown. */
    ofPage: (path: string) => call<PageSyncedBlocks>(client().api['synced-blocks'].get({ query: { path } })),
    /** The pages that this person can open that show blocks of these pages: how many, and some names. */
    impact: (paths: readonly string[], options: { subtree?: boolean; blocks?: readonly string[] } = {}) =>
      call<SyncedImpact>(client().api['synced-blocks'].impact.post({
        paths: [...paths], subtree: options.subtree, ...(options.blocks ? { blocks: [...options.blocks] } : {}),
      })),
    /** Blocks to show in the page `except`, which is the one being written. */
    search: (words: string, except?: string) =>
      call<FoundSyncedBlocks>(client().api['synced-blocks'].search.get({ query: { q: words, ...(except ? { except } : {}) } })),
  },
  // Bases
  /** Sending a Base to Notion. For administrators. */
  notionSend: {
    status: (id: string) => call<NotionSendStatus>(client().api.admin.bases({ id }).notion.get()),
    preview: (id: string, body: { token: string; parent: string }) =>
      call<NotionPreview>(client().api.admin.bases({ id }).notion.preview.post(body)),
    send: (id: string, body: { token: string; parent: string; confirm: string }) =>
      call<NotionSendStatus>(client().api.admin.bases({ id }).notion.send.post(body)),
    stop: (id: string) => call<NotionSendStatus>(client().api.admin.bases({ id }).notion.stop.post()),
  },
  bases: {
    list: () => call<{ bases: BaseSummary[] }>(client().api.bases.get()).then((d) => d.bases),
    get: (id: string) => call<{ base: BaseDetail }>(client().api.bases({ id }).get()).then((d) => d.base),
    ofPage: (path: string) => call<PageBases>(client().api.page.bases.get({ query: { path } })),
    create: (body: { page: string; name?: string; kind?: 'page' | 'inline'; viewName?: string; properties?: PropertyBody[] }) =>
      call<{ base: BaseDetail }>(client().api.bases.post(body)).then((d) => d.base),
    update: (id: string, body: {
      name?: string; description?: string; kind?: 'page' | 'inline'; lifecycle?: 'active' | 'archived'; locked?: boolean; defaultTemplate?: string | null
      rowLayout?: readonly RowLayoutEntry[]; expectedRowLayout?: readonly RowLayoutEntry[]
    }) =>
      call<{ base: BaseDetail }>(client().api.bases({ id }).patch(body)).then((d) => d.base),
    remove: (id: string) => call<{ id: string }>(client().api.bases({ id }).delete()),

    audience: (id: string, propertyId: string) => call<PropertyAudience>(client().api.bases({ id }).properties({ propertyId }).access.get()),
    addProperty: (id: string, body: PropertyBody & { after?: string | null; expectedVersion: number }) =>
      call<PropertyChange>(client().api.bases({ id }).properties.post(body)),
    updateProperty: (id: string, propertyId: string, body: PropertyPatchBody) =>
      call<PropertyChange>(client().api.bases({ id }).properties({ propertyId }).patch(body)),
    removeProperty: (id: string, propertyId: string, expectedVersion: number) =>
      call<{ base: BaseDetail }>(client().api.bases({ id }).properties({ propertyId }).delete(undefined, { query: { expectedVersion } })).then((d) => d.base),

    view: (viewId: string) => call<{ base: BaseDetail; view: BaseView }>(client().api['base-views']({ viewId }).get()),
    addView: (id: string, body: { name: string; type?: string; config?: ViewConfig; page?: string; copyOf?: string }) =>
      call<{ view: BaseView }>(client().api.bases({ id }).views.post(body)).then((d) => d.view),
    updateView: (viewId: string, body: { name?: string; type?: string; config?: ViewConfig; after?: string | null; expectedVersion: number }) =>
      call<{ view: BaseView }>(client().api['base-views']({ viewId }).patch(body)).then((d) => d.view),
    removeView: (viewId: string) => call<{ id: string }>(client().api['base-views']({ viewId }).delete()),

    query: (id: string, body: BaseQueryBody) => call<BaseQueryAnswer>(client().api.bases({ id }).query.post(body)),
    people: (id: string, q: string) => call<{ people: { id: string; name: string }[] }>(client().api.bases({ id }).people.get({ query: { q } })).then((d) => d.people),
    pages: (id: string, q: string) =>
      call<{ pages: { id: string; path: string; title: string; icon: string }[] }>(client().api.bases({ id }).pages.get({ query: { q } })).then((d) => d.pages),

    row: (id: string, rowId: string) => call<BaseRowAnswer>(client().api.bases({ id }).rows({ rowId }).get()),
    addRow: (id: string, body: { title: string; content?: string; values?: Record<string, Json>; after?: string | null; template?: string | null }) =>
      call<BaseRowAnswer>(client().api.bases({ id }).rows.post(body)),
    templates: (id: string) => call<BaseTemplates>(client().api.bases({ id }).templates.get()),
    addTemplate: (id: string, body: BaseTemplateBody & { name: string }) =>
      call<{ template: BaseTemplate; references: BaseReferences }>(client().api.bases({ id }).templates.post(body)),
    updateTemplate: (id: string, templateId: string, body: BaseTemplateBody) =>
      call<{ template: BaseTemplate; references: BaseReferences }>(client().api.bases({ id }).templates({ templateId }).patch(body)),
    removeTemplate: (id: string, templateId: string) => call<{ id: string }>(client().api.bases({ id }).templates({ templateId }).delete()),
    pressButton: (id: string, rowId: string, propertyId: string, requestId: string) =>
      call<BaseButtonAnswer>(client().api.bases({ id }).rows({ rowId }).buttons({ propertyId }).post({ requestId })),
    adoptPage: (id: string, path: string) => call<BaseRowAnswer>(client().api.bases({ id }).rows.adopt.post({ path })),
    updateRow: (id: string, rowId: string, body: { values?: Record<string, Json>; expected?: Record<string, Json>; after?: string | null; before?: string }) =>
      call<BaseRowAnswer>(client().api.bases({ id }).rows({ rowId }).patch(body)),
    releaseRow: (id: string, rowId: string) => call<{ id: string; path: string }>(client().api.bases({ id }).rows({ rowId }).delete()),

    /** The file as it is: reading it as text would take away the mark that tells spreadsheet programs its encoding. */
    exportCsv: async (id: string, body: CsvExportBody): Promise<Blob> => {
      const response = await fetch(new URL(`/api/bases/${encodeURIComponent(id)}/export`, API_BASE_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw errorOf({ status: response.status, value: await response.json().catch(() => null) })
      return await response.blob()
    },
    importCsv: (id: string, body: CsvImportBody) => call<CsvImportAnswer>(client().api.bases({ id }).import.post(body)),

    form: (viewId: string) => call<{ form: FormPublication }>(client().api['base-views']({ viewId }).form.get()).then((d) => d.form),
    openForm: (viewId: string, body: { audience: string; maxAnswers?: number }) =>
      call<{ form: FormPublication }>(client().api['base-views']({ viewId }).form.put(body)).then((d) => d.form),
    closeForm: (viewId: string) => call<{ form: FormPublication }>(client().api['base-views']({ viewId }).form.delete()).then((d) => d.form),

    automations: (id: string) => call<{ automations: AutomationView[]; runs: AutomationRunView[] }>(client().api.bases({ id }).automations.get()),
    addAutomation: (id: string, body: AutomationBody) =>
      call<{ automation: AutomationView }>(client().api.bases({ id }).automations.post(body)).then((d) => d.automation),
    updateAutomation: (id: string, automationId: string, body: AutomationBody) =>
      call<{ automation: AutomationView }>(client().api.bases({ id }).automations({ automationId }).patch(body)).then((d) => d.automation),
    removeAutomation: (id: string, automationId: string) => call<{ id: string }>(client().api.bases({ id }).automations({ automationId }).delete()),
  },

  /** Answering a form, with whatever sign-in there is, which may be none. */
  forms: {
    read: (token: string) => call<{ form: FormToFill }>(client().api.forms({ token }).get()).then((d) => d.form),
    submit: (token: string, body: { ticket: string; values: Record<string, unknown>; website?: string }) =>
      call<{ received: boolean }>(client().api.forms({ token }).post(body)),
  },

  // Search
  search: (
    q: string,
    options: {
      limit?: number
      offset?: number
      scope?: SearchScope
      sort?: SearchSort
      filters?: {
        pathPrefix?: string
        label?: string
        status?: string
        spaceKey?: string
        locale?: string
        author?: string
        updatedAfter?: number
        updatedBefore?: number
        type?: SearchResultType
        fileType?: SearchFileType
      }
    } = {},
  ) =>
    call<SearchResponse>(
      client().api.search.get({
        query: {
          q,
          ...(options.limit ? { limit: options.limit } : {}),
          ...(options.offset ? { offset: options.offset } : {}),
          ...(options.scope ? { scope: options.scope } : {}),
          ...(options.sort ? { sort: options.sort } : {}),
          ...options.filters,
        },
      }),
      isSearchResponse,
    ),

  // AI
  aiStatus: (path?: string) => call<AiStatus>(client().api.ai.status.get({ query: path ? { path } : {} })),
  aiAssist: (body: { action: AiAssistAction; path: string; text: string; instruction?: string; language?: string }, signal?: AbortSignal) =>
    call<AiAssistResult>(client().api.ai.assist.post(body, { fetch: { signal } })),
  aiAsk: (body: { question: string; conversationId?: string; spaceKey?: string; pathPrefix?: string }, signal?: AbortSignal) =>
    call<AiAnswer>(client().api.ai.ask.post(body, { fetch: { signal } })),
  aiSearch: (body: { q: string; spaceKey?: string; pathPrefix?: string }, signal?: AbortSignal) =>
    call<AiSearchResult>(client().api.ai.search.post(body, { fetch: { signal } })),
  aiConversations: () =>
    call<{ conversations: AiConversationSummary[] }>(client().api.ai.conversations.get()).then((d) => d.conversations),
  aiConversation: (id: string) => call<AiConversation>(client().api.ai.conversations({ id }).get()),
  aiDeleteConversation: (id: string) => call<{ ok: true }>(client().api.ai.conversations({ id }).delete()),
  adminAi: () => call<AiAdminView>(client().api.admin.ai.get()),
  adminSetAiEnabled: (enabled: boolean) => call<AiAdminView>(client().api.admin.ai.put({ enabled })),
  adminRebuildAiIndex: () => call<AiAdminView>(client().api.admin.ai.index.post()),

  // Admin
  adminStats: () => call<AdminStats>(client().api.admin.stats.get()),
  adminBackends: () => call<SystemBackendsStatus>(client().api.admin.system.backends.get()),
  adminSearchIndex: () =>
    call<{ searchIndex: SearchIndexStatus }>(client().api.admin['search-index'].get()).then((d) => d.searchIndex),
  adminAttachmentTexts: (query: { state?: AttachmentTextState; limit?: number; offset?: number } = {}) =>
    call<AttachmentTextList>(client().api.admin['attachment-texts'].get({ query })),
  adminRetryAttachmentTexts: (selection: { assetIds: string[] } | { states: AttachmentTextState[] }) =>
    call<{ queued: number }>(client().api.admin['attachment-texts'].retry.post(selection)),
  adminRebuildSearchIndex: (tokenizer: FtsTokenizer = 'trigram') =>
    call<{ searchIndex: SearchIndexStatus }>(
      client().api.admin['search-index'].rebuild.post({ tokenizer }),
    ).then((d) => d.searchIndex),
  adminHistoryStats: () => call<AdminHistoryStats>(client().api.admin.history.get()),
  adminPurgeHistory: (body: { olderThanDays: number; keepLatest: number }) =>
    call<PurgeHistoryResult>(client().api.admin.history.purge.post(body)),
  adminPages: (query: {
    limit?: number
    offset?: number
    status?: string
    label?: string
    spaceKey?: string
    authorId?: string
  } = {}) =>
    call<Omit<AdminPageList, 'pages'> & { pages: RawAdminPageView[] }>(client().api.admin.pages.get({ query }))
      .then((result): AdminPageList => ({ ...result, pages: result.pages.map(adminPageOf) })),
  adminAudit: (query: {
    limit?: number
    offset?: number
    action?: string
    userId?: string
    from?: number
    to?: number
  } = {}) =>
    call<AdminAuditList>(client().api.admin.audit.get({ query })),
  adminAnalytics: () => call<AnalyticsSummary>(client().api.admin.analytics.get()),
  adminUsers: () =>
    call<{ users: AdminUserView[] }>(client().api.admin.users.get({ query: { limit: 1_000 } })).then((d) => d.users),
  adminIdentity: () => call<IdentityOverview>(client().api.admin.identity.get()),
  adminTestDirectory: (provider: string) =>
    call<{ ok: true }>(client().api.admin.identity.ldap({ provider }).test.post()),
  adminSyncDirectory: (provider: string) =>
    call<LdapSyncReport>(client().api.admin.identity.ldap({ provider }).sync.post()),
  adminApproveLinkRequest: (id: string) =>
    call<{ request: IdentityLinkRequestView }>(client().api.admin.identity['link-requests']({ id }).approve.post()),
  adminDismissLinkRequest: (id: string) =>
    call<{ id: string }>(client().api.admin.identity['link-requests']({ id }).delete()),
  adminEndProviderSessions: (provider: string) =>
    call<{ users: number }>(client().api.admin.identity.providers({ provider })['end-sessions'].post()),
  adminGroups: () =>
    call<{ groups: AuthzGroupView[] }>(client().api.admin.groups.get()).then((d) => d.groups),
  adminCreateGroup: (body: { key: string; name: string; description?: string }) =>
    call<{ group: AuthzGroupView }>(client().api.admin.groups.post(body)).then((d) => d.group),
  adminAddUserToGroup: (body: { userId: string; groupKey: string }) =>
    call<{ userId: string; groupKey: string }>(client().api.admin.groups.members.post(body)),
  adminRemoveUserFromGroup: (userId: string, groupKey: string) =>
    call<{ userId: string; groupKey: string }>(
      client().api.admin.groups.members.delete(null, { query: { userId, groupKey } }),
    ),
  pageReview: (path: string) =>
    call<PageReviewView>(client().api.page.review.get({ query: { path } })),
  reviewerCandidates: (path: string) =>
    call<{ reviewers: ReviewerView[] }>(client().api.page.review.reviewers.get({ query: { path } })).then((d) => d.reviewers),
  submitReview: (body: { path: string; expectedUpdatedAt?: number; reviewers?: ReviewerRef[]; message?: string }) =>
    call<{ review: ReviewSummary }>(client().api.page.review.submit.post(body)).then((d) => d.review),
  approveReview: (body: { path: string; revisionId: string; comment?: string }) =>
    call<{ review: ReviewSummary }>(client().api.page.review.approve.post(body)).then((d) => d.review),
  requestReviewChanges: (body: { path: string; revisionId: string; comment: string }) =>
    call<{ review: ReviewSummary }>(client().api.page.review['request-changes'].post(body)).then((d) => d.review),
  withdrawReview: (body: { path: string; revisionId: string; comment?: string }) =>
    call<{ review: ReviewSummary }>(client().api.page.review.withdraw.post(body)).then((d) => d.review),
  revokeApproval: (body: { path: string; revisionId: string; comment: string }) =>
    call<{ review: ReviewSummary }>(client().api.page.review.revoke.post(body)).then((d) => d.review),
  waitingReviews: () =>
    call<{ reviews: WaitingReview[] }>(client().api.reviews.waiting.get()).then((d) => d.reviews),
  adminReviews: (query: {
    show?: ReviewOverviewShow
    state?: string
    spaceKey?: string
    ownerId?: string
    limit?: number
    offset?: number
  } = {}) =>
    call<ReviewOverview>(client().api.admin.reviews.get({ query })),
  adminReviewPolicies: () =>
    call<{ policies: ReviewPolicyView[] }>(client().api.admin['review-policies'].get()).then((d) => d.policies),
  adminSaveReviewPolicy: (body: {
    id?: string
    pathPrefix: string
    requiredApprovals: number
    separateDuties: boolean
    reviewers: ReviewerRef[]
    validDays: number | null
    remindDays: number
  }) =>
    call<{ policy: ReviewPolicyView }>(client().api.admin['review-policies'].post(body)).then((d) => d.policy),
  adminDeleteReviewPolicy: (id: string) =>
    call<{ id: string }>(client().api.admin['review-policies']({ id }).delete()),
  adminPageRules: () =>
    call<{ rules: PageRuleView[] }>(client().api.admin['page-rules'].get()).then((d) => d.rules),
  adminCreatePageRule: (body: {
    subjectType: PageRuleView['subjectType']
    subjectId?: string | null
    action: PageRuleView['action']
    effect: PageRuleView['effect']
    matcher: PageRuleView['matcher']
    pattern: string
  }) =>
    call<{ rule: PageRuleView }>(client().api.admin['page-rules'].post(body)).then((d) => d.rule),
  adminDeletePageRule: (id: string) =>
    call<{ id: string }>(client().api.admin['page-rules']({ id }).delete()),
  adminApiKeys: () =>
    call<{ apiKeys: ApiKeyView[] }>(client().api.admin['api-keys'].get()).then((d) => d.apiKeys),
  adminCreateApiKey: (body: { name: string; role?: Role; expiresAt?: number | null }) =>
    call<{ apiKey: ApiKeyView; secret: string }>(client().api.admin['api-keys'].post(body)),
  adminRevokeApiKey: (id: string) =>
    call<{ apiKey: ApiKeyView }>(client().api.admin['api-keys']({ id }).delete()).then((d) => d.apiKey),
  adminPersonalApiKeys: () =>
    call<{ apiKeys: OwnedPersonalApiKeyView[] }>(client().api.admin['personal-api-keys'].get()).then((d) => d.apiKeys),
  adminRevokePersonalApiKey: (id: string) =>
    call<{ apiKey: OwnedPersonalApiKeyView }>(client().api.admin['personal-api-keys']({ id }).delete()).then((d) => d.apiKey),
  personalApiKeys: () =>
    call<{ apiKeys: PersonalApiKeyView[] }>(client().api.me['api-keys'].get()).then((d) => d.apiKeys),
  createPersonalApiKey: (body: { name: string; scopes: ApiKeyScope[]; expiresAt: number | null }) =>
    call<{ apiKey: PersonalApiKeyView; secret: string }>(client().api.me['api-keys'].post(body)),
  rotatePersonalApiKey: (id: string) =>
    call<{ apiKey: PersonalApiKeyView; secret: string }>(client().api.me['api-keys']({ id }).rotate.post()),
  revokePersonalApiKey: (id: string) =>
    call<{ apiKey: PersonalApiKeyView }>(client().api.me['api-keys']({ id }).delete()).then((d) => d.apiKey),
  adminWebhooks: () =>
    call<{ webhooks: WebhookSubscriptionView[] }>(client().api.admin.webhooks.get()).then((d) => d.webhooks),
  adminCreateWebhook: (body: {
    name?: string
    targetUrl: string
    secret: string
    eventTypes: string[]
    enabled?: boolean
  }) =>
    call<{ webhook: WebhookSubscriptionView }>(client().api.admin.webhooks.post(body)).then((d) => d.webhook),
  adminUpdateWebhook: (id: string, body: Partial<{
    name: string
    targetUrl: string
    secret: string
    eventTypes: string[]
    enabled: boolean
  }>) =>
    call<{ webhook: WebhookSubscriptionView }>(client().api.admin.webhooks({ id }).put(body)).then((d) => d.webhook),
  adminDeleteWebhook: (id: string) =>
    call<{ id: string }>(client().api.admin.webhooks({ id }).delete()),
  adminWebhookDeliveries: (status?: WebhookDeliveryView['status']) =>
    call<{ deliveries: WebhookDeliveryView[] }>(
      client().api.admin.webhooks.deliveries.get({ query: { status } }),
    ).then((d) => d.deliveries),
  installOfficialDocs: () =>
    call<{ version: string; results: Array<{ path: string; created: boolean }> }>(
      client().api.import['official-docs'].post(),
    ),
  adminRetryWebhookDelivery: (id: string) =>
    call<{ delivery: WebhookDeliveryView }>(
      client().api.admin.webhooks.deliveries({ id }).retry.post(),
    ).then((d) => d.delivery),
  adminAutomationRules: () =>
    call<{ rules: AutomationRuleView[] }>(client().api.admin['automation-rules'].get()).then((d) => d.rules),
  adminCreateAutomationRule: (body: AutomationRuleInput) =>
    call<{ rule: AutomationRuleView }>(client().api.admin['automation-rules'].post(body)).then((d) => d.rule),
  adminUpdateAutomationRule: (id: string, body: Partial<Omit<AutomationRuleInput, 'type'>>) =>
    call<{ rule: AutomationRuleView }>(client().api.admin['automation-rules']({ id }).put(body)).then((d) => d.rule),
  adminDeleteAutomationRule: (id: string) =>
    call<{ id: string }>(client().api.admin['automation-rules']({ id }).delete()),
  adminSetRole: (userId: string, role: 'admin' | 'editor' | 'viewer') =>
    call<{ user: AdminUserView }>(client().api.admin.users.role.put({ userId, role })).then(
      (d) => d.user,
    ),
  adminSetPassword: (userId: string, password: string) =>
    call<{ user: AdminUserView }>(client().api.admin.users.password.put({ userId, password })).then(
      (d) => d.user,
    ),
  adminDeactivateUser: (userId: string) =>
    call<{ user: AdminUserView }>(client().api.admin.users.deactivate.post({ userId })).then(
      (d) => d.user,
    ),
  adminUpdateSettings: (body: SettingsPatch) =>
    call<{ settings: SiteSettings }>(client().api.admin.settings.put(body)).then((d) => d.settings),

  adminMigrationIdentities: (query: { limit?: number; offset?: number } = {}) =>
    call<MigrationIdentityList>(client().api.admin['migration-identities'].get({ query })),
  adminMapMigrationIdentity: (id: string, userId: string | null) =>
    call<{ id: string; userId: string | null }>(client().api.admin['migration-identities']({ id }).put({ userId })),
  adminMigrationGroups: (query: { limit?: number; offset?: number } = {}) =>
    call<MigrationGroupList>(client().api.admin['migration-groups'].get({ query })),
  adminMapMigrationGroup: (id: string, groupKey: string | null) =>
    call<{ id: string; groupKey: string | null }>(client().api.admin['migration-groups']({ id }).put({ groupKey })),
  adminMigrationSources: () =>
    call<{ sources: MigrationAdapterView[]; imported: MigrationImportedView[]; guestsRead: boolean }>(client().api.admin['migration-sources'].get()),
  adminMigrations: (query: { limit?: number; offset?: number } = {}) =>
    call<{ total: number; jobs: MigrationJobView[] }>(client().api.admin.migrations.get({ query })),
  adminMigration: (id: string) =>
    call<{ job: MigrationJobDetails }>(client().api.admin.migrations({ id }).get()).then((d) => d.job),
  adminCreateMigration: (body: MigrationJobInput) =>
    call<{ job: MigrationJobDetails }>(client().api.admin.migrations.post(body)).then((d) => d.job),
  adminUploadMigrationPart: async (id: string, offset: number, part: Blob, signal?: AbortSignal): Promise<MigrationJobDetails> => {
    const response = await send(`/api/admin/migrations/${id}/source?offset=${offset}`, {
      method: 'PUT', body: part, signal, headers: { 'content-type': 'application/octet-stream' },
    })
    return (await response.json() as { job: MigrationJobDetails }).job
  },
  adminMigrationStep: (id: string, step: 'check' | 'prepare' | 'cancel' | 'resume' | 'roll-back') =>
    call<{ job: MigrationJobDetails }>(client().api.admin.migrations({ id })[step].post()).then((d) => d.job),
  adminApplyMigration: (id: string, backupConfirmed: boolean) =>
    call<{ job: MigrationJobDetails }>(client().api.admin.migrations({ id }).apply.post({ backupConfirmed })).then((d) => d.job),
  adminDeleteMigration: (id: string) =>
    call<{ id: string }>(client().api.admin.migrations({ id }).delete()),
  adminMigrationItems: (id: string, query: MigrationItemQuery = {}) =>
    call<{ items: MigrationItemView[] }>(client().api.admin.migrations({ id }).items.get({ query })).then((d) => d.items),
  adminDecideMigrationItem: (id: string, itemId: string, body: { included?: boolean; path?: string; resolution?: 'source' | 'target' | null }) =>
    call<{ item: MigrationItemView }>(client().api.admin.migrations({ id }).items({ itemId }).patch(body)).then((d) => d.item),
  adminMigrationRollBackForecast: (id: string) =>
    call<{ forecast: RollBackForecast }>(client().api.admin.migrations({ id })['roll-back'].get()).then((d) => d.forecast),
  /** `changedUntil`: also the drafts changed here, as they were when the checks that name them were made. */
  adminPublishMigration: (id: string, after: number, changedUntil?: number) =>
    call<MigrationPublished>(client().api.admin.migrations({ id }).publish.post({ after, ...(changedUntil === undefined ? {} : { changedUntil }) })),
  adminCompareMigrationItem: (id: string, itemId: string) =>
    call<MigrationComparison>(client().api.admin.migrations({ id }).items({ itemId }).compare.get()),
  adminMigrationLog: (id: string, query: { after?: number; limit?: number } = {}) =>
    call<{ entries: MigrationLogView[] }>(client().api.admin.migrations({ id }).log.get({ query })).then((d) => d.entries),
  adminMigrationReport: async (id: string, format: 'csv' | 'json' | 'log', lang: Locale, section?: 'checks'): Promise<Blob> =>
    await (await send(`/api/admin/migrations/${id}/${format === 'log' ? 'log?format=text' : `report?format=${format}&lang=${lang}${section ? `&section=${section}` : ''}`}`)).blob(),
  /** With `files`, the server reads every imported file back, which takes as long as there is to read. */
  adminMigrationChecks: async (id: string, files = false): Promise<MigrationChecks> =>
    ((await (await send(`/api/admin/migrations/${id}/report?section=checks${files ? '&files=hash' : ''}`)).json()) as { checks: MigrationChecks }).checks,
}
