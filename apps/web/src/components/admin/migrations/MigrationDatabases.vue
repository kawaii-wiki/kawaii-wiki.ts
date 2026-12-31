<script setup lang="ts">
import { ref, watch } from 'vue'
import { Api, type MigrationItemView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { migrationRemark, migrationResultLabel } from '@/lib/migrations'
import AdminAsyncState from '../AdminAsyncState.vue'

const props = defineProps<{
  jobId: string
  /** Changes whenever the items may have changed. */
  version: string
}>()
const { t } = useI18n()

const LIMIT = 20

const databases = ref<MigrationItemView[]>([])
const hasMore = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
let generation = 0

async function load(): Promise<void> {
  const current = ++generation
  loading.value = true
  error.value = null
  try {
    const found = await Api.adminMigrationItems(props.jobId, { kind: 'base', limit: LIMIT + 1, offset: 0 })
    if (current !== generation) return
    databases.value = found.slice(0, LIMIT)
    hasMore.value = found.length > LIMIT
  } catch (e) {
    if (current === generation) error.value = friendlyError(e)
  } finally {
    if (current === generation) loading.value = false
  }
}

watch(() => props.version, () => void load(), { immediate: true })

const isInWiki = ({ state }: MigrationItemView): boolean => state === 'applied' || state === 'kept'
// How many rows arrived is read first, then what the database holds.
const rank = ({ code }: { code: string }): number => (code === 'base-rows-held' ? 0 : code === 'base-columns' ? 1 : 2)
const remarksOf = ({ reason, message, issues }: MigrationItemView): string[] => [
  ...(reason || message ? [migrationRemark({ code: reason, message })] : []),
  ...[...issues].sort((left, right) => rank(left) - rank(right)).map(migrationRemark),
]
</script>

<template>
  <div v-if="databases.length || error" class="grid grid-cols-1 gap-2">
    <h4 class="text-sm font-medium">{{ t('migrationDatabases') }}</h4>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <ul class="grid max-w-3xl gap-2 text-sm" :aria-label="t('migrationDatabases')">
      <li v-for="item in databases" :key="item.id">
        <p class="break-words">
          <RouterLink v-if="isInWiki(item)" class="quiet-link font-semibold" :to="`/${item.path}`">{{ item.title }}</RouterLink>
          <strong v-else class="font-semibold">{{ item.title }}</strong>{{ t('labelSeparator') }}{{ migrationResultLabel(item.result) }}
        </p>
        <details v-if="remarksOf(item).length" class="text-[var(--c-text-muted)]">
          <summary class="cursor-pointer break-words">{{ remarksOf(item)[0] }}</summary>
          <p v-for="(remark, index) in remarksOf(item).slice(1)" :key="index" class="break-words">{{ remark }}</p>
        </details>
      </li>
    </ul>
    <p v-if="hasMore" class="text-sm text-[var(--c-text-muted)]">{{ t('migrationMoreDatabases') }}</p>
  </div>
</template>
