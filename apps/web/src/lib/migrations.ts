/**
 * Texts for import jobs. A new kind of source adds its name, its fields and the
 * codes of its remarks here. Whatever is missing appears as the server wrote it.
 */
import type { MigrationItemView, MigrationJobView } from '@/lib/api'
import { t, type MessageKey } from '@/lib/i18n'
import { localizeServerError } from '@/lib/serverErrors'

type Texts = Readonly<Record<string, MessageKey>>

const textFrom = (texts: Texts, name: string): string | null => {
  const key = Object.hasOwn(texts, name) ? texts[name] : undefined
  return key ? t(key) : null
}

/** The kinds of sources, by the id of their adapter. */
const sources: Texts = {
  'markdown-zip': 'migrationSourceMarkdownZip',
}
const sourceHints: Texts = {
  'markdown-zip': 'migrationSourceMarkdownZipHint',
}
/** What an administrator enters or chooses, as `adapter.field` and `adapter.field.choice`. */
const fields: Texts = {}

const features: Texts = {
  text: 'migrationFeatureText',
  hierarchy: 'migrationFeatureHierarchy',
  links: 'migrationFeatureLinks',
  files: 'migrationFeatureFiles',
  labels: 'migrationFeatureLabels',
  reviews: 'migrationFeatureReviews',
  bases: 'migrationFeatureBases',
  authors: 'migrationFeatureAuthors',
  history: 'migrationFeatureHistory',
  comments: 'migrationFeatureComments',
}

const remarks: Texts = {
  // Why an item stays as it is
  unchanged: 'migrationWhyUnchanged',
  'changed-here': 'migrationWhyChangedHere',
  'path-taken': 'migrationWhyPathTaken',
  'path-in-trash': 'migrationWhyPathInTrash',
  'target-deleted': 'migrationWhyTargetDeleted',
  'space-closed': 'migrationWhySpaceClosed',
  restricted: 'migrationWhyRestricted',
  excluded: 'migrationWhyExcluded',
  // Why it could not be read or written
  'too-large': 'migrationWhyTooLarge',
  'asset-type': 'migrationWhyFileContent',
  'file-type': 'migrationWhyFileType',
  base: 'migrationWhyBase',
  'missing-file': 'migrationWhyMissingFile',
  'write-failed': 'migrationWhyWriteFailed',
  'follow-up-failed': 'migrationWhyFollowUpFailed',
  'item-failed': 'migrationWhyItemFailed',
  'links-pending': 'migrationWhyLinksPending',
  // What a rollback did with it
  'in-use': 'migrationWhyInUse',
  'in-trash': 'migrationWhyInTrash',
  'imported-again': 'migrationWhyImportedAgain',
  forbidden: 'migrationWhyForbidden',
  'not-written': 'migrationWhyNotWritten',
  'already-gone': 'migrationWhyAlreadyGone',
  // What was lost on the way
  'broken-link': 'migrationWhyBrokenLink',
  'title-shortened': 'migrationWhyTitleShortened',
  'frontmatter-dropped': 'migrationWhyFrontmatterDropped',
  'details-missing': 'migrationWhyDetailsMissing',
  'owner-dropped': 'migrationWhyOwnerDropped',
  'origin-dropped': 'migrationWhyOriginDropped',
  'comments-dropped': 'migrationWhyCommentsDropped',
  // Findings in a source
  'no-pages': 'migrationWhyNoPages',
  'files-too-large': 'migrationWhyFilesTooLarge',
  'duplicate-files': 'migrationWhyDuplicateFiles',
  'links-ignored': 'migrationWhyLinksIgnored',
  'manifest-too-large': 'migrationWhyManifest',
  'manifest-unreadable': 'migrationWhyManifest',
  // Why a job stopped
  'archive-damaged': 'migrationWhyDamaged',
  'not-an-archive': 'migrationWhyNotAnArchive',
  'archive-encrypted': 'migrationWhyEncrypted',
  'unsafe-path': 'migrationWhyUnsafeArchive',
  'expansion-ratio': 'migrationWhyUnsafeArchive',
  'overlapping-files': 'migrationWhyUnsafeArchive',
  compression: 'migrationWhyCompression',
  'too-many-files': 'migrationWhyTooMuch',
  'too-many-items': 'migrationWhyTooMuch',
  'expanded-size': 'migrationWhyTooMuch',
  'source-changed': 'migrationWhySourceChanged',
  'source-address': 'migrationWhySourceAddress',
  'source-private': 'migrationWhySourcePrivate',
  'source-answer': 'migrationWhySourceAnswer',
  'source-redirects': 'migrationWhySourceAnswer',
  'source-busy': 'migrationWhySourceBusy',
  'parser-timeout': 'migrationWhyParser',
  'parser-memory': 'migrationWhyParser',
  'parser-crash': 'migrationWhyParser',
  'credentials-unreadable': 'migrationWhyCredentials',
  actor: 'migrationWhyActor',
  'adapter-missing': 'migrationWhyAdapterMissing',
  'adapter-changed': 'migrationWhyAdapterChanged',
  interrupted: 'migrationWhyInterrupted',
  unexpected: 'migrationWhyUnexpected',
}

