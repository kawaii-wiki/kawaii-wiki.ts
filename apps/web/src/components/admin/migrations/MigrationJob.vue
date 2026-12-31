<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef } from 'vue'
import { Api, type MigrationAdapterView, type MigrationJobDetails, type MigrationLogView } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { downloadBlob } from '@/lib/download'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n } from '@/lib/i18n'
import { migrationRemark, migrationSourceLabel, migrationStateLabel } from '@/lib/migrations'
import { useDialogs } from '@/composables/useDialogs'
import { usePages } from '@/stores/pages'
import ModalDialog from '@/components/ModalDialog.vue'
import Skeleton from '@/components/Skeleton.vue'
import AdminAsyncState from '../AdminAsyncState.vue'
import MigrationCapabilities from './MigrationCapabilities.vue'
import MigrationChecks from './MigrationChecks.vue'
import MigrationDatabases from './MigrationDatabases.vue'
import MigrationItems from './MigrationItems.vue'
import MigrationNumbers from './MigrationNumbers.vue'
import MigrationUpload from './MigrationUpload.vue'

const props = defineProps<{ id: string; sources: readonly MigrationAdapterView[] }>()
const emit = defineEmits<{ close: [] }>()
const { formatDateTime, t } = useI18n()
const dialogs = useDialogs()
const pagesStore = usePages()

const POLL_MS = 2_000
const LOG_ENTRIES = 200
const severities = { blocker: 'migrationBlocker', warning: 'migrationWarning', info: 'migrationNote' } as const
const reports = { html: 'migrationReportHtml', csv: 'migrationReportCsv', json: 'migrationReportJson', log: 'migrationLogText' } as const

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
const capabilities = computed(() => adapter.value?.capabilities ?? [])
const isConnected = computed(() => adapter.value?.input === 'connection')
const isPlan = computed(() => job.value?.phase === 'stage')
/** Reading again after every item would be a lot, so the list follows the steps of the job. */
const decisions = ref(0)
const conflictCount = computed(() => {
  const { pages, assets, bases } = job.value?.summary ?? {}
  return (pages?.conflicts ?? 0) + (assets?.conflicts ?? 0) + (bases?.conflicts ?? 0)
})
const itemsVersion = computed(() => [job.value?.phase, job.value?.status, job.value?.updatedAt === undefined || isActive.value ? '' : job.value.updatedAt].join())

const progress = computed(() => {
  const { phase, summary, inventory, remaining = 0 } = job.value ?? {}
  if (!isActive.value || !summary) return null
  const known = summary.pages.total + summary.assets.total + (summary.bases?.total ?? 0)
  if (phase === 'apply' || phase === 'rollback') return { done: known - remaining, total: known }
  const total = inventory ? inventory.pages + inventory.assets + (inventory.bases ?? 0) : 0
  return phase === 'stage' && total ? { done: Math.min(known, total), total } : null
})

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
  }
}

const step = (name: 'check' | 'prepare' | 'cancel' | 'resume' | 'roll-back'): Promise<boolean> => act(() => Api.adminMigrationStep(props.id, name))

async function decided(): Promise<void> {
  decisions.value += 1
  await load()
}

async function rollBack(): Promise<void> {
  // Taking back restrictions lets people read what they could not, so the question says so.
  const message = t(job.value?.target.mapRestrictions ? 'migrationRollBackConfirmRestricted' : 'migrationRollBackConfirm')
  if (await dialogs.confirm({ message, danger: true, confirmLabel: t('migrationRollBack') })) await step('roll-back')
}

