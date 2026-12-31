<script setup lang="ts">
/**
 * The groups that the permissions of imports name. A group of this wiki is
 * connected to one of them only here, and only when somebody says so: what a
 * restriction gave the group of the source, this group then gets.
 */
import { onActivated, ref } from 'vue'
import { Api, type AuthzGroupView, type MigrationGroupList } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from '../AdminAsyncState.vue'

type Group = MigrationGroupList['groups'][number]

/** Somebody has been connected, or not any more: who reads what an import brings changes with it. */
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const LIMIT = 50

const offset = ref(0)
const wikiGroups = ref<AuthzGroupView[]>([])
/** What is chosen and not connected yet. */
const choices = ref<Record<string, string>>({})
const saving = ref<string | null>(null)
const failure = ref<string | null>(null)

const { data: result, loading, error, reload } = useAsyncData<MigrationGroupList>(async () => {
  const found = await Api.adminMigrationGroups({ limit: LIMIT, offset: offset.value })
  // Anonymous readers get into no restriction.
  if (found.total) wikiGroups.value = (await Api.adminGroups()).filter(({ key }) => key !== 'guests')
  return found
}, { initial: { total: 0, groups: [] }, toastErrors: false })

function show(next: number): void {
  offset.value = Math.max(0, next)
  void reload()
}

const nameOf = ({ name, externalId }: Group): string => name || externalId
/** Tells apart groups of one name: the address of their site, or else their id there. */
const whereFrom = ({ site, externalId }: Group): string => (/^https?:\/\//i.test(site) ? site : externalId)
const choiceOf = (group: Group): string => choices.value[group.id] ?? group.groupKey ?? ''
const isChanged = (group: Group): boolean => choiceOf(group) !== (group.groupKey ?? '')

const choose = (group: Group, choice: string): void => {
  choices.value = { ...choices.value, [group.id]: choice }
}

async function connect(group: Group): Promise<void> {
  if (!isChanged(group)) return
  saving.value = group.id
  failure.value = null
  try {
    await Api.adminMapMigrationGroup(group.id, choiceOf(group) || null)
    emit('changed')
    await reload()
    const { [group.id]: _done, ...others } = choices.value
    choices.value = others
  } catch (e) {
    failure.value = friendlyError(e)
  } finally {
    saving.value = null
  }
}

let isFirst = true
onActivated(() => {
  if (!isFirst) void reload()
  isFirst = false
})
</script>

<template>
  <section v-if="result.total || error" class="mt-8 grid grid-cols-1 gap-3">
    <div>
      <h3 class="font-semibold">{{ t('migrationGroups') }}</h3>
      <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationGroupsHint') }}</p>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <p v-if="failure" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ failure }}</p>
    <ul v-if="result.groups.length" class="card text-sm" :aria-busy="loading">
      <li v-for="group in result.groups" :key="group.id" class="flex flex-wrap items-start gap-x-6 gap-y-2 border-b border-[var(--c-border)] p-3 last:border-0">
        <div class="min-w-0 flex-[1_1_16rem] break-words">
          <p class="font-medium">{{ nameOf(group) }}</p>
          <p v-if="whereFrom(group) !== nameOf(group)" class="break-all text-[var(--c-text-muted)]">{{ whereFrom(group) }}</p>
          <p class="text-[var(--c-text-muted)]">
            {{ group.groupKey ? t('migrationGroupConnected', { name: group.groupName ?? group.groupKey }) : t('migrationGroupNotConnected') }}
          </p>
        </div>
        <form class="flex min-w-0 flex-[1_1_16rem] flex-wrap items-end gap-2" @submit.prevent="connect(group)">
          <label class="grid min-w-0 flex-[1_1_12rem] gap-1.5">
            <span class="font-medium">{{ t('migrationGroupHere') }}</span>
            <select
              class="input"
              :value="choiceOf(group)"
              :disabled="saving !== null"
              :aria-label="t('migrationGroupHereFor', { name: nameOf(group) })"
              @change="choose(group, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ t('migrationGroupNotConnected') }}</option>
              <option v-for="item in wikiGroups" :key="item.key" :value="item.key">{{ item.name }} ({{ item.key }})</option>
            </select>
          </label>
          <button
            class="btn-ghost"
            type="submit"
            :disabled="saving !== null || !isChanged(group)"
            :aria-label="t(group.groupKey && !choiceOf(group) ? 'migrationGroupDisconnectFor' : 'migrationGroupConnectFor', { name: nameOf(group) })"
          >
            {{ t(group.groupKey && !choiceOf(group) ? 'migrationGroupDisconnect' : 'migrationGroupConnect') }}
          </button>
        </form>
      </li>
    </ul>
    <div v-if="result.total > LIMIT" class="flex flex-wrap justify-end gap-2">
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || offset + result.groups.length >= result.total" @click="show(offset + LIMIT)">{{ t('next') }}</button>
    </div>
  </section>
</template>
