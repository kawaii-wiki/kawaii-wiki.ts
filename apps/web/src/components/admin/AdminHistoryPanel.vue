<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type AdminHistoryStats, type PurgeHistoryResult } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from './AdminAsyncState.vue'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const { data: stats, loading, error, reload: load } = useAsyncData<AdminHistoryStats | null>(Api.adminHistoryStats, { initial: null })
const lastPurge = ref<PurgeHistoryResult | null>(null)
const olderThanDays = ref(90)
const keepLatest = ref(5)
const purging = ref(false)
const dialogs = useDialogs()

async function purge(): Promise<void> {
  if (!await dialogs.confirm({ message: t('purgeHistoryConfirm', { days: olderThanDays.value, keep: keepLatest.value }), danger: true, confirmLabel: t('purgeOldHistory') })) return
  purging.value = true
  error.value = null
  try {
    lastPurge.value = await Api.adminPurgeHistory({
      olderThanDays: olderThanDays.value,
      keepLatest: keepLatest.value,
    })
    stats.value = {
      revisions: lastPurge.value.revisions,
      historyBytes: lastPurge.value.historyBytes,
    }
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    purging.value = false
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('historyMaintenance') }}</h2>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <div class="card p-4 max-w-2xl">
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div>
          <div class="text-2xl font-bold">{{ stats?.revisions ?? 0 }}</div>
          <div class="text-sm text-[var(--c-text-muted)]">{{ t('totalRevisions') }}</div>
        </div>
        <div>
          <div class="text-2xl font-bold">{{ formatBytes(stats?.historyBytes ?? 0) }}</div>
          <div class="text-sm text-[var(--c-text-muted)]">{{ t('historyData') }}</div>
        </div>
        <label class="block">
          <span class="text-xs font-medium text-[var(--c-text-muted)]">{{ t('olderThanDays') }}</span>
          <input v-model.number="olderThanDays" class="input mt-1 h-9" type="number" min="1" />
        </label>
        <label class="block">
          <span class="text-xs font-medium text-[var(--c-text-muted)]">{{ t('keepPerPage') }}</span>
          <input v-model.number="keepLatest" class="input mt-1 h-9" type="number" min="0" />
        </label>
      </div>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <button class="btn-danger" type="button" :disabled="purging || loading" @click="purge">
          {{ purging ? t('purging') : t('purgeOldHistory') }}
        </button>
        <button class="btn-ghost" type="button" :disabled="loading" @click="load">
          {{ loading ? t('loading') : t('refresh') }}
        </button>
        <span v-if="lastPurge" class="text-sm text-[var(--c-text-muted)]">
          {{ t('deletedRevisions', { count: lastPurge.deleted }) }}
        </span>
      </div>
    </div>
  </section>
</template>
