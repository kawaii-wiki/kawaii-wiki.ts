<script setup lang="ts">
import { friendlyError } from '@/lib/friendlyErrors'
import { computed, ref, watch } from 'vue'
import { Api, type AdminUserView, type AuthzGroupView } from '@/lib/api'
import Skeleton from '@/components/Skeleton.vue'
import { useCrudResource } from '@/composables/useCrudResource'
import { useI18n } from '@/lib/i18n'

const { t } = useI18n()
const groupResource = useCrudResource<AuthzGroupView>(Api.adminGroups)
const userResource = useCrudResource<AdminUserView>(Api.adminUsers)
const groups = groupResource.items
const users = userResource.items
const loading = computed(() => groupResource.loading.value || userResource.loading.value)
const error = computed({
  get: () => groupResource.error.value ?? userResource.error.value,
  set: (value: string | null) => { groupResource.error.value = value },
})
const groupKey = ref('')
const groupName = ref('')
const groupDescription = ref('')
const membershipGroup = ref('viewers')

const load = async (): Promise<void> => {
  await Promise.all([groupResource.reload(), userResource.reload()])
}

watch(groups, (nextGroups) => {
  if (!nextGroups.some((group) => group.key === membershipGroup.value)) {
    membershipGroup.value = nextGroups[0]?.key ?? 'viewers'
  }
}, { immediate: true })

async function createGroup(): Promise<void> {
  error.value = null
  try {
    await Api.adminCreateGroup({ key: groupKey.value, name: groupName.value, description: groupDescription.value })
    await groupResource.reload()
    groupKey.value = ''
    groupName.value = ''
    groupDescription.value = ''
  } catch (e) {
    error.value = friendlyError(e)
  }
}

async function addUserToGroup(user: AdminUserView): Promise<void> {
  if (!membershipGroup.value) return
  error.value = null
  try {
    await Api.adminAddUserToGroup({ userId: user.id, groupKey: membershipGroup.value })
    await load()
  } catch (e) {
    error.value = friendlyError(e)
  }
}

</script>

<template>
  <section>
    <h2 class="text-lg font-semibold mb-3">{{ t('adminGroups') }}</h2>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ error }}</p>
    <Skeleton v-if="loading" class="mb-3" :label="t('loadingGroups')" :lines="3" />
    <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-4">
      <div class="card overflow-hidden">
        <table class="w-full text-sm">
          <thead class="text-left text-[var(--c-text-muted)] border-b border-gray-200 dark:border-gray-800">
            <tr><th class="p-3 font-medium">{{ t('group') }}</th><th class="p-3 font-medium">{{ t('description') }}</th><th class="p-3 font-medium">{{ t('members') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="group in groups" :key="group.id" class="border-b border-gray-100 dark:border-gray-800/60 last:border-0">
              <td class="p-3"><div class="font-medium">{{ group.name }}</div><div class="text-xs font-mono text-[var(--c-text-muted)]">{{ group.key }}</div></td>
              <td class="p-3 text-[var(--c-text-muted)]">{{ group.description }}</td>
              <td class="p-3 text-[var(--c-text-muted)]">{{ group.members }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="space-y-3">
        <form class="card p-4 space-y-2" @submit.prevent="createGroup">
          <input v-model="groupKey" class="input" placeholder="group-key" :aria-label="t('commentGroupKey')" />
          <input v-model="groupName" class="input" :placeholder="t('groupName')" :aria-label="t('groupName')" />
          <input v-model="groupDescription" class="input" :placeholder="t('description')" :aria-label="t('groupDescription')" />
          <button class="btn-primary" type="submit" :disabled="!groupKey || !groupName">{{ t('createGroup') }}</button>
        </form>
        <div class="card p-4 space-y-2">
          <select v-model="membershipGroup" class="input" :aria-label="t('membershipGroup')">
            <option v-for="group in groups" :key="group.key" :value="group.key">{{ group.key }}</option>
          </select>
          <div class="flex flex-wrap gap-2">
            <button v-for="u in users" :key="u.id" class="btn-ghost" type="button" @click="addUserToGroup(u)">{{ t('addNamedUser', { name: u.name }) }}</button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