/** What the log says when a step ends, as `phase-status`. */
const steps: Texts = {
  'preflight-waiting': 'migrationChecked',
  'preflight-failed': 'migrationCheckFailed',
  'preflight-cancelled': 'migrationCheckStopped',
  'stage-waiting': 'migrationPreviewReady',
  'stage-failed': 'migrationPreviewFailed',
  'stage-cancelled': 'migrationPreviewStopped',
  'apply-done': 'migrationApplied',
  'apply-failed': 'migrationApplyFailed',
  'apply-cancelled': 'migrationApplyStopped',
  'rollback-done': 'migrationRolledBack',
  'rollback-failed': 'migrationRollbackFailed',
  'rollback-cancelled': 'migrationRollbackStopped',
}

const states: Texts = {
  ...steps,
  'source-waiting': 'migrationNotChecked',
  'preflight-active': 'migrationChecking',
  'stage-active': 'migrationReading',
  'apply-active': 'migrationApplying',
  'apply-done-complete': 'migrationAppliedComplete',
  'apply-done-lossy': 'migrationAppliedLossy',
  'apply-done-partial': 'migrationAppliedPartial',
  'rollback-active': 'migrationRollingBack',
  'rollback-done-complete': 'migrationRolledBackComplete',
  'rollback-done-partial': 'migrationRolledBackPartial',
}

const results = {
  created: 'migrationCreated',
  updated: 'migrationUpdated',
  unchanged: 'migrationUnchanged',
  conflicts: 'migrationConflict',
  leftOut: 'migrationLeftOut',
  failed: 'migrationFailed',
  open: 'migrationOpen',
  withdrawn: 'migrationWithdrawn',
  kept: 'migrationKept',
  unsupported: 'migrationUnsupported',
} as const satisfies Record<MigrationItemView['result'], MessageKey>

const supports: Texts = { full: 'migrationSupportFull', partial: 'migrationSupportPartial', none: 'migrationSupportNone' }

export const migrationSourceLabel = (adapter: string): string => textFrom(sources, adapter) ?? adapter
export const migrationSourceHint = (adapter: string): string => textFrom(sourceHints, adapter) ?? ''
export const migrationFieldLabel = (adapter: string, field: string, choice?: string): string =>
  textFrom(fields, [adapter, field, ...(choice === undefined ? [] : [choice])].join('.')) ?? choice ?? field
export const migrationFeatureLabel = (feature: string): string => textFrom(features, feature) ?? feature
export const migrationSupportLabel = (support: string): string => textFrom(supports, support) ?? support
export const migrationResultLabel = (result: MigrationItemView['result']): string => t(results[result])

export const migrationStateLabel = ({ phase, status, outcome, actions }: Pick<MigrationJobView, 'phase' | 'status' | 'outcome' | 'actions'>): string => {
  if (phase === 'source' && !actions.includes('check')) return t('migrationWaitingForFile')
  const state = `${phase}-${status}`
  return textFrom(states, `${state}-${outcome}`) ?? textFrom(states, state) ?? state
}

/** A remark in the interface language, or as the server wrote it when its code is new. */
export const migrationRemark = ({ code, message, position }: {
  readonly code: string | null
  readonly message?: string | null
  readonly position?: string
}): string => {
  const text = textFrom(remarks, code ?? '') ?? textFrom(steps, code ?? '') ?? (message ? localizeServerError(message) ?? message : code ?? '')
  return position && !text.includes(position) ? `${text} (${position})` : text
}
