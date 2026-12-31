<script setup lang="ts">
import { nextTick, onActivated, ref } from 'vue'
import { Api, type MigrationAdapterView, type MigrationImportedView, type MigrationJobDetails, type MigrationJobView } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationRemark, migrationSourceLabel, migrationStateLabel, type MigrationPrefill } from '@/lib/migrations'
import { useAsyncData } from '@/composables/useAsyncData'
import Skeleton from '@/components/Skeleton.vue'
import AdminAsyncState from './AdminAsyncState.vue'
import MigrationForm from './migrations/MigrationForm.vue'
import MigrationGroups from './migrations/MigrationGroups.vue'
import MigrationIdentities from './migrations/MigrationIdentities.vue'
import MigrationJob from './migrations/MigrationJob.vue'

const { formatLocalDateTime, t } = useI18n()
const LIMIT = 50

const sources = ref<MigrationAdapterView[]>([])
const imported = ref<MigrationImportedView[]>([])
const guestsRead = ref(false)
const offset = ref(0)
const creating = ref(false)
const openId = ref<string | null>(null)
/** The archive chosen with a new job, which the job sends. */
const file = ref<File | null>(null)
/** What an earlier job was told, while a new one is made from it. */
const prefill = ref<MigrationPrefill | null>(null)
const heading = ref<HTMLElement | null>(null)

const { data: result, loading, error, reload } = useAsyncData<{ total: number; jobs: MigrationJobView[] }>(async () => {
  const [known, jobs] = await Promise.all([Api.adminMigrationSources(), Api.adminMigrations({ limit: LIMIT, offset: offset.value })])
  sources.value = known.sources
  imported.value = known.imported
  guestsRead.value = known.guestsRead
  return jobs
}, { initial: { total: 0, jobs: [] } })

function show(next: number): void {
  offset.value = Math.max(0, next)
  void reload()
}

function created(job: MigrationJobDetails, chosen: File | null): void {
  creating.value = false
  file.value = chosen
  openId.value = job.id
}

function create(): void {
  prefill.value = null
  creating.value = true
}

function open(id: string): void {
  file.value = null
  openId.value = id
}

/** A new job from an earlier one: the same source once more, a newer version of what it brought, or another file in its place. */
async function renew(job: MigrationJobDetails, mode: 'again' | 'newer' | 'other-file' | 'untested' | 'unrelated'): Promise<void> {
  openId.value = null
  creating.value = false
  // What that job brought is listed once it has written something.
  await reload()
  const { adapter, name, target, options, continues, importedId } = job
  prefill.value = {
    adapter,
    options: mode === 'untested' ? { ...options, allowUntested: true } : options,
    ...(mode === 'again' ? { name } : {}),
    // Taken for a newer version of something else, its folder was that of the other.
    pathPrefix: mode === 'unrelated' ? '' : target.pathPrefix,
    conflicts: target.conflicts,
    defaultStatus: target.defaultStatus,
    restrictedSpace: target.restrictedSpace,
    mapRestrictions: target.mapRestrictions,
    mapSpacePermissions: target.mapSpacePermissions,
    continues: mode === 'unrelated' ? '' : (mode === 'newer' ? importedId : imported.value.find((item) => item.importedAt === continues?.importedAt)?.id) ?? '',
  }
  creating.value = true
}

async function close(): Promise<void> {
  openId.value = null
  await reload()
  await nextTick()
  heading.value?.focus()
}

let isFirst = true
onActivated(() => {
  if (!isFirst && openId.value === null) void reload()
  isFirst = false
})
</script>

<template>
  <MigrationJob v-if="openId" :id="openId" :key="openId" :sources="sources" :guests-read="guestsRead" :file="file" @close="close" @open="open" @renew="renew" />
  <section v-else>
    <h2 ref="heading" class="font-semibold outline-none" tabindex="-1">{{ t('adminMigrations') }}</h2>
    <p class="mb-3 mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationsDescription') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <MigrationForm v-if="creating" :sources="sources" :imported="imported" :guests-read="guestsRead" :prefill="prefill" @created="created" @cancel="creating = false" />
    <div v-else class="mb-3 flex flex-wrap gap-2">
      <button class="btn-primary" type="button" :disabled="!sources.length" @click="create">{{ t('newMigration') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading" @click="reload">{{ t('refresh') }}</button>
    </div>
    <Skeleton v-if="loading && !result.jobs.length" :label="t('loadingMigrations')" :lines="3" />
    <p v-else-if="!result.jobs.length" class="text-sm text-[var(--c-text-muted)]">{{ t('noMigrations') }}</p>
    <div v-else class="card overflow-x-auto" role="region" tabindex="0" :aria-label="t('adminMigrations')">
      <table class="compact-table text-sm">
        <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
          <tr>
            <th class="p-3 font-medium" scope="col">{{ t('name') }}</th>
            <th class="hidden p-3 font-medium sm:table-cell" scope="col">{{ t('status') }}</th>
            <th class="hidden p-3 font-medium sm:table-cell" scope="col">{{ t('migrationSource') }}</th>
            <th class="hidden whitespace-nowrap p-3 font-medium md:table-cell" scope="col">{{ t('updatedColumn') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in result.jobs" :key="job.id" class="border-b border-[var(--c-border)] align-top last:border-0">
            <td class="break-all p-3 sm:min-w-24 sm:break-words">
              <button class="quiet-link text-left font-medium" type="button" @click="open(job.id)">{{ job.name }}</button>
              <!-- A narrow screen has no room for a column of its own. -->
              <p class="break-words sm:hidden">{{ migrationStateLabel(job) }}</p>
              <!-- Jobs of one source go by the same name. -->
              <p class="text-[var(--c-text-muted)] md:hidden">{{ formatLocalDateTime(job.updatedAt) }}</p>
              <p v-if="job.status === 'failed' && job.reason" class="line-clamp-2 break-words text-[var(--c-text-muted)]">{{ migrationRemark({ code: job.reason, message: job.message }) }}</p>
            </td>
            <td class="hidden p-3 sm:table-cell sm:min-w-24">{{ migrationStateLabel(job) }}</td>
            <td class="hidden min-w-20 p-3 text-[var(--c-text-muted)] sm:table-cell">{{ migrationSourceLabel(job.adapter) }}</td>
            <td class="hidden p-3 text-[var(--c-text-muted)] md:table-cell">{{ formatLocalDateTime(job.updatedAt) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="result.total > LIMIT" class="mt-2 flex flex-wrap justify-end gap-2">
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || offset + result.jobs.length >= result.total" @click="show(offset + LIMIT)">{{ t('next') }}</button>
    </div>
    <MigrationIdentities />
    <MigrationGroups />
  </section>
</template>
