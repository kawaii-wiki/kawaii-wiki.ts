<script setup lang="ts">
/** What has to be looked at before a cut-over, each with what can be done about it here. */
import { computed, ref } from 'vue'
import type { MigrationCheck, MigrationChecks } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationFindingText } from '@/lib/migrations'
import { exampleRemarks, severityLabel } from '@/lib/migrationOutcome'
import MigrationGroups from './MigrationGroups.vue'
import MigrationIdentities from './MigrationIdentities.vue'
import MigrationSpaceAccess from './MigrationSpaceAccess.vue'

const props = defineProps<{
  checks: MigrationChecks | null
  running: boolean
  error: string | null
  /** The job has begun to write, so the numbers are what is in the wiki. */
  written: boolean
  /** Another attempt could write what is missing. */
  canResume: boolean
  /** Drafts are being published. */
  busy: boolean
  /** The files are too many to read them all back without being asked. */
  canCompareFiles: boolean
  /** Where restricted content went, which only administrators read. */
  restrictedSpace?: string
  /** How far publishing has come, while it runs. */
  publishing?: { readonly done: number; readonly total: number } | null
  /** Somebody stopped the job before it had written everything. */
  stopped?: boolean
  /** Restrictions of the source are carried over, to the people and groups that are connected here. */
  mapping?: boolean
  /** Applying would write nothing. */
  nothing?: boolean
  /** Nothing is published while a conflict waits to be decided. */
  holdsConflicts?: boolean
}>()
const emit = defineEmits<{
  publish: []
  stop: []
  resume: []
  decide: []
  renew: [mode: 'again' | 'newer']
  compare: [itemId: string, title: string]
  run: [compareFiles: boolean]
  /** Somebody of the source has been connected among the findings, or not any more. */
  connected: []
}>()
const { formatLocalDateTime, t } = useI18n()

const SHORT = 3
// A file that is missing may be missing in the source, which no further attempt writes.
const RETRIED: readonly string[] = ['page-failed', 'database-failed']

// Where rights are carried over, whom nobody connects cannot read, and who reads what is told below depends on it.
const isFirst = ({ code }: MigrationCheck): boolean => Boolean(props.mapping) && (code === 'people-unconnected' || code === 'groups-unconnected')
const connects = computed(() => props.checks?.findings.filter(isFirst) ?? [])
/** What stops the release and what to look at are to be worked through; notes are only there to read. */
const tasks = computed(() => props.checks?.findings.filter((finding) => finding.severity !== 'info') ?? [])
const notes = computed(() => props.checks?.findings.filter((finding) => finding.severity === 'info' && !isFirst(finding)) ?? [])
const isHeld = computed(() => Boolean(props.holdsConflicts) && (props.checks?.findings.some(({ code }) => code === 'needs-review') ?? false))
const lists = computed(() => [
  { key: 'connect', label: 'migrationChecksConnect' as const, findings: connects.value },
  { key: 'tasks', label: 'migrationChecksFindings' as const, findings: tasks.value },
  { key: 'notes', label: 'migrationNote' as const, findings: notes.value },
])

/** The people and groups to connect are only read once somebody opens them. */
const opened = ref(new Set<string>())
const toggle = (code: string, event: Event): void => {
  if ((event.target as HTMLDetailsElement).open) opened.value = new Set([...opened.value, code])
}
const keyOf = ({ code, message }: MigrationCheck): string => `${code} ${message}`
/** What can be looked at side by side: what applying replaces, and after writing what was left as it was. */
const isCompared = ({ code }: MigrationCheck): boolean => code === 'overwrites-changed'
  || (props.written && (code === 'conflict' || code === 'needs-review' || code === 'kept-by-decision'))
/** Files and things of the source have no page to name, so their titles stand for them. */
const nameOf = ({ path, title }: MigrationCheck['examples'][number]): string => path ?? title
</script>

