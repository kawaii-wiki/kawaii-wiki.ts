<script setup lang="ts">
/**
 * One import from its source to the cut-over: what comes, what happened, and
 * what is left to look at before the team moves over. The steps in between
 * that decide nothing run by themselves.
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue'
import { Api, type MigrationAdapterView, type MigrationChecks as Checks, type MigrationJobDetails, type MigrationLogView, type RollBackForecast } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { downloadBlob } from '@/lib/download'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n, type MessageKey } from '@/lib/i18n'
import {
  blockerCount, changedRowCount, countOf, readableChecks, severityLabel, spaceOpeningLines, teamReport, teamTable, verdictText,
  type MigrationJsonReport, type SpaceOpening,
} from '@/lib/migrationOutcome'
import { migrationRemark, migrationSourceLabel, migrationStateLabel } from '@/lib/migrations'
import { useDialogs } from '@/composables/useDialogs'
import { usePages } from '@/stores/pages'
import ModalDialog from '@/components/ModalDialog.vue'
import Skeleton from '@/components/Skeleton.vue'
import AdminAsyncState from '../AdminAsyncState.vue'
import MigrationCapabilities from './MigrationCapabilities.vue'
import MigrationChecks from './MigrationChecks.vue'
import MigrationCompare from './MigrationCompare.vue'
import MigrationContents from './MigrationContents.vue'
import MigrationDatabases from './MigrationDatabases.vue'
import MigrationItems from './MigrationItems.vue'
import MigrationUpload from './MigrationUpload.vue'

const props = defineProps<{
  id: string
  sources: readonly MigrationAdapterView[]
  /** Pages of this wiki can be read without signing in. */
  guestsRead?: boolean
  /** The archive chosen with the new job. */
  file?: File | null
}>()
const emit = defineEmits<{
  close: []
  open: [id: string]
  renew: [job: MigrationJobDetails, mode: 'again' | 'newer' | 'other-file' | 'untested' | 'unrelated']
}>()
const { formatLocalDateTime, t } = useI18n()
const dialogs = useDialogs()
const pagesStore = usePages()

const POLL_MS = 2_000
const LOG_ENTRIES = 200
/** Up to this much, the imported files are read back without being asked. */
const COMPARED_AT_ONCE = 1024 ** 3
const keptTexts: Readonly<Record<RollBackForecast['kept'][number]['reason'], MessageKey>> = {
  'changed-here': 'migrationKeptChangedHere',
  'in-use': 'migrationKeptInUse',
  'in-trash': 'migrationKeptInTrash',
  'imported-again': 'migrationKeptImportedAgain',
}

