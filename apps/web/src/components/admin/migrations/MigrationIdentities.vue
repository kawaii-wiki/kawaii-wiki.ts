<script setup lang="ts">
/**
 * The people that imports have brought the names of. An account is connected to
 * one of them only here, by somebody who knows that they are the same person,
 * and only when they say so: keys that move through a list choose as well.
 */
import { nextTick, onActivated, ref } from 'vue'
import { Api, type AdminUserView, type MigrationIdentityList } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAsyncData } from '@/composables/useAsyncData'
import AdminAsyncState from '../AdminAsyncState.vue'

type Identity = MigrationIdentityList['identities'][number]

/** Somebody has been connected, or not any more: who reads what an import brings changes with it. */
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const LIMIT = 50

const offset = ref(0)
const users = ref<AdminUserView[]>([])
/** What is chosen and not connected yet. */
const choices = ref<Record<string, string>>({})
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
const choiceOf = (identity: Identity): string => choices.value[identity.id] ?? identity.userId ?? ''
const isChanged = (identity: Identity): boolean => choiceOf(identity) !== (identity.userId ?? '')

const choose = (identity: Identity, choice: string): void => {
  choices.value = { ...choices.value, [identity.id]: choice }
}

async function connect(identity: Identity, form: HTMLFormElement): Promise<void> {
  if (!isChanged(identity)) return
  saving.value = identity.id
  failure.value = null
  try {
    await Api.adminMapMigrationIdentity(identity.id, choiceOf(identity) || null)
    emit('changed')
    await reload()
    const { [identity.id]: _done, ...others } = choices.value
    choices.value = others
  } catch (e) {
    failure.value = friendlyError(e)
  } finally {
    saving.value = null
    // The button is disabled while saving, which drops the focus of somebody who uses the keyboard.
    await nextTick()
    if (document.activeElement === document.body) form.querySelector('select')?.focus()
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
          <p class="text-[var(--c-text-muted)]">
            {{ identity.userId ? t('migrationGroupConnected', { name: identity.userName ?? identity.userId }) : t('migrationPersonNoAccount') }}
          </p>
        </div>
        <form class="flex min-w-0 flex-[1_1_16rem] flex-wrap items-end gap-2" @submit.prevent="connect(identity, $event.target as HTMLFormElement)">
          <label class="grid min-w-0 flex-[1_1_12rem] gap-1.5">
            <span class="font-medium">{{ t('migrationPersonAccount') }}</span>
            <select
              class="input"
              :value="choiceOf(identity)"
              :disabled="saving !== null"
              :aria-label="t('migrationPersonAccountFor', { name: nameOf(identity) })"
              @change="choose(identity, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ t('migrationPersonNoAccount') }}</option>
              <option v-for="user in users" :key="user.id" :value="user.id">{{ user.name }} ({{ user.email }})</option>
            </select>
          </label>
          <button
            class="btn-ghost"
            type="submit"
            :disabled="saving !== null || !isChanged(identity)"
            :aria-label="t(identity.userId && !choiceOf(identity) ? 'migrationGroupDisconnectFor' : 'migrationGroupConnectFor', { name: nameOf(identity) })"
          >
            {{ t(identity.userId && !choiceOf(identity) ? 'migrationGroupDisconnect' : 'migrationGroupConnect') }}
          </button>
        </form>
      </li>
    </ul>
    <div v-if="result.total > LIMIT" class="flex flex-wrap justify-end gap-2">
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || offset + result.identities.length >= result.total" @click="show(offset + LIMIT)">{{ t('next') }}</button>
    </div>
  </section>
</template>
