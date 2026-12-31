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
import { countOf, severityLabel, teamReport, verdictText, type MigrationJsonReport } from '@/lib/migrationOutcome'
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
  /** The archive chosen with the new job. */
  file?: File | null
}>()
const emit = defineEmits<{ close: []; renew: [job: MigrationJobDetails, mode: 'again' | 'newer' | 'other-file'] }>()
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
    if (current === checksRun) checks.value = found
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

/** Applying would change something here. Before the checks are read, only what is counted says so. */
const hasWork = computed(() => sumOf('created') + sumOf('updated') > 0 || countOf(checks.value, 'restriction-pending') > 0)
const isEmptyPlan = computed(() => isPlan.value && job.value?.status === 'waiting' && Boolean(job.value.summary) && !hasWork.value)
/** Nothing comes because nobody has said who may read what the source does not tell. */
const isHeld = computed(() => isEmptyPlan.value && sumOf('leftOut') > 0 && !job.value?.target.restrictedSpace
  && job.value?.options.allPagesOpen !== true && (adapter.value?.fields.some(({ name }) => name === 'allPagesOpen') ?? false))
const emptyText = computed(() => {
  if (!isEmptyPlan.value) return ''
  if (isHeld.value) return t('migrationHeldAll', { count: job.value?.summary?.pages.leftOut ?? 0 })
  return t(sumOf('unchanged') > 0 && !sumOf('leftOut') ? 'migrationNothingNew' : 'migrationNothingToImport')
})

/** The archive cannot be read, or holds nothing to import: only another one helps, and a job takes one. */
const needsOtherFile = computed(() => job.value?.phase === 'preflight' && adapter.value?.input === 'archive' && !isActive.value && !can('prepare'))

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
  // It may have ended while the question was open.
  if (confirmed && can('cancel')) await step('cancel')
}

/** What a rollback would do, counted by the server as it would do it. */
const rollBackText = ({ pages, files, databases, kept }: RollBackForecast): string => [
  t('migrationRollBackPages', pages),
  ...(files ? [t('migrationRollBackFiles', { count: files })] : []),
  ...(databases.removed ? [t('migrationRollBackDatabases', { count: databases.removed })] : []),
  ...(kept.length || databases.kept ? [
    '',
    t('migrationRollBackKept'),
    ...kept.map(({ reason, count, examples }) => t(keptTexts[reason], { count, names: examples.map(({ title }) => title).join(t('listSeparator')) })),
    ...(databases.kept ? [t('migrationKeptDatabases', { count: databases.kept })] : []),
  ] : []),
  // Taking back restrictions lets people read what they could not, so the question says so.
  ...(job.value?.target.mapRestrictions ? ['', t('migrationRollBackRestricted')] : []),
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
  if (!await ask({ message: t('migrationDeleteConfirm'), danger: true, confirmLabel: t('migrationDelete') })) return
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
const published = ref('')

async function publish(): Promise<void> {
  const found = checks.value
  if (!found?.publishable || publishing.value) return
  const count = found.publishable
  const drafts = countOf(found, 'drafts')
  const blockers = found.findings.filter(({ severity }) => severity === 'blocker').length
  const space = job.value?.target.restrictedSpace
  const message = [
    t('migrationPublishConfirm', { count }),
    ...(space ? [t('migrationPublishRestricted', { name: space })] : []),
    ...(drafts > count ? [t('migrationDraftsKept', { count: drafts - count })] : []),
    ...(blockers ? [t('migrationPublishBlocked', { count: blockers })] : []),
  ].join('\n')
  if (!await ask({ message, confirmLabel: t('migrationPublish', { count }) })) return
  publishing.value = { done: 0, total: count }
  published.value = ''
  error.value = null
  let done = 0
  let failed = 0
  try {
    // The server publishes a few at a time and says where to go on.
    for (let after: number | null = -1; after !== null;) {
      const result: { published: number; failed: number; next: number | null } = await Api.adminPublishMigration(props.id, after)
      done += result.published
      failed += result.failed
      after = result.next
      publishing.value = { done, total: Math.max(count, done) }
    }
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    publishing.value = null
    published.value = failed ? t('migrationPublishedPartly', { count: done, failed }) : t('migrationPublishedPages', { count: done })
    await pagesStore.refresh()
    await runChecks()
  }
}

// What was published is no longer so once the job moves on, such as to a rollback.
watch(() => job.value?.phase, () => { published.value = '' })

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
  return counts.filter(([, count]) => count > 0)
})
const applying = ref(false)
const hasBackup = ref(false)

