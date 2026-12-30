<script setup lang="ts">
/**
 * The people that imports have brought the names of. An account is connected to
 * one of them only here, by somebody who knows that they are the same person.
 */
import { onActivated, ref } from 'vue'
import { Api, type AdminUserView, type MigrationIdentityList } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from '../AdminAsyncState.vue'

type Identity = MigrationIdentityList['identities'][number]

const { t } = useI18n()
const LIMIT = 50

const offset = ref(0)
const users = ref<AdminUserView[]>([])
const saving = ref<string | null>(null)
const failure = ref<string | null>(null)

const { data: result, loading, error, reload } = useAsyncData<MigrationIdentityList>(async () => {
  const found = await Api.adminMigrationIdentities({ limit: LIMIT, offset: offset.value })
  if (found.total && !users.value.length) users.value = await Api.adminUsers()
  return found
}, { initial: { total: 0, identities: [] }, toastErrors: false })

function show(next: number): void {
  offset.value = Math.max(0, next)
  void reload()
}

const nameOf = ({ name, externalId }: Identity): string => name || externalId
/** Tells apart people of one name: the address of their site, or else their id there. */
const whereFrom = ({ site, externalId }: Identity): string => (/^https?:\/\//i.test(site) ? site : externalId)

async function connect(identity: Identity, choice: HTMLSelectElement): Promise<void> {
  saving.value = identity.id
  failure.value = null
  try {
    await Api.adminMapMigrationIdentity(identity.id, choice.value || null)
    await reload()
  } catch (e) {
    failure.value = friendlyError(e)
    choice.value = identity.userId ?? ''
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
      <h3 class="font-semibold">{{ t('migrationPeople') }}</h3>
      <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">{{ t('migrationPeopleHint') }}</p>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="reload" />
    <p v-if="failure" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ failure }}</p>
    <ul v-if="result.identities.length" class="card text-sm" :aria-busy="loading">
      <li v-for="identity in result.identities" :key="identity.id" class="flex flex-wrap items-start gap-x-6 gap-y-2 border-b border-[var(--c-border)] p-3 last:border-0">
        <div class="min-w-0 flex-[1_1_16rem] break-words">
          <p class="font-medium">{{ nameOf(identity) }}</p>
          <p class="break-all text-[var(--c-text-muted)]">{{ whereFrom(identity) }}</p>
          <p class="text-[var(--c-text-muted)]">{{ t('migrationPersonContributions') }}{{ t('labelSeparator') }}{{ identity.contributions }}</p>
          <p v-if="identity.deactivated" class="text-[var(--c-text-muted)]">{{ t('migrationPersonDeactivated') }}</p>
        </div>
        <label class="grid min-w-0 flex-[1_1_16rem] gap-1.5">
          <span class="font-medium">{{ t('migrationPersonAccount') }}</span>
          <select
            class="input"
            :value="identity.userId ?? ''"
            :disabled="saving !== null"
            :aria-label="t('migrationPersonAccountFor', { name: nameOf(identity) })"
            @change="connect(identity, $event.target as HTMLSelectElement)"
          >
            <option value="">{{ t('migrationPersonNoAccount') }}</option>
            <option v-for="user in users" :key="user.id" :value="user.id">{{ user.name }} ({{ user.email }})</option>
          </select>
        </label>
      </li>
    </ul>
    <div v-if="result.total > LIMIT" class="flex flex-wrap justify-end gap-2">
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || offset + result.identities.length >= result.total" @click="show(offset + LIMIT)">{{ t('next') }}</button>
    </div>
  </section>
</template>
