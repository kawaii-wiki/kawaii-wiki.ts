<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { Api, type MigrationCheck, type MigrationChecks, type MigrationExpectation } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { downloadBlob } from '@/lib/download'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n } from '@/lib/i18n'
import { migrationFindingText } from '@/lib/migrations'

const props = defineProps<{
  jobId: string
  /** Changes whenever the items may have changed, and what was checked is out of date. */
  version: string
  /** The job has begun to write, so there are files in the wiki to read back. */
  written: boolean
  /** The source is read through a connection, so it shows what one account can see. */
  connected: boolean
  /** How often a conflict has been decided since the job was opened. */
  decisions: number
}>()
const { formatDateTime, t } = useI18n()

const SHORT = 3
const severities = { blocker: 'migrationChecksStops', warning: 'migrationWarning', info: 'migrationNote' } as const
const kinds = {
  pages: 'pages', files: 'migrationFiles', bytes: 'migrationChecksSize', databases: 'migrationDatabases', comments: 'comments',
  versions: 'migrationChecksVersions',
  restrictions: 'migrationChecksRestrictions', people: 'migrationChecksPeople', groups: 'migrationChecksGroups',
} as const
const statuses = {
  matched: 'migrationChecksMatched', short: 'migrationChecksShort', unknown: 'migrationChecksUnknown', 'not-imported': 'migrationChecksNotImported',
} as const

const checks = shallowRef<MigrationChecks | null>(null)
const compareFiles = ref(false)
/** A decision made after the checks ran: what they say may no longer hold. */
const isStale = ref(false)
const running = ref(false)
const error = ref<string | null>(null)
let generation = 0

watch(() => props.decisions, () => {
  if (checks.value) isStale.value = true
})

watch(() => [props.jobId, props.version], () => {
  generation += 1
  checks.value = null
  error.value = null
  running.value = false
})

async function run(): Promise<void> {
  const current = ++generation
  running.value = true
  error.value = null
  checks.value = null
  isStale.value = false
  try {
    const found = await Api.adminMigrationChecks(props.jobId, props.written && compareFiles.value)
    if (current === generation) checks.value = found
  } catch (e) {
    if (current === generation) error.value = friendlyError(e)
  } finally {
    if (current === generation) running.value = false
  }
}