function openApply(): void {
  hasBackup.value = false
  applying.value = true
}

async function apply(): Promise<void> {
  applying.value = false
  await act(() => Api.adminApplyMigration(props.id, hasBackup.value))
}

async function download(format: 'csv' | 'json' | 'log', section?: 'checks'): Promise<void> {
  error.value = null
  try {
    downloadBlob(await Api.adminMigrationReport(props.id, format, activeLocale(), section), `import-${props.id}${section ? '-checks' : ''}.${format}`)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function downloadTeamReport(): Promise<void> {
  error.value = null
  try {
    // The report says what is there now, and the files are compared as on the screen.
    if (hasChecks.value) await runChecks()
    const report = JSON.parse(await (await Api.adminMigrationReport(props.id, 'json', activeLocale())).text()) as MigrationJsonReport
    const html = teamReport({ ...report, checks: checks.value ?? report.checks }, window.location.origin)
    downloadBlob(new Blob([html], { type: 'text/html' }), `import-${props.id}.html`)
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
})
</script>

<template>
  <section>
    <div class="mb-3">
      <button class="quiet-link mb-3 text-left text-sm" type="button" @click="emit('close')">{{ t('allMigrations') }}</button>
      <h2 v-if="job" ref="heading" class="break-words font-semibold outline-none" tabindex="-1">{{ job.name }}</h2>
      <p v-if="job" class="text-sm text-[var(--c-text-muted)]">{{ migrationSourceLabel(job.adapter) }} · {{ formatLocalDateTime(job.createdAt) }}</p>
      <p v-if="job?.target.mapRestrictions" class="max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationMapRestrictionsNote') }}</p>
      <p v-if="job?.target.restrictedSpace" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationRestrictedSpaceNote', { name: job.target.restrictedSpace }) }}
      </p>
      <p v-if="job?.continues" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationContinuesNote', { name: job.continues.name ?? t('migrationImportedUnnamed'), date: formatLocalDateTime(job.continues.importedAt) }) }}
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
          <p class="font-medium">{{ job.cancelling ? t('migrationCancelling') : migrationStateLabel(job) }}</p>
          <p v-if="job.reason" class="max-w-3xl text-sm">{{ migrationRemark({ code: job.reason, message: job.message }) }}</p>
          <p v-if="job.retryAt" class="text-sm">{{ t('migrationRetryAt', { time: formatLocalDateTime(job.retryAt) }) }}</p>
          <p v-if="job.cleanedAt" class="text-sm">{{ t('migrationCleaned', { date: formatLocalDateTime(job.cleanedAt) }) }}</p>
          <p v-if="isPlan && !isActive" class="max-w-3xl text-sm">{{ t('migrationPlanHint') }}</p>
          <p v-if="emptyText" class="max-w-3xl font-semibold">{{ emptyText }}</p>
          <p v-else-if="checks" class="max-w-3xl font-semibold">{{ verdictText(checks) }}</p>
          <p v-if="publishing" class="text-sm">{{ t('migrationPublishing', publishing) }}</p>
          <p v-else-if="published" class="text-sm">{{ published }}</p>
        </div>
        <div v-if="progress" class="grid max-w-lg gap-1.5">
          <progress class="w-full accent-[var(--c-accent)]" :value="progress.done" :max="progress.total" :aria-label="migrationStateLabel(job)"></progress>
          <p class="text-sm">{{ t('migrationProgress', progress) }}</p>
        </div>
        <MigrationUpload v-if="can('upload')" :job="job" :given="file" @changed="job = $event" @uploaded="step('check')" />
        <div class="flex flex-wrap gap-2">
          <button v-if="can('apply') && !isEmptyPlan" class="btn-primary" type="button" :disabled="busy" @click="openApply">{{ t('migrationApply') }}</button>
          <button v-if="isHeld" class="btn-primary" type="button" :disabled="busy" @click="emit('renew', job, 'again')">{{ t('migrationCreateAgain') }}</button>
          <button v-if="needsOtherFile" class="btn-primary" type="button" :disabled="busy" @click="emit('renew', job, 'other-file')">{{ t('migrationOtherFile') }}</button>
          <button v-if="can('resume')" :class="needsOtherFile ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('resume')">{{ t('migrationResume') }}</button>
          <button v-if="can('prepare')" :class="isPlan ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('prepare')">{{ isPlan ? t('migrationPrepareAgain') : t('migrationPrepare') }}</button>
          <button v-if="can('check') && job.phase !== 'stage'" :class="can('prepare') ? 'btn-ghost border border-[var(--c-border)]' : 'btn-primary'" type="button" :disabled="busy" @click="step('check')">{{ t('migrationCheck') }}</button>
          <button v-if="can('cancel')" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="busy" @click="cancel">{{ t('migrationCancel') }}</button>
        </div>
      </div>

      <MigrationContents v-if="job.summary || job.inventory" :job="job" :checks="checks" :connected="isConnected">
        <MigrationDatabases v-if="job.summary?.bases?.total && !job.cleanedAt" :job-id="job.id" :version="`${itemsVersion},${decisions}`" />
        <!-- Before the contents are read, what the check of the source found. Afterwards it is among the checks. -->
        <ul v-if="!job.summary && job.inventory?.findings.length" class="grid max-w-3xl gap-1.5 text-sm">
          <li v-for="(finding, index) in job.inventory.findings" :key="index">
            <strong class="font-semibold">{{ severityLabel(finding) }}</strong>{{ t('labelSeparator') }}{{ migrationRemark(finding) }}<template v-if="finding.count"> ({{ finding.count }})</template>
          </li>
        </ul>
      </MigrationContents>

      <!-- What was rolled back is not going to be released. -->
      <MigrationChecks
        v-if="hasChecks"
        :checks="checks" :running="checking" :error="checksError" :written="job.phase === 'apply'" :can-resume="can('resume')"
        :busy="busy || publishing !== null" :can-compare-files="job.phase === 'apply' && !isSmall"
        @publish="publish" @resume="step('resume')" @decide="items?.showConflicts()" @renew="emit('renew', job!, 'newer')"
        @compare="(itemId, title) => comparing = { itemId, title }" @run="runChecks"
      />

      <section class="grid grid-cols-1 gap-3" aria-labelledby="migration-after-heading">
        <h3 id="migration-after-heading" class="font-semibold">{{ t('migrationAfter') }}</h3>
        <div class="flex flex-wrap gap-2">
          <template v-if="job.summary">
            <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="downloadTeamReport">{{ t('migrationReportHtml') }}</button>
            <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="download('csv')">{{ t('migrationReportCsv') }}</button>
            <button v-if="hasChecks" class="btn-ghost border border-[var(--c-border)]" type="button" @click="download('csv', 'checks')">{{ t('migrationChecksCsv') }}</button>
          </template>
          <button v-if="job.importedId && !isActive" class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('renew', job, 'newer')">{{ t('migrationRenew') }}</button>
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
        v-if="job.summary && !job.cleanedAt" ref="items" :job-id="job.id" :version="itemsVersion" :editable="can('apply')"
        :with-databases="Boolean(job.summary.bases?.total)" :review="job.target.conflicts === 'review'"
        :conflicts="job.summary.pages.conflicts" @decided="decided"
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

    <ModalDialog :open="applying" :title="t('migrationApply')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="applying = false">
      <form v-if="job?.summary" class="grid gap-4" @submit.prevent="apply">
        <h2 class="text-lg font-semibold">{{ t('migrationApply') }}</h2>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <template v-for="[label, count] in applyCounts" :key="label"><dt>{{ t(label) }}</dt><dd>{{ count }}</dd></template>
        </dl>
        <p v-if="countOf(checks, 'overwrites-changed')" class="text-sm font-semibold">{{ t('migrationApplyOverwrites', { count: countOf(checks, 'overwrites-changed') }) }}</p>
        <!-- Only pages wait for a decision. -->
        <p v-if="job.summary.pages.conflicts && job.target.conflicts === 'review'" class="text-sm font-semibold">{{ t('migrationApplyUndecided') }}</p>
        <p class="text-sm text-[var(--c-text-muted)]">{{ t('migrationBackupHint') }}</p>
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
