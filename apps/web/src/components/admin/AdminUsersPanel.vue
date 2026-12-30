<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { ref } from 'vue'
import { Api, type AdminStats, type AdminUserView } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import Skeleton from '@/components/Skeleton.vue'
import { useDialogs } from '@/composables/useDialogs'
import { useAsyncData } from '@/composables/useAsyncData'
import { useI18n } from '@/lib/i18n'
import { roleLabel } from '@/lib/labels'

const { t } = useI18n()
const auth = useAuth()
const dialogs = useDialogs()
const users = ref<AdminUserView[]>([])
const stats = ref<AdminStats | null>(null)
const ROLES = ['admin', 'editor', 'viewer'] as const
type RoleName = (typeof ROLES)[number]

const { loading, error, reload: load } = useAsyncData(async () => {
  const [nextUsers, nextStats] = await Promise.all([Api.adminUsers(), Api.adminStats()])
  users.value = nextUsers
  stats.value = nextStats
})

async function changeRole(user: AdminUserView, role: RoleName): Promise<void> {
  if (role === user.role) return
  const previous = user.role
  user.role = role
  error.value = null
  try {
    const updated = await Api.adminSetRole(user.id, role)
    user.role = updated.role
    stats.value = await Api.adminStats()
  } catch (e) {
    user.role = previous
    error.value = friendlyError(e)
  }
}

async function removeUserFromGroup(user: AdminUserView, groupKey: string): Promise<void> {
  if (!await dialogs.confirm({
    message: t('removeFromGroupConfirm', { name: user.name, group: groupKey }),
    danger: true,
    confirmLabel: t('removeFromGroup'),
  })) return
  error.value = null
  try {
    await Api.adminRemoveUserFromGroup(user.id, groupKey)
    users.value = await Api.adminUsers()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function resetPassword(user: AdminUserView): Promise<void> {
  const password = await dialogs.prompt({
    title: t('resetPassword'),
    message: t('newPasswordFor', { email: user.email }),
    inputLabel: t('newPassword'),
    required: true,
    confirmLabel: t('resetPassword'),
  })
  if (!password) return
  error.value = null
  try {
    const updated = await Api.adminSetPassword(user.id, password)
    Object.assign(user, updated)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

/** An account that an identity provider switched off can still be kept off, whatever the provider says later. */
const canDeactivate = (user: AdminUserView): boolean =>
  user.id !== auth.user?.id && (!user.disabledAt || Boolean(user.deactivatedBy))

async function deactivateUser(user: AdminUserView): Promise<void> {
  const keep = Boolean(user.deactivatedBy)
  if (!await dialogs.confirm({
    message: t(keep ? 'keepDeactivatedConfirm' : 'deactivateUserConfirm', { email: user.email }),
    danger: true,
    confirmLabel: t(keep ? 'keepDeactivated' : 'deactivate'),
  })) return
  error.value = null
  try {
    const updated = await Api.adminDeactivateUser(user.id)
    Object.assign(user, updated)
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('adminUsers') }}</h2>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400 mb-3">{{ error }}</p>
    <Skeleton v-if="loading" class="mb-3" :label="t('loadingUsers')" :lines="3" />
    <div class="card overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-left text-[var(--c-text-muted)] border-b border-[var(--c-border)]">
          <tr>
            <th class="p-3 font-medium">{{ t('name') }}</th>
            <th class="p-3 font-medium">{{ t('email') }}</th>
            <th class="p-3 font-medium">{{ t('adminGroups') }}</th>
            <th class="p-3 font-medium w-44">{{ t('role') }}</th>
            <th class="p-3 font-medium w-48">{{ t('actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="u in users" :key="u.id" class="border-b border-[var(--c-border)] last:border-0">
            <td class="p-3 font-medium">
              {{ u.name }}
              <span v-if="u.disabledAt" class="ml-2 text-xs text-red-700 dark:text-red-400">{{ t('disabled') }}</span>
            </td>
            <td class="p-3 text-[var(--c-text-muted)]">{{ u.email }}</td>
            <td class="p-3">
              <div class="flex flex-wrap gap-1">
                <span
                  v-for="group in u.groups"
                  :key="group"
                  class="inline-flex items-center rounded border border-[var(--c-border)] pl-2 text-xs text-[var(--c-text-muted)]"
                >
                  {{ group }}
                  <button
                    class="inline-flex h-7 w-7 items-center justify-center rounded text-sm hover:bg-[var(--c-surface-muted)] hover:text-[var(--c-text)]"
                    type="button"
                    :title="t('removeFromGroup')"
                    :aria-label="t('removeNamedFromGroup', { name: u.name, group })"
                    @click="removeUserFromGroup(u, group)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </td>
            <td class="p-3">
              <select class="input py-1" :value="u.role" :aria-label="t('roleForUser', { email: u.email })" @change="changeRole(u, ($event.target as HTMLSelectElement).value as RoleName)">
                <option v-for="r in ROLES" :key="r" :value="r">{{ roleLabel(r) }}</option>
              </select>
              <span v-if="u.id === auth.user?.id" class="text-xs text-[var(--c-text-muted)] ml-2">{{ t('currentUser') }}</span>
            </td>
            <td class="p-3">
              <div class="flex flex-wrap gap-2">
                <button class="btn-ghost py-1 text-xs" type="button" @click="resetPassword(u)">{{ t('resetPassword') }}</button>
                <button
                  class="btn-danger py-1 text-xs"
                  type="button"
                  :disabled="!canDeactivate(u)"
                  @click="deactivateUser(u)"
                >
                  {{ t(u.deactivatedBy ? 'keepDeactivated' : 'deactivate') }}
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