const job = shallowRef<MigrationJobDetails | null>(null)
const log = shallowRef<MigrationLogView[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const heading = ref<HTMLElement | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
let isShown = true

const can = (action: MigrationJobDetails['actions'][number]): boolean => job.value?.actions.includes(action) ?? false
const isActive = computed(() => job.value?.status === 'active')
const adapter = computed(() => props.sources.find(({ id }) => id === job.value?.adapter))
const isConnected = computed(() => adapter.value?.input === 'connection')
const isPlan = computed(() => job.value?.phase === 'stage')
/** Reading again after every item would be a lot, so the list follows the steps of the job. */
const decisions = ref(0)
const itemsVersion = computed(() => [job.value?.phase, job.value?.status, job.value?.updatedAt === undefined || isActive.value ? '' : job.value.updatedAt].join())

const progress = computed(() => {
  const { phase, summary, inventory, remaining = 0 } = job.value ?? {}
  if (!isActive.value || !summary) return null
  const known = summary.pages.total + summary.assets.total + (summary.bases?.total ?? 0)
  if (phase === 'apply' || phase === 'rollback') return { done: known - remaining, total: known }
  const total = inventory ? inventory.pages + inventory.assets + (inventory.bases ?? 0) : 0
  return phase === 'stage' && total ? { done: Math.min(known, total), total } : null
})

const totals = computed(() => {
  const summary = job.value?.summary
  return summary ? [summary.pages, summary.assets, ...(summary.bases ? [summary.bases] : [])] : []
})
const sumOf = (key: 'created' | 'updated' | 'unchanged' | 'leftOut' | 'conflicts'): number => totals.value.reduce((sum, total) => sum + total[key], 0)

// What has to be looked at is read by itself, again after every step and decision.
const checks = shallowRef<Checks | null>(null)
const checking = ref(false)
const checksError = ref<string | null>(null)
let checksRun = 0
const hasChecks = computed(() => Boolean(job.value?.summary) && !isActive.value && job.value?.phase !== 'rollback')
const isSmall = computed(() => (job.value?.inventory?.bytes ?? 0) <= COMPARED_AT_ONCE)

async function runChecks(compareFiles = job.value?.phase === 'apply' && isSmall.value): Promise<void> {
  const current = ++checksRun
  checking.value = true
  checksError.value = null
  try {
    const found = await Api.adminMigrationChecks(props.id, compareFiles)
    if (current === checksRun) checks.value = readableChecks(found, job.value!)
  } catch (e) {
    if (current === checksRun) checksError.value = friendlyError(e)
  } finally {
    if (current === checksRun) checking.value = false
  }
}

watch(() => (hasChecks.value ? `${itemsVersion.value},${decisions.value}` : ''), (key) => {
  if (key) return void runChecks()
  checksRun += 1
  checks.value = null
  checking.value = false
})

/** Applying would change something here. Rows can get other values where no page changes. */
const hasWork = computed(() => sumOf('created') + sumOf('updated') > 0
  || countOf(checks.value, 'restriction-pending') > 0 || changedRowCount(checks.value) > 0
  // The members of a space can be what changes, and nothing else.
  || (checks.value?.spaceAccess?.some(({ isToWrite }) => isToWrite) ?? false))
/** Until the checks are read, nothing says that no value of a row changes. */
const isEmptyPlan = computed(() => isPlan.value && job.value?.status === 'waiting' && Boolean(job.value.summary) && Boolean(checks.value) && !hasWork.value)
const isStillLooking = computed(() => isPlan.value && checking.value && !checks.value && sumOf('created') + sumOf('updated') === 0)
/** While the source is being read, what has not been decided yet would count as left out. */
const isReading = computed(() => isPlan.value && isActive.value)
/** Nothing comes because nobody has said who may read what the source does not tell. */
const isHeld = computed(() => isEmptyPlan.value && sumOf('leftOut') > 0 && !job.value?.target.restrictedSpace
  && job.value?.options.allPagesOpen !== true && (adapter.value?.fields.some(({ name }) => name === 'allPagesOpen') ?? false))
const emptyText = computed(() => {
  if (!isEmptyPlan.value) return ''
  if (isHeld.value) return t('migrationHeldAll', { count: job.value?.summary?.pages.leftOut ?? 0 })
  return t(sumOf('unchanged') > 0 && !sumOf('leftOut') ? 'migrationNothingNew' : 'migrationNothingToImport')
})

/** The archive cannot be read, or holds nothing to import: only another one helps, and a job takes one. */
// Somebody who stopped the reading has said nothing about the file.
const needsOtherFile = computed(() => job.value?.phase === 'preflight' && job.value.status !== 'cancelled' && adapter.value?.input === 'archive' && !isActive.value && !can('prepare'))
/** Reading the same file again cannot end differently for these. */
const UNREADABLE: ReadonlySet<string> = new Set([
  'not-an-archive', 'archive-damaged', 'archive-encrypted', 'archive-nested', 'compression', 'csv-backup', 'not-confluence-export',
  'expansion-ratio', 'expanded-size', 'too-many-files', 'unsafe-path', 'overlapping-files', 'version-unsupported',
])
const canResume = computed(() => can('resume') && !(needsOtherFile.value && UNREADABLE.has(job.value?.reason ?? '')))
/** A version that the adapter was not made for can still be read, where somebody says so. */
const canReadUntested = computed(() => (job.value?.reason === 'version-unsupported'
  // Of an archive, the check of the source says so among what it found.
  || (needsOtherFile.value && Boolean(job.value?.inventory?.findings.some(({ code }) => code === 'version-unsupported'))))
  && (adapter.value?.fields.some(({ name }) => name === 'allowUntested') ?? false))
/** Taken for a newer version of an import of which it holds nothing: the wrong one was chosen. */
const isUnrelated = computed(() => {
  const pages = job.value?.summary?.pages
  return isPlan.value && !isActive.value && Boolean(job.value?.continues) && Boolean(pages?.created)
    && !pages!.updated && !pages!.unchanged && !pages!.conflicts
})
/** The same source was imported before, and this job was not told that it is a newer version of it. */
const isRepeat = computed(() => isPlan.value && !job.value?.continues && Boolean(job.value?.sameAs.length))

const stateLabel = computed(() => {
  const current = job.value
  if (!current) return ''
  if (needsOtherFile.value) return t('migrationUnusable')
  // “In part” reads as pages missing, where all of them came.
  const failedFiles = current.summary?.assets.failed ?? 0
  const isFilesOnly = failedFiles > 0 && totals.value.every((total) => !total.leftOut && !total.conflicts)
    && !current.summary!.pages.failed && !current.summary!.bases?.failed
  return current.phase === 'apply' && current.status === 'done' && current.outcome === 'partial' && isFilesOnly
    ? t('migrationAppliedFilesMissing', { count: failedFiles }) : migrationStateLabel(current)
})
/** How far a job got that somebody stopped. */
const stoppedAt = computed(() => {
  const { phase, status, summary, remaining = 0 } = job.value ?? {}
  if (status !== 'cancelled' || (phase !== 'apply' && phase !== 'rollback') || !summary || !remaining) return null
  const total = summary.pages.total + summary.assets.total + (summary.bases?.total ?? 0)
  return { done: total - remaining, total }
})
/** A source arrives in full parts and one that is not. After a full one, the rest is still to come. */
const isPartlySent = computed(() => job.value?.phase === 'source' && job.value.sourceSize > 0 && job.value.sourceSize % job.value.partSize === 0)
const sending = ref(false)

/** The steps that decide nothing and write nothing, which are not asked for. Each only once. */
const advanced = new Set<'check' | 'prepare'>()
async function advance(): Promise<void> {
  const current = job.value
  if (!current || busy.value || current.status !== 'waiting') return
  const next = current.phase === 'source' && isConnected.value && can('check') ? 'check'
    : current.phase === 'preflight' && can('prepare') ? 'prepare' : null
  if (!next || advanced.has(next)) return
  advanced.add(next)
  await step(next)
}

function schedule(): void {
  clearTimeout(timer)
  if (isShown && isActive.value) timer = setTimeout(() => void load(), POLL_MS)
}

async function load(): Promise<void> {
  loading.value = true
  const wasActive = isActive.value
  try {
    job.value = await Api.adminMigration(props.id)
    error.value = null
    log.value = await Api.adminMigrationLog(props.id, { limit: LOG_ENTRIES })
    if (wasActive && !isActive.value && ['apply', 'rollback'].includes(job.value.phase)) await pagesStore.refresh()
    void advance()
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
    schedule()
  }
}

async function act(work: () => Promise<MigrationJobDetails>): Promise<boolean> {
  busy.value = true
  error.value = null
  try {
    job.value = await work()
    return true
  } catch (e) {
    error.value = friendlyError(e)
    return false
  } finally {
    busy.value = false
    schedule()
    void advance()
  }
}

const step = (name: 'check' | 'prepare' | 'cancel' | 'resume' | 'roll-back'): Promise<boolean> => act(() => Api.adminMigrationStep(props.id, name))

async function decided(): Promise<void> {
  decisions.value += 1
  await load()
}

let asking = false
/** One question at a time: a second click before it shows must not queue the same one again. */
async function ask(options: Parameters<typeof dialogs.confirm>[0]): Promise<boolean> {
  if (asking) return false
  asking = true
  try {
    return await dialogs.confirm(options)
  } finally {
    asking = false
  }
}

async function cancel(): Promise<void> {
  const isWriting = job.value?.phase === 'apply' || job.value?.phase === 'rollback'
  const confirmed = await ask({
    message: t(isWriting ? 'migrationCancelWritingConfirm' : 'migrationCancelConfirm'),
    confirmLabel: t('migrationCancel'), cancelLabel: t('migrationKeepRunning'), danger: true,
  })
  if (!confirmed) return
  // It may have ended while the question was open.
  if (can('cancel')) await step('cancel')
  else notice.value = t('migrationCancelTooLate')
}

const namesOf = (examples: ReadonlyArray<{ readonly title: string }>, count: number): string => [
  ...examples.map(({ title }) => title),
  // A few names are not all of them, and this is the last look before they change.
  ...(count > examples.length ? [t('migrationChecksMore', { count: count - examples.length })] : []),
].join(t('listSeparator'))

/** What a rollback would do, counted by the server as it would do it. */
const rollBackText = ({ pages, files, databases, kept, unpublished }: RollBackForecast): string => [
  // What the newer job left alone is still this one's, and goes.
  ...(job.value?.newer ? [t('migrationRollBackNewer', { name: job.value.newer.name }), ''] : []),
  ...(pages.removed || !pages.restored ? [t('migrationRollBackPages', { count: pages.removed })] : []),
  ...(pages.restored ? [t('migrationRollBackRestored', { count: pages.restored })] : []),
  ...(job.value?.phase === 'apply' && changedRowCount(checks.value) ? [t('migrationRollBackRows', { count: changedRowCount(checks.value) })] : []),
  ...(unpublished.count ? [t('migrationRollBackUnpublished', {
    count: unpublished.count, names: namesOf(unpublished.examples, unpublished.count),
  })] : []),
  ...(files ? [t('migrationRollBackFiles', { count: files })] : []),
  ...(databases.removed ? [t('migrationRollBackDatabases', { count: databases.removed })] : []),
  ...(kept.length || databases.kept ? [
    '',
    t('migrationRollBackKept'),
    ...kept.map(({ reason, count, examples }) => t(keptTexts[reason], { count, names: namesOf(examples, count) })),
    ...(databases.kept ? [t('migrationKeptDatabases', { count: databases.kept })] : []),
  ] : []),
  // Taking back restrictions lets people read what they could not, so the question says so.
  ...(job.value?.target.mapRestrictions ? ['', t('migrationRollBackRestricted')] : []),
  ...(job.value?.target.mapSpacePermissions ? ['', t('migrationRollBackSpaces')] : []),
].join('\n')

async function rollBack(): Promise<void> {
  busy.value = true
  error.value = null
  let forecast: RollBackForecast
  try {
    forecast = await Api.adminMigrationRollBackForecast(props.id)
  } catch (e) {
    error.value = friendlyError(e)
    return
  } finally {
    busy.value = false
  }
  if (await ask({ message: rollBackText(forecast), danger: true, confirmLabel: t('migrationRollBack') })) await step('roll-back')
}

async function remove(): Promise<void> {
  const hasWritten = job.value?.phase === 'apply' || job.value?.phase === 'rollback'
  const message = t(hasWritten ? 'migrationDeleteConfirm' : 'migrationDeleteUnwritten')
  if (!await ask({ message, danger: true, confirmLabel: t('migrationDelete') })) return
  busy.value = true
  try {
    await Api.adminDeleteMigration(props.id)
    emit('close')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

const publishing = ref<{ done: number; total: number } | null>(null)
let isPublishingStopped = false
/** What just happened and shows nowhere else. */
const notice = ref('')

/** What publishing is asked about, as the checks stand when the question opens. */
const toPublish = shallowRef<Checks | null>(null)
/** Off until somebody has seen the names: one of them may have been taken back to draft on purpose. */
const includesChanged = ref(false)
const publishCount = computed(() => (toPublish.value
  ? toPublish.value.publishable + (includesChanged.value ? toPublish.value.changedDrafts.count : 0) : 0))
const publishNotes = computed(() => {
  const found = toPublish.value
  if (!found) return []
  const count = publishCount.value
  const kept = countOf(found, 'drafts') - found.publishable - found.changedDrafts.count
  const blockers = blockerCount(found)
  const space = job.value?.target.restrictedSpace
  return [
    ...(count ? [t('migrationPublishConfirm', { count })] : []),
    // Word and PDF files are attached to their pages, with what was written in their margins.
    ...(count && job.value?.adapter === 'documents' ? [t('migrationPublishOriginals')] : []),
    // Pages that all went into the space for administrators are read by nobody else.
    ...(props.guestsRead && !isReadByMembers.value ? [t('migrationGuestsRead')] : []),
    ...(space ? [t('migrationPublishRestricted', { name: space })] : []),
    ...(kept > 0 ? [t('migrationDraftsKept', { count: kept })] : []),
    ...(blockers ? [t('migrationPublishBlocked', { count: blockers })] : []),
  ]
})

async function askPublish(): Promise<void> {
  if (publishing.value) return
  // As the pages are now: some may have been fixed, or taken back to draft, since the list was made.
  await runChecks()
  const found = checks.value
  if (checksError.value || !found || !(found.publishable || found.changedDrafts.count)) return
  includesChanged.value = false
  toPublish.value = found
}

async function publish(): Promise<void> {
  const found = toPublish.value
  const count = publishCount.value
  if (!found || !count || publishing.value) return
  const changedUntil = includesChanged.value ? found.generatedAt : undefined
  toPublish.value = null
  publishing.value = { done: 0, total: count }
  isPublishingStopped = false
  notice.value = ''
  error.value = null
  let done = 0
  let failed = 0
  try {
    // The server publishes a few at a time and says where to go on.
    for (let after: number | null = -1; after !== null && !isPublishingStopped;) {
      const result: { published: number; failed: number; next: number | null } = await Api.adminPublishMigration(props.id, after, changedUntil)
      done += result.published
      failed += result.failed
      after = result.next
      publishing.value = { done, total: Math.max(count, done) }
    }
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    publishing.value = null
    // Where nothing got through, the error says it all: “0 pages were published” would read as done.
    notice.value = failed ? t('migrationPublishedPartly', { count: done, failed })
      : done || !error.value ? t('migrationPublishedPages', { count: done }) : ''
    await pagesStore.refresh()
    await runChecks()
  }
}

const stopPublishing = (): void => {
  isPublishingStopped = true
}

// Both are run by this page, and end with it: a reload is asked about first.
const warn = (event: BeforeUnloadEvent): void => event.preventDefault()
watch(() => publishing.value !== null || sending.value, (isRunning) => {
  if (isRunning) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
})

async function leave(): Promise<void> {
  const question = sending.value ? 'migrationLeaveSending' : publishing.value ? 'migrationLeavePublishing' : null
  if (question && !await ask({ message: t(question), confirmLabel: t('allMigrations'), cancelLabel: t('migrationKeepRunning') })) return
  stopPublishing()
  emit('close')
}

/** Takes the earlier job of the same source for what this one is a newer version of. */
async function renewRepeat(): Promise<void> {
  busy.value = true
  error.value = null
  try {
    emit('renew', await Api.adminMigration(job.value!.sameAs[0]!.id), 'newer')
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
  }
}

// What was said is no longer so once the job moves on, such as to a rollback.
watch(() => job.value?.phase, () => { notice.value = '' })

const items = ref<InstanceType<typeof MigrationItems> | null>(null)
const comparing = ref<{ itemId: string; title: string } | null>(null)

/** What applying writes and leaves, without the lines that say “0”. */
const applyCounts = computed(() => {
  const { pages, assets, bases } = job.value?.summary ?? {}
  const counts: ReadonlyArray<readonly [MessageKey, number]> = [
    ['migrationNewPages', pages?.created ?? 0], ['migrationUpdatedPages', pages?.updated ?? 0],
    ['migrationNewFiles', assets?.created ?? 0], ['migrationNewDatabases', bases?.created ?? 0],
    ['migrationUpdatedDatabases', bases?.updated ?? 0], ['migrationConflict', sumOf('conflicts')], ['migrationLeftOut', sumOf('leftOut')],
  ]
  return [...counts, ['migrationRowsChanging', changedRowCount(checks.value)] as const].filter(([, count]) => count > 0)
})
/** Nobody said who may read what an export does not tell, so all of it goes where only administrators read. */
const isAllApart = computed(() => Boolean(job.value?.target.restrictedSpace) && job.value?.options.allPagesOpen === false)
/** Nothing that comes is read by whoever reads the wiki: it is all apart, or in spaces for their members. */
const isReadByMembers = computed(() => isAllApart.value
  || Boolean(checks.value?.spaceAccess?.length && checks.value.spaceAccess.every(({ readers }) => readers !== 'open')))
/** How many spaces the question before writing names. The rest are in the list of the checks. */
const NAMED_SPACES = 8
/** Each space that takes pages, with who opens it. */
const needsLook = ({ readers, extra, missing, isForAllLeftOut }: SpaceOpening): number =>
  Number(readers !== 'members' || extra.length > 0 || missing.length > 0 || isForAllLeftOut)
// Those that somebody has to look at come first, because only so many are named.
const applySpaces = computed(() => [...checks.value?.spaceAccess ?? []].sort((left, right) => needsLook(right) - needsLook(left))
  .map((space) => ({ key: space.key, name: space.name, lines: spaceOpeningLines(space, false).filter(({ tone }) => tone !== 'note') })))
/** Where it goes and who reads it there, which cannot be seen from the counts. */
const applyNotes = computed(() => {
  const current = job.value
  if (!current) return []
  const { pathPrefix, restrictedSpace } = current.target
  const drafts = countOf(checks.value, 'drafts')
  const blockers = checks.value ? blockerCount(checks.value) : 0
  return [
    isAllApart.value ? t('migrationApplyAllIntoSpace', { name: restrictedSpace! })
      : t('migrationApplyInto', { path: pathPrefix ? `/${pathPrefix}` : t('migrationTopLevel') }),
    ...(restrictedSpace && !isAllApart.value ? [t('migrationApplyRestrictedIntoSpace', { name: restrictedSpace })] : []),
    ...(current.options.allPagesOpen === true ? [t(drafts ? 'migrationApplyReadOpenLater' : 'migrationApplyReadOpen')] : []),
    ...(props.guestsRead && !isReadByMembers.value ? [t('migrationGuestsRead')] : []),
    ...(drafts ? [t('migrationApplyDrafts', { count: drafts })] : []),
    ...(blockers ? [t('migrationApplyBlockers', { count: blockers })] : []),
  ]
})
/** What is to be connected before anything is written. */
const mappingNote = computed(() => {
  const current = job.value
  // Until the changes are listed there is nothing below to connect anybody in.
  if (!current?.summary || current.status === 'failed' || current.phase === 'apply' || current.phase === 'rollback') return null
  const { mapRestrictions, mapSpacePermissions } = current.target
  if (mapRestrictions && mapSpacePermissions) return 'migrationMapBothNote'
  return mapRestrictions ? 'migrationMapRestrictionsNote' : mapSpacePermissions ? 'migrationMapSpacePermissionsNote' : null
})
const applying = ref(false)
const hasBackup = ref(false)

const isOpening = ref(false)
/** The job as it was when somebody was connected below: its counts and what it leaves out are from before that. */
const connectedAt = ref<number | null>(null)
const isBehind = computed(() => isPlan.value && job.value?.status === 'waiting' && connectedAt.value === job.value.updatedAt)
function onConnected(): void {
  connectedAt.value = job.value!.updatedAt
  void runChecks()
}
async function openApply(): Promise<void> {
  if (isOpening.value) return
  isOpening.value = true
  try {
    // Who is connected may have changed since the list was made, and with that who reads what comes.
    await runChecks()
    hasBackup.value = false
    applying.value = can('apply')
  } finally {
    isOpening.value = false
  }
}

async function apply(): Promise<void> {
  // A second press of the button that closes the question writes nothing more.
  if (!applying.value) return
  applying.value = false
  await act(() => Api.adminApplyMigration(props.id, hasBackup.value))
}

async function download(format: 'json' | 'log'): Promise<void> {
  error.value = null
  try {
    downloadBlob(await Api.adminMigrationReport(props.id, format, activeLocale()), `import-${props.id}.${format}`)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

/** A report for people, made here so that it is in their language. */
async function downloadTeamReport(format: 'html' | 'csv'): Promise<void> {
  error.value = null
  try {
    // The report says what is there now, and the files are compared as on the screen.
    if (hasChecks.value) await runChecks()
    const report = JSON.parse(await (await Api.adminMigrationReport(props.id, 'json', activeLocale())).text()) as MigrationJsonReport
    const made = (format === 'html' ? teamReport : teamTable)({ ...report, checks: checks.value ?? report.checks }, window.location.origin)
    downloadBlob(new Blob([made], { type: `text/${format}` }), `import-${props.id}.${format}`)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

onMounted(async () => {
  await load()
  await nextTick()
  heading.value?.focus()
})
onActivated(() => {
  if (isShown) return
  isShown = true
  void load()
})
onDeactivated(() => {
  isShown = false
  clearTimeout(timer)
})
onBeforeUnmount(() => {
  isShown = false
  clearTimeout(timer)
  window.removeEventListener('beforeunload', warn)
})
</script>

<template>
  <section>
    <div class="mb-3">
      <button class="quiet-link mb-3 text-left text-sm" type="button" @click="leave">{{ t('allMigrations') }}</button>
      <h2 v-if="job" ref="heading" class="scroll-mt-28 break-words font-semibold outline-none" tabindex="-1">{{ job.name }}</h2>
      <p v-if="job" class="text-sm text-[var(--c-text-muted)]">{{ migrationSourceLabel(job.adapter) }} · {{ formatLocalDateTime(job.createdAt) }}</p>
      <p v-if="mappingNote" class="max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t(mappingNote) }}</p>
      <p v-if="job?.target.restrictedSpace" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationRestrictedSpaceNote', { name: job.target.restrictedSpace }) }}
      </p>
      <p v-if="job?.continues" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationContinuesNote', { name: job.continues.name ?? t('migrationImportedUnnamed'), date: formatLocalDateTime(job.continues.importedAt) }) }}
      </p>
      <p v-if="job?.newer" class="max-w-3xl break-words text-sm font-semibold">
        {{ t('migrationNewerJob', { name: job.newer.name, date: formatLocalDateTime(job.newer.createdAt) }) }}
        <button class="quiet-link ml-1" type="button" @click="emit('open', job.newer.id)">{{ t('migrationOpenNewer') }}</button>
      </p>
      <p v-if="job?.sameAs.length && job.phase !== 'apply' && job.phase !== 'rollback'" class="max-w-3xl break-words text-sm">
        {{ t(job.continues ? 'migrationSameAs' : 'migrationSameAsOther', {
          name: job.sameAs[0]!.name, date: job.sameAs[0]!.finishedAt === null ? '' : formatLocalDateTime(job.sameAs[0]!.finishedAt!),
        }) }}
      </p>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <Skeleton v-if="!job && loading" :label="t('loadingMigrations')" :lines="6" />
    <div v-else-if="job" class="grid grid-cols-1 gap-8">
      <div class="grid grid-cols-1 gap-3">
        <div role="status">
          <p class="font-medium">{{ job.cancelling ? t('migrationCancelling') : stateLabel }}</p>
          <p v-if="stoppedAt" class="text-sm">{{ t('migrationProgress', stoppedAt) }}</p>
          <p v-if="job.reason" class="max-w-3xl text-sm">{{ migrationRemark({ code: job.reason, message: job.message }) }}</p>
          <p v-if="job.retryAt" class="text-sm">{{ t('migrationRetryAt', { time: formatLocalDateTime(job.retryAt) }) }}</p>
          <p v-if="job.cleanedAt" class="text-sm">{{ t('migrationCleaned', { date: formatLocalDateTime(job.cleanedAt) }) }}</p>
          <p v-if="isPlan && !isActive" class="max-w-3xl text-sm">{{ t('migrationPlanHint') }}</p>
          <p v-if="emptyText" class="max-w-3xl font-semibold">{{ emptyText }}</p>
          <!-- A newer job has taken over: what stands here is how it was, not what is left to do. -->
          <p v-else-if="checks && !job.newer" class="max-w-3xl font-semibold">{{ verdictText(checks) }}</p>
          <p v-if="isUnrelated" class="max-w-3xl font-semibold">{{ t('migrationUnrelated', { name: job.continues!.name ?? t('migrationImportedUnnamed') }) }}</p>
          <p v-if="publishing" class="text-sm">{{ t('migrationPublishing', publishing) }}</p>
          <p v-else-if="notice" class="text-sm">{{ notice }}</p>
        </div>
        <div v-if="progress" class="grid max-w-lg gap-1.5">
          <progress class="w-full accent-[var(--c-accent)]" :value="progress.done" :max="progress.total" :aria-label="migrationStateLabel(job)"></progress>
          <p class="text-sm">{{ t('migrationProgress', progress) }}</p>
        </div>
        <MigrationUpload v-if="can('upload')" :job="job" :given="file" @changed="job = $event" @sending="sending = $event" @uploaded="step('check')" />
        <div class="flex flex-wrap gap-2">
          <button v-if="isUnrelated" class="btn-primary" type="button" :disabled="busy" @click="emit('renew', job, 'unrelated')">{{ t('migrationCreateUnrelated') }}</button>
          <button v-if="isRepeat" class="btn-primary" type="button" :disabled="busy" @click="renewRepeat">{{ t('migrationRenewRepeat') }}</button>
          <button
            v-if="can('apply') && !isEmptyPlan && !isStillLooking" :class="isRepeat || isUnrelated ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'"
            type="button" :disabled="busy || isOpening" @click="openApply"
          >{{ t('migrationApply') }}</button>
          <button v-if="isHeld" class="btn-primary" type="button" :disabled="busy" @click="emit('renew', job, 'again')">{{ t('migrationCreateAgain') }}</button>
          <button v-if="needsOtherFile" class="btn-primary" type="button" :disabled="busy" @click="emit('renew', job, 'other-file')">{{ t('migrationOtherFile') }}</button>
          <button v-if="canReadUntested" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="busy" @click="emit('renew', job, 'untested')">{{ t('migrationReadUntested') }}</button>
          <button v-if="canResume" :class="needsOtherFile ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('resume')">{{ t('migrationResume') }}</button>
          <button v-if="can('prepare')" :class="isPlan ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('prepare')">{{ isPlan ? t('migrationPrepareAgain') : t('migrationPrepare') }}</button>
          <button v-if="can('check') && job.phase !== 'stage' && !sending && !isPartlySent" :class="can('prepare') ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('check')">{{ t('migrationCheck') }}</button>
          <button v-if="can('cancel')" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="busy" @click="cancel">{{ t('migrationCancel') }}</button>
        </div>
      </div>

      <MigrationContents v-if="(job.summary || job.inventory) && !isReading" :job="job" :checks="checks" :connected="isConnected">
        <MigrationDatabases v-if="job.summary?.bases?.total && !job.cleanedAt" :job-id="job.id" :version="`${itemsVersion},${decisions}`" :checks="checks" :all-apart="isAllApart && job.adapter === 'notion-export'" />
        <!-- Before the contents are read, what the check of the source found. Afterwards it is among the checks. -->
        <ul v-if="!job.summary && job.inventory?.findings.length" class="grid max-w-3xl gap-1.5 text-sm">
          <!-- A file that cannot be imported is turned down once, not once for every thing wrong with it. -->
          <li v-for="(finding, index) in job.inventory.findings.filter(({ severity }) => !needsOtherFile || severity === 'blocker')" :key="index">
            <strong class="font-semibold">{{ severityLabel(finding) }}</strong>{{ t('labelSeparator') }}{{ migrationRemark(finding) }}<template v-if="finding.count"> ({{ finding.count }})</template>
          </li>
        </ul>
      </MigrationContents>

      <!-- What was rolled back is not going to be released. -->
      <p v-if="isBehind" class="text-sm" role="status">{{ t('migrationConnectedSince') }}</p>

      <MigrationChecks
        v-if="hasChecks && !job.newer"
        :nothing="isEmptyPlan" :mapping="job.target.mapRestrictions || job.target.mapSpacePermissions" :checks="checks" :running="checking" :error="checksError" :written="job.phase === 'apply'" :can-resume="can('resume')"
        :busy="busy || publishing !== null" :can-compare-files="job.phase === 'apply' && !isSmall" :restricted-space="job.target.restrictedSpace"
        :publishing="publishing" :stopped="job.status === 'cancelled'" :holds-conflicts="job.target.conflicts === 'review'"
        @publish="askPublish" @stop="stopPublishing" @resume="step('resume')" @decide="items?.showConflicts()" @renew="(mode) => emit('renew', job!, mode)"
        @compare="(itemId, title) => comparing = { itemId, title }" @run="runChecks" @connected="onConnected"
      />

      <section class="grid grid-cols-1 gap-3" aria-labelledby="migration-after-heading">
        <h3 id="migration-after-heading" class="font-semibold">{{ t(job.phase === 'apply' || job.phase === 'rollback' ? 'migrationAfter' : 'migrationAfterUnwritten') }}</h3>
        <div class="flex flex-wrap gap-2">
          <template v-if="job.summary">
            <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="downloadTeamReport('html')">{{ t('migrationReportHtml') }}</button>
            <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="downloadTeamReport('csv')">{{ t('migrationReportCsv') }}</button>
          </template>
          <!-- A newer version is one of the newest import: this job may have been followed already. -->
          <button
            v-if="job.importedId && !isActive && !job.newer" class="btn-ghost border border-[var(--c-border)]" type="button"
            @click="emit('renew', job, 'newer')"
          >{{ t('migrationRenew') }}</button>
          <button v-if="can('roll-back')" class="btn-danger" type="button" :disabled="busy" @click="rollBack">{{ t('migrationRollBack') }}</button>
          <button v-if="can('delete')" class="btn-danger" type="button" :disabled="busy" @click="remove">{{ t('migrationDelete') }}</button>
        </div>
        <details class="text-sm">
          <summary class="cursor-pointer text-[var(--c-text-muted)]">{{ t('migrationTechnical') }}</summary>
          <div class="mt-3 grid grid-cols-1 gap-4">
            <dl v-if="job.inventory" class="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-4 gap-y-1.5">
              <dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceSize') }}</dt><dd>{{ formatBytes(job.inventory.bytes) }}</dd>
              <template v-if="job.inventory.sourceVersion"><dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceVersion') }}</dt><dd>{{ job.inventory.sourceVersion }}</dd></template>
              <template v-if="job.sourceHash"><dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceHash') }}</dt><dd class="break-all font-mono text-xs">{{ job.sourceHash }}</dd></template>
            </dl>
            <MigrationCapabilities v-if="adapter" :capabilities="adapter.capabilities" />
            <div class="flex flex-wrap gap-2">
              <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="download('json')">{{ t('migrationReportJson') }}</button>
              <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="download('log')">{{ t('migrationLogText') }}</button>
            </div>
            <ol v-if="log.length" class="max-h-64 overflow-y-auto" tabindex="0" :aria-label="t('migrationLogText')">
              <li v-for="entry in log" :key="entry.id" class="grid gap-x-3 py-1 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <time class="text-[var(--c-text-muted)]">{{ formatLocalDateTime(entry.createdAt) }}</time>
                <span class="break-words">{{ migrationRemark(entry) }}</span>
              </li>
            </ol>
          </div>
        </details>
      </section>

      <MigrationItems
        :from-files="job.adapter === 'documents'"
        v-if="job.summary && !job.cleanedAt && !isReading" ref="items" :job-id="job.id" :version="itemsVersion" :editable="can('apply')" :planned="isPlan"
        :with-databases="Boolean(job.summary.bases?.total)" :review="job.target.conflicts === 'review'"
        :conflicts="job.summary.pages.conflicts" :all-apart="isAllApart" @decided="decided"
      />
    </div>

    <ModalDialog :open="comparing !== null" :title="comparing ? t('migrationCompareItem', { name: comparing.title }) : ''" panel-class="card max-h-full w-full max-w-3xl overflow-y-auto p-4" @close="comparing = null">
      <div v-if="comparing" class="grid grid-cols-1 gap-4">
        <h2 class="break-words text-lg font-semibold">{{ t('migrationCompareItem', { name: comparing.title }) }}</h2>
        <MigrationCompare :job-id="id" :item-id="comparing.itemId" />
        <div class="flex justify-end">
          <button class="btn-ghost" type="button" @click="comparing = null">{{ t('close') }}</button>
        </div>
      </div>
    </ModalDialog>

    <ModalDialog :open="toPublish !== null" :title="t('migrationPublishTitle')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="toPublish = null">
      <form v-if="toPublish" class="grid gap-4" @submit.prevent="publish">
        <h2 class="text-lg font-semibold">{{ t('migrationPublishTitle') }}</h2>
        <ul v-if="publishNotes.length" class="grid gap-1 text-sm">
          <li v-for="note in publishNotes" :key="note" class="break-words">{{ note }}</li>
        </ul>
        <div v-if="toPublish.changedDrafts.count" class="grid gap-2 text-sm">
          <label class="flex items-start gap-2 font-semibold">
            <input v-model="includesChanged" class="mt-1 shrink-0" type="checkbox" />
            <span>{{ t('migrationPublishChanged', { count: toPublish.changedDrafts.count }) }}</span>
          </label>
          <p class="text-[var(--c-text-muted)]">{{ t('migrationPublishChangedHint') }}</p>
          <ul class="grid max-h-40 gap-1 overflow-y-auto break-all" tabindex="0" :aria-label="t('migrationChangedDrafts')">
            <li v-for="named in toPublish.changedDrafts.pages" :key="named.path">
              <!-- In another tab, so that the question stays. -->
              <RouterLink class="quiet-link" :to="`/${named.path}`" target="_blank">{{ named.path }}</RouterLink>
            </li>
          </ul>
          <p v-if="toPublish.changedDrafts.count > toPublish.changedDrafts.pages.length" class="text-[var(--c-text-muted)]">
            {{ t('migrationChecksMore', { count: toPublish.changedDrafts.count - toPublish.changedDrafts.pages.length }) }}
          </p>
        </div>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-ghost" type="button" @click="toPublish = null">{{ t('cancel') }}</button>
          <button class="btn-primary" type="submit" :disabled="!publishCount">{{ t('migrationPublish', { count: publishCount || toPublish.changedDrafts.count }) }}</button>
        </div>
      </form>
    </ModalDialog>

    <ModalDialog :open="applying" :title="t('migrationApply')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="applying = false">
      <form v-if="job?.summary" class="grid gap-4" @submit.prevent="apply">
        <h2 class="text-lg font-semibold">{{ t('migrationApply') }}</h2>
        <ul class="grid gap-1 text-sm">
          <li v-for="note in applyNotes" :key="note" class="break-words">{{ note }}</li>
        </ul>
        <div v-if="applySpaces.length" class="grid gap-1 text-sm">
          <h3 class="font-semibold">{{ t('migrationSpaceAccess') }}</h3>
          <ul class="grid gap-1">
            <li v-for="space in applySpaces.slice(0, NAMED_SPACES)" :key="space.key" class="[overflow-wrap:anywhere]">
              <span class="font-semibold">{{ space.name }}</span>
              <p v-for="(line, index) in space.lines" :key="index" :class="line.tone === 'alert' ? 'text-red-700 dark:text-red-400' : ''">{{ line.text }}</p>
            </li>
          </ul>
          <p v-if="applySpaces.length > NAMED_SPACES" class="text-[var(--c-text-muted)]">
            {{ t('migrationApplySpacesMore', { count: applySpaces.length - NAMED_SPACES }) }}
          </p>
        </div>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <template v-for="[label, count] in applyCounts" :key="label"><dt>{{ t(label) }}</dt><dd>{{ count }}</dd></template>
        </dl>
        <p v-if="countOf(checks, 'overwrites-changed')" class="text-sm font-semibold">{{ t('migrationApplyOverwrites', { count: countOf(checks, 'overwrites-changed') }) }}</p>
        <!-- Only pages wait for a decision. -->
        <p v-if="job.summary.pages.conflicts && job.target.conflicts === 'review'" class="text-sm font-semibold">{{ t('migrationApplyUndecided') }}</p>
        <p class="text-sm text-[var(--c-text-muted)]">
          {{ t('migrationBackupHint') }}
          <!-- In another tab, so that this question stays. -->
          <a class="quiet-link" href="/_admin#import" target="_blank">{{ t('backupAndImport') }}</a>
        </p>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="hasBackup" class="mt-1" type="checkbox" required />
          <span>{{ t('migrationBackupConfirm') }}</span>
        </label>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-ghost" type="button" @click="applying = false">{{ t('cancel') }}</button>
          <button class="btn-primary" type="submit" :disabled="!hasBackup">{{ t('migrationApply') }}</button>
        </div>
      </form>
    </ModalDialog>
  </section>
</template>
