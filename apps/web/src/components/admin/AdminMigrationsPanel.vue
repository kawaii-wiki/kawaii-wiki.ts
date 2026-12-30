<script setup lang="ts">
import { nextTick, onActivated, ref } from 'vue'
import { Api, type MigrationAdapterView, type MigrationImportedView, type MigrationJobDetails, type MigrationJobView } from '@/lib/api'
import { useI18n } from '@/lib/i18n'
import { migrationSourceLabel, migrationStateLabel } from '@/lib/migrations'
import { useAsyncData } from '@/composables/useAsyncData'
import Skeleton from '@/components/Skeleton.vue'
import AdminAsyncState from './AdminAsyncState.vue'
import MigrationForm from './migrations/MigrationForm.vue'
import MigrationGroups from './migrations/MigrationGroups.vue'
import MigrationIdentities from './migrations/MigrationIdentities.vue'
import MigrationJob from './migrations/MigrationJob.vue'

const { formatDateTime, t } = useI18n()
const LIMIT = 50

const sources = ref<MigrationAdapterView[]>([])
const imported = ref<MigrationImportedView[]>([])
const offset = ref(0)
const creating = ref(false)
const openId = ref<string | null>(null)
const heading = ref<HTMLElement | null>(null)

const { data: result, loading, error, reload } = useAsyncData<{ total: number; jobs: MigrationJobView[] }>(async () => {
  const [known, jobs] = await Promise.all([Api.adminMigrationSources(), Api.adminMigrations({ limit: LIMIT, offset: offset.value })])
  sources.value = known.sources
  imported.value = known.imported
  return jobs
}, { initial: { total: 0, jobs: [] } })

function show(next: number): void {
  offset.value = Math.max(0, next)
  void reload()
}

function created(job: MigrationJobDetails): void {
  creating.value = false
  openId.value = job.id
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
  <MigrationJob v-if="openId" :id="openId" :key="openId" :sources="sources" @close="close" />
  <section v-else>
    <h2 ref="heading" class="font-semibold outline-none" tabindex="-1">{{ t('adminMigrations') }}</h2>
    <p class="mb-3 mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationsDescription') }}</p>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <MigrationForm v-if="creating" :sources="sources" :imported="imported" @created="created" @cancel="creating = false" />
    <div v-else class="mb-3 flex flex-wrap gap-2">
      <button class="btn-primary" type="button" :disabled="!sources.length" @click="creating = true">{{ t('newMigration') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading" @click="reload">{{ t('refresh') }}</button>
    </div>
    <Skeleton v-if="loading && !result.jobs.length" :label="t('loadingMigrations')" :lines="3" />
    <p v-else-if="!result.jobs.length" class="text-sm text-[var(--c-text-muted)]">{{ t('noMigrations') }}</p>
    <div v-else class="card overflow-x-auto" role="region" tabindex="0" :aria-label="t('adminMigrations')">
      <table class="w-full text-sm">
        <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
          <tr>
            <th class="p-3 font-medium" scope="col">{{ t('name') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('status') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('migrationSource') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('updatedColumn') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in result.jobs" :key="job.id" class="border-b border-[var(--c-border)] align-top last:border-0">
            <td class="min-w-32 break-words p-3"><button class="quiet-link text-left font-medium" type="button" @click="openId = job.id">{{ job.name }}</button></td>
            <td class="min-w-32 p-3">{{ migrationStateLabel(job) }}</td>
            <td class="min-w-32 p-3 text-[var(--c-text-muted)]">{{ migrationSourceLabel(job.adapter) }}</td>
            <td class="whitespace-nowrap p-3 text-[var(--c-text-muted)]">{{ formatDateTime(job.updatedAt) }}</td>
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