<template>
  <section class="grid grid-cols-1 gap-3" aria-labelledby="migration-checks-heading">
    <h3 id="migration-checks-heading" class="font-semibold">{{ t('migrationChecks') }}</h3>
    <p v-if="running" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('migrationChecksRunning') }}</p>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <template v-if="checks">
      <!-- Who can read what came is part of the decision to switch over. -->
      <p v-if="written && restrictedSpace" class="max-w-3xl text-sm">
        {{ t('migrationRestrictedReaders', { name: restrictedSpace }) }}
        <RouterLink class="quiet-link" :to="`/_spaces/${restrictedSpace}`" target="_blank">{{ t('migrationOpenSpace') }}</RouterLink>
      </p>
      <p v-if="!tasks.length && !connects.length" class="text-sm">{{ t('migrationChecksNothing') }}</p>
      <template v-for="{ key, label, findings } in lists" :key="key">
        <MigrationSpaceAccess v-if="key === 'tasks' && checks.spaceAccess?.length" :spaces="checks.spaceAccess" :written="written" />
        <component :is="key === 'notes' ? 'details' : 'div'" v-if="findings.length" class="max-w-3xl text-sm">
          <summary v-if="key === 'notes'" class="cursor-pointer text-[var(--c-text-muted)]">{{ t('migrationChecksNotes', { count: findings.length }) }}</summary>
          <ul class="grid divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]" :aria-label="t(label)">
            <li v-for="finding in findings" :key="keyOf(finding)" class="grid gap-1.5 py-3">
              <p>
                <!-- Connecting is a step to take, not a remark of some weight. -->
                <template v-if="key !== 'connect'">
                  <strong class="font-semibold" :class="finding.severity === 'blocker' ? 'text-red-700 dark:text-red-400' : ''">{{ severityLabel(finding) }}</strong>{{ t('labelSeparator') }}
                </template>{{ migrationFindingText(finding, checks.stage) }} ({{ finding.count }})
              </p>
              <ul v-if="finding.examples.length" class="grid gap-1 break-all text-[var(--c-text-muted)]">
                <li v-for="(example, index) in finding.examples.slice(0, SHORT)" :key="index">
                  <RouterLink v-if="example.isInWiki" class="quiet-link" :to="`/${example.path}`" target="_blank">{{ nameOf(example) }}</RouterLink>
                  <span v-else>{{ nameOf(example) }}</span>
                  <button
                    v-if="isCompared(finding) && example.itemId" class="quiet-link ml-2" type="button"
                    :aria-label="t('migrationCompareItem', { name: example.title })" @click="emit('compare', example.itemId, example.title)"
                  >{{ t('migrationCompare') }}</button>
                  <p v-for="(remark, at) in exampleRemarks(example)" :key="at" class="pl-4">{{ remark }}</p>
                </li>
              </ul>
              <details v-if="finding.examples.length > SHORT" class="break-all text-[var(--c-text-muted)]">
                <summary class="cursor-pointer">{{ t('migrationChecksMore', { count: finding.examples.length - SHORT }) }}</summary>
                <ul class="grid gap-1">
                  <li v-for="(example, index) in finding.examples.slice(SHORT)" :key="index">
                    <RouterLink v-if="example.isInWiki" class="quiet-link" :to="`/${example.path}`" target="_blank">{{ nameOf(example) }}</RouterLink>
                    <span v-else>{{ nameOf(example) }}</span>
                    <button
                      v-if="isCompared(finding) && example.itemId" class="quiet-link ml-2" type="button"
                      :aria-label="t('migrationCompareItem', { name: example.title })" @click="emit('compare', example.itemId, example.title)"
                    >{{ t('migrationCompare') }}</button>
                    <p v-for="(remark, at) in exampleRemarks(example)" :key="at" class="pl-4">{{ remark }}</p>
                  </li>
                </ul>
                <p v-if="finding.count > finding.examples.length">{{ t('migrationChecksRest', { count: finding.count - finding.examples.length }) }}</p>
              </details>

              <p v-if="finding.code === 'file-missing'" class="text-[var(--c-text-muted)]">{{ t('migrationFileMissingHint') }}</p>

              <template v-if="finding.code === 'drafts'">
                <p v-if="!written" v-show="!nothing" class="text-[var(--c-text-muted)]">{{ t('migrationDraftsLater') }}</p>
                <p v-else-if="publishing" class="flex flex-wrap items-center gap-3">
                  <span role="status">{{ t('migrationPublishing', publishing) }}</span>
                  <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('stop')">{{ t('migrationPublishStop') }}</button>
                </p>
                <p v-else-if="isHeld">{{ t('migrationPublishHeld') }}</p>
                <template v-else-if="!stopped">
                  <p v-if="checks.publishable || checks.changedDrafts.count" class="flex flex-wrap items-center gap-2">
                    <button
                      :class="checks.publishable ? 'btn-primary' : 'btn-ghost border border-[var(--c-border)]'" type="button"
                      :disabled="busy || running" @click="emit('publish')"
                    >{{ checks.publishable ? t('migrationPublish', { count: checks.publishable }) : t('migrationPublishOnlyChanged') }}</button>
                  </p>
                  <p v-if="checks.changedDrafts.count" class="text-[var(--c-text-muted)]">{{ t('migrationDraftsChanged', { count: checks.changedDrafts.count }) }}</p>
                  <p v-if="finding.count > checks.publishable + checks.changedDrafts.count" class="text-[var(--c-text-muted)]">
                    {{ t('migrationDraftsKept', { count: finding.count - checks.publishable - checks.changedDrafts.count }) }}
                  </p>
                </template>
              </template>
              <p v-else-if="finding.code === 'restricted-left-out'">
                <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('renew', written ? 'newer' : 'again')">{{ t('migrationChooseRestricted') }}</button>
              </p>
              <p v-else-if="finding.code === 'space-left-out'">
                <RouterLink class="quiet-link" to="/_spaces" target="_blank">{{ t('spaces') }}</RouterLink>
              </p>
              <p v-else-if="finding.code === 'space-readers-wider'">
                <RouterLink class="quiet-link" to="/_spaces" target="_blank">{{ t('createSpace') }}</RouterLink>
              </p>
              <p v-else-if="finding.code === 'conflict' && !written">
                <button class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('decide')">{{ t('migrationDecideConflicts') }}</button>
              </p>
              <p v-else-if="finding.code === 'needs-review'">
                <button v-if="!written" class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('decide')">{{ t('migrationDecideConflicts') }}</button>
                <button v-else class="btn-ghost border border-[var(--c-border)]" type="button" @click="emit('renew', 'newer')">{{ t('migrationRenew') }}</button>
              </p>
              <p v-else-if="canResume && RETRIED.includes(finding.code)">
                <button class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="busy" @click="emit('resume')">{{ t('migrationResume') }}</button>
              </p>
              <details v-else-if="finding.code === 'people-unconnected'" @toggle="toggle(finding.code, $event)">
                <summary class="quiet-link cursor-pointer">{{ t('migrationConnectPeople') }}</summary>
                <MigrationIdentities v-if="opened.has(finding.code)" @changed="emit('connected')" />
              </details>
              <details v-else-if="finding.code === 'groups-unconnected'" @toggle="toggle(finding.code, $event)">
                <summary class="quiet-link cursor-pointer">{{ t('migrationConnectGroups') }}</summary>
                <MigrationGroups v-if="opened.has(finding.code)" @changed="emit('connected')" />
              </details>
            </li>
          </ul>
        </component>
      </template>
    </template>
    <div class="flex flex-wrap gap-2">
      <!-- Before anything is written, updating the preview checks again as well. -->
      <button v-if="written || error" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="running" @click="emit('run', false)">{{ t('migrationChecksRun') }}</button>
      <!-- Running it again can change nothing to see, so the time shows that it ran. -->
      <p v-if="written && checks && !running" class="self-center text-sm text-[var(--c-text-muted)]">{{ t('migrationChecksAt', { time: formatLocalDateTime(checks.generatedAt) }) }}</p>
      <button v-if="canCompareFiles" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="running" @click="emit('run', true)">{{ t('migrationChecksCompareFiles') }}</button>
    </div>
  </section>
</template>