async function remove(): Promise<void> {
  if (!await dialogs.confirm({ message: t('migrationDeleteConfirm'), danger: true, confirmLabel: t('migrationDelete') })) return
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

async function download(format: keyof typeof reports): Promise<void> {
  error.value = null
  try {
    downloadBlob(await Api.adminMigrationReport(props.id, format, activeLocale()), `import-${props.id}.${format}`)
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
      <p v-if="job" class="text-sm text-[var(--c-text-muted)]">{{ migrationSourceLabel(job.adapter) }} · {{ formatDateTime(job.createdAt) }}</p>
      <p v-if="job?.target.mapRestrictions" class="max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationMapRestrictionsNote') }}</p>
      <p v-if="job?.target.restrictedSpace" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationRestrictedSpaceNote', { name: job.target.restrictedSpace }) }}
      </p>
      <p v-if="job?.continues" class="break-words text-sm text-[var(--c-text-muted)]">
        {{ t('migrationContinuesNote', { name: job.continues.name ?? t('migrationImportedUnnamed'), date: formatDateTime(job.continues.importedAt) }) }}
      </p>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <Skeleton v-if="!job && loading" :label="t('loadingMigrations')" :lines="6" />
    <div v-else-if="job" class="grid grid-cols-1 gap-8">
      <div class="grid grid-cols-1 gap-3">
        <div role="status">
          <p class="font-medium">{{ job.cancelling ? t('migrationCancelling') : migrationStateLabel(job) }}</p>
          <p v-if="job.reason" class="max-w-3xl text-sm">{{ migrationRemark({ code: job.reason, message: job.message }) }}</p>
          <p v-if="job.retryAt" class="text-sm">{{ t('migrationRetryAt', { time: formatDateTime(job.retryAt) }) }}</p>
          <p v-if="job.cleanedAt" class="text-sm">{{ t('migrationCleaned', { date: formatDateTime(job.cleanedAt) }) }}</p>
        </div>
        <div v-if="progress" class="grid max-w-lg gap-1.5">
          <progress class="w-full accent-[var(--c-accent)]" :value="progress.done" :max="progress.total" :aria-label="migrationStateLabel(job)"></progress>
          <p class="text-sm">{{ t('migrationProgress', progress) }}</p>
        </div>
        <MigrationUpload v-if="can('upload')" :job="job" @changed="job = $event" @uploaded="step('check')" />
        <div class="flex flex-wrap gap-2">
          <button v-if="can('apply')" class="btn-primary" type="button" :disabled="busy" @click="openApply">{{ t('migrationApply') }}</button>
          <button v-if="can('resume')" class="btn-primary" type="button" :disabled="busy" @click="step('resume')">{{ t('migrationResume') }}</button>
          <button v-if="can('prepare')" :class="isPlan ? 'btn-ghost' : 'btn-primary'" type="button" :disabled="busy" @click="step('prepare')">{{ isPlan ? t('migrationPrepareAgain') : t('migrationPrepare') }}</button>
          <button v-if="can('check')" :class="can('prepare') ? 'btn-ghost' : 'btn-primary'" type="button" :disabled="busy" @click="step('check')">{{ t('migrationCheck') }}</button>
          <button v-if="can('cancel')" class="btn-ghost" type="button" :disabled="busy" @click="step('cancel')">{{ t('migrationCancel') }}</button>
          <button v-if="can('roll-back')" class="btn-danger" type="button" :disabled="busy" @click="rollBack">{{ t('migrationRollBack') }}</button>
          <button v-if="can('delete')" class="btn-danger" type="button" :disabled="busy" @click="remove">{{ t('migrationDelete') }}</button>
        </div>
      </div>

      <!-- What was rolled back is not going to be released. -->
      <MigrationChecks
        v-if="job.summary && !isActive && job.phase !== 'rollback'" :job-id="job.id" :version="itemsVersion"
        :written="job.phase === 'apply'" :connected="isConnected" :decisions="decisions"
      />

      <section v-if="job.summary">
        <h3 class="font-semibold">{{ isPlan ? t('migrationPlan') : t('migrationResult') }}</h3>
        <p v-if="isPlan" class="text-sm text-[var(--c-text-muted)]">{{ t('migrationPlanHint') }}</p>
        <MigrationNumbers class="mt-2" :summary="job.summary" :label="isPlan ? t('migrationPlan') : t('migrationResult')" />
      </section>

      <MigrationDatabases v-if="job.summary?.bases?.total && !job.cleanedAt" :job-id="job.id" :version="`${itemsVersion},${decisions}`" />

      <section v-if="job.inventory" class="grid grid-cols-1 gap-3">
        <h3 class="font-semibold">{{ t('migrationInventory') }}</h3>
        <ul v-if="job.inventory.findings.length || job.sameAs.length" class="grid max-w-3xl gap-1.5 text-sm">
          <li v-for="(finding, index) in job.inventory.findings" :key="index">
            <strong class="font-semibold">{{ t(severities[finding.severity]) }}</strong>{{ t('labelSeparator') }}{{ migrationRemark(finding) }}<template v-if="finding.count"> ({{ finding.count }})</template>
          </li>
          <li v-for="earlier in job.sameAs.slice(0, 1)" :key="earlier.id">
            {{ t(job.continues ? 'migrationSameAs' : 'migrationSameAsOther', { name: earlier.name, date: earlier.finishedAt === null ? '' : formatDateTime(earlier.finishedAt) }) }}
          </li>
        </ul>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-x-8 gap-y-4">
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-4 gap-y-1.5 text-sm">
            <dt class="text-[var(--c-text-muted)]">{{ t('pages') }}</dt><dd>{{ job.inventory.pages }}</dd>
            <dt class="text-[var(--c-text-muted)]">{{ t('migrationFiles') }}</dt><dd>{{ job.inventory.assets }}</dd>
            <template v-if="job.inventory.bases"><dt class="text-[var(--c-text-muted)]">{{ t('migrationDatabases') }}</dt><dd>{{ job.inventory.bases }}</dd></template>
            <dt class="text-[var(--c-text-muted)]">{{ t('migrationUnsupported') }}</dt><dd>{{ job.inventory.unsupported }}</dd>
            <dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceSize') }}</dt><dd>{{ formatBytes(job.inventory.bytes) }}</dd>
            <template v-if="job.inventory.sourceVersion"><dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceVersion') }}</dt><dd>{{ job.inventory.sourceVersion }}</dd></template>
            <template v-if="job.sourceHash"><dt class="text-[var(--c-text-muted)]">{{ t('migrationSourceHash') }}</dt><dd class="break-all font-mono text-xs">{{ job.sourceHash }}</dd></template>
          </dl>
          <MigrationCapabilities v-if="job.phase === 'preflight' || isPlan" :capabilities="capabilities" />
        </div>
      </section>

      <MigrationItems
        v-if="job.summary && !job.cleanedAt" :job-id="job.id" :version="itemsVersion" :editable="can('apply')"
        :with-databases="Boolean(job.summary.bases?.total)" :review="job.target.conflicts === 'review'" @decided="decided"
      />

      <section v-if="log.length" class="grid grid-cols-1 gap-3">
        <h3 class="font-semibold">{{ t('migrationReport') }}</h3>
        <div class="flex flex-wrap gap-2">
          <button v-for="(label, format) in reports" :key="format" class="btn-ghost" type="button" @click="download(format)">{{ t(label) }}</button>
        </div>
        <ol class="max-h-64 overflow-y-auto text-sm" tabindex="0" :aria-label="t('migrationLogText')">
          <li v-for="entry in log" :key="entry.id" class="grid gap-x-3 py-1 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <time class="text-[var(--c-text-muted)]">{{ formatDateTime(entry.createdAt) }}</time>
            <span class="break-words">{{ migrationRemark(entry) }}</span>
          </li>
        </ol>
      </section>
    </div>

    <ModalDialog :open="applying" :title="t('migrationApply')" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="applying = false">
      <form v-if="job?.summary" class="grid gap-4" @submit.prevent="apply">
        <h2 class="text-lg font-semibold">{{ t('migrationApply') }}</h2>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          <dt>{{ t('migrationNewPages') }}</dt><dd>{{ job.summary.pages.created }}</dd>
          <dt>{{ t('migrationUpdatedPages') }}</dt><dd>{{ job.summary.pages.updated }}</dd>
          <dt>{{ t('migrationNewFiles') }}</dt><dd>{{ job.summary.assets.created }}</dd>
          <template v-if="job.summary.bases?.total">
            <dt>{{ t('migrationNewDatabases') }}</dt><dd>{{ job.summary.bases.created }}</dd>
            <dt>{{ t('migrationUpdatedDatabases') }}</dt><dd>{{ job.summary.bases.updated }}</dd>
          </template>
          <template v-if="conflictCount"><dt>{{ t('migrationConflict') }}</dt><dd>{{ conflictCount }}</dd></template>
        </dl>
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