async function download(): Promise<void> {
  error.value = null
  try {
    downloadBlob(await Api.adminMigrationReport(props.jobId, 'csv', activeLocale(), 'checks'), `import-${props.jobId}-checks.csv`)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

/** Sizes that differ by less than the rounding shows are written out, so that the difference can be seen. */
const amount = ({ of, expected, read, present }: MigrationExpectation, value: number | null): string => {
  if (value === null) return '—'
  if (of !== 'bytes') return String(value)
  const sizes = [expected, read, present].filter((size) => size !== null)
  const isRounded = new Set(sizes).size > 1 && new Set(sizes.map(formatBytes)).size === 1
  return isRounded ? `${value} B` : formatBytes(value)
}
/** People and groups are not missing: nobody has said yet who they are here. */
const stateOf = ({ of, status }: MigrationExpectation): string =>
  t(status === 'short' && (of === 'people' || of === 'groups') ? 'migrationChecksUnconnected' : statuses[status])
const verdictOf = ({ verdict, findings }: MigrationChecks): string => {
  if (verdict === 'clear') return t('migrationChecksClear')
  const severity = verdict === 'blocked' ? 'blocker' : 'warning'
  const count = findings.filter((finding) => finding.severity === severity).length
  return t(verdict === 'blocked' ? 'migrationChecksBlocked' : 'migrationChecksWarnings', { count })
}
</script>

<template>
  <section class="grid grid-cols-1 gap-3" aria-labelledby="migration-checks-heading">
    <h3 id="migration-checks-heading" class="font-semibold">{{ t('migrationChecks') }}</h3>
    <p class="max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationChecksHint') }}</p>
    <label v-if="written" class="flex items-start gap-2 text-sm">
      <input v-model="compareFiles" class="mt-1" type="checkbox" />
      <span>{{ t('migrationChecksCompareFiles') }}</span>
    </label>
    <div class="flex flex-wrap gap-2">
      <button class="btn-ghost" type="button" :disabled="running" @click="run">{{ running ? t('migrationChecksRunning') : t('migrationChecksRun') }}</button>
      <button v-if="checks" class="btn-ghost" type="button" @click="download">{{ t('migrationChecksCsv') }}</button>
    </div>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <div role="status">
      <p v-if="checks" class="font-semibold" :class="checks.verdict === 'blocked' ? 'text-red-700 dark:text-red-400' : ''">{{ verdictOf(checks) }}</p>
      <p v-if="checks && isStale" class="font-semibold">{{ t('migrationChecksStale') }}</p>
    </div>
    <template v-if="checks">
      <p class="max-w-3xl text-sm text-[var(--c-text-muted)]">
        {{ t('migrationChecksAt', { time: formatDateTime(checks.generatedAt) }) }}
        {{ t(connected ? 'migrationChecksVisible' : 'migrationChecksFromExport') }}
      </p>
      <!-- Five short columns, which wrap rather than scroll on a narrow screen. -->
      <table class="compact-table max-w-3xl text-sm" :aria-label="t('migrationChecksCounts')">
        <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
          <tr>
            <th class="py-1.5 align-bottom font-medium" scope="col">{{ t('migrationChecksWhat') }}</th>
            <th class="whitespace-nowrap py-1.5 pl-2 text-right align-bottom font-medium" scope="col">{{ t('migrationChecksExpected') }}</th>
            <th class="whitespace-nowrap py-1.5 pl-2 text-right align-bottom font-medium" scope="col">{{ t('migrationChecksRead') }}</th>
            <th class="whitespace-nowrap py-1.5 pl-2 text-right align-bottom font-medium" scope="col">{{ t(checks.stage === 'plan' ? 'migrationChecksPlanned' : 'migrationChecksPresent') }}</th>
            <th class="whitespace-nowrap py-1.5 pl-3 align-bottom font-medium" scope="col">{{ t('migrationChecksState') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in checks.expectations" :key="row.of" class="border-b border-[var(--c-border)] align-top last:border-0">
            <th class="py-1.5 text-left font-normal" scope="row">{{ t(kinds[row.of]) }}</th>
            <td class="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums">{{ amount(row, row.expected) }}</td>
            <td class="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums">{{ amount(row, row.read) }}</td>
            <td class="whitespace-nowrap py-1.5 pl-2 text-right tabular-nums">{{ amount(row, row.present) }}</td>
            <td class="break-keep py-1.5 pl-3 [overflow-wrap:normal]" :class="row.status === 'short' ? 'font-semibold' : ''">{{ stateOf(row) }}</td>
          </tr>
        </tbody>
      </table>
      <ul v-if="checks.findings.length" class="grid max-w-3xl gap-2 text-sm" :aria-label="t('migrationChecksFindings')">
        <li v-for="finding in checks.findings" :key="`${finding.code} ${finding.message}`">
          <p>
            <strong class="font-semibold">{{ t(severities[finding.severity]) }}</strong>{{ t('labelSeparator') }}{{ migrationFindingText(finding) }} ({{ finding.count }})
          </p>
          <div v-if="finding.examples.length" class="break-all pl-4 text-[var(--c-text-muted)]">
            <p v-for="(example, index) in finding.examples.slice(0, SHORT)" :key="index">
              <RouterLink v-if="example.isInWiki" class="quiet-link" :to="`/${example.path}`" target="_blank">{{ example.path }}</RouterLink>
              <template v-else>{{ example.path ?? example.title }}</template>
            </p>
            <details v-if="finding.examples.length > SHORT">
              <summary class="cursor-pointer">{{ t('migrationChecksMore', { count: finding.examples.length - SHORT }) }}</summary>
              <p v-for="(example, index) in finding.examples.slice(SHORT)" :key="index">
                <RouterLink v-if="example.isInWiki" class="quiet-link" :to="`/${example.path}`" target="_blank">{{ example.path }}</RouterLink>
                <template v-else>{{ example.path ?? example.title }}</template>
              </p>
            </details>
            <p v-if="finding.count > finding.examples.length">{{ t('migrationChecksRest', { count: finding.count - finding.examples.length }) }}</p>
          </div>
        </li>
      </ul>
    </template>
  </section>
</template>
