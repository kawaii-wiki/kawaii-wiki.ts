<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { SPACE_ROLES, type SpaceRole } from '@kawaii-wiki/core'
import { Api, type SpaceMemberView, type SpaceSubject, type SpaceSubjectView, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { spaceRoleLabel } from '@/lib/labels'
import { useAuth } from '@/stores/auth'
import { useDialogs } from '@/composables/useDialogs'
import FormField from '@/components/FormField.vue'
import Skeleton from '@/components/Skeleton.vue'

const props = defineProps<{ space: SpaceView }>()
/** The reader's own access may be different now. */
const emit = defineEmits<{ changed: [] }>()

const auth = useAuth()
const dialogs = useDialogs()
const { t } = useI18n()
const members = ref<SpaceMemberView[]>([])
const candidates = ref<SpaceSubjectView[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const added = ref('')
const addedRole = ref<SpaceRole>('viewer')

const EVERYONE = 'everyone:'
const keyOf = ({ subjectType, subjectId }: SpaceSubject): string => `${subjectType}:${subjectId ?? ''}`
const subjectOf = (key: string): SpaceSubject => {
  const [type = '', ...id] = key.split(':')
  return { subjectType: type as SpaceSubject['subjectType'], subjectId: id.join(':') || null }
}
const nameOf = (member: SpaceMemberView): string => member.subjectType === 'everyone' ? t('spaceEveryone') : member.name ?? t('unknown')
const kindOf = ({ subjectType, active }: SpaceMemberView): string =>
  subjectType === 'everyone' ? t('spaceEveryoneHint')
    : subjectType === 'group' ? t('group')
      : active ? t('person') : t('personDeactivated')
/** Everyone can edit at most. Otherwise anybody could manage the space. */
const rolesFor = (subjectType: SpaceSubject['subjectType']): readonly SpaceRole[] =>
  subjectType === 'everyone' ? SPACE_ROLES.filter((role) => role !== 'full') : SPACE_ROLES

const hasEveryone = computed(() => members.value.some(({ subjectType }) => subjectType === 'everyone'))
const groupChoices = computed(() => candidates.value.filter(({ subjectType }) => subjectType === 'group'))
const peopleChoices = computed(() => candidates.value.filter(({ subjectType }) => subjectType === 'user'))
const addableRoles = computed(() => rolesFor(subjectOf(added.value).subjectType))

watch(addableRoles, (roles) => {
  if (!roles.includes(addedRole.value)) addedRole.value = 'viewer'
})

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    [members.value, candidates.value] = await Promise.all([Api.spaceMembers(props.space.key), Api.spaceCandidates(props.space.key)])
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
}

async function run(change: () => Promise<unknown>): Promise<void> {
  busy.value = true
  let failure: string | null = null
  try {
    await change()
    emit('changed')
  } catch (e) {
    failure = friendlyError(e)
  }
  // After a refusal the list shows again what is true.
  await load()
  error.value = failure ?? error.value
  busy.value = false
}

const setRole = (member: SpaceMemberView, role: string): Promise<void> =>
  run(() => Api.setSpaceMember(props.space.key, { subjectType: member.subjectType, subjectId: member.subjectId }, role as SpaceRole))

async function add(): Promise<void> {
  if (!added.value) return
  await run(() => Api.setSpaceMember(props.space.key, subjectOf(added.value), addedRole.value))
  if (!error.value) added.value = ''
}

async function remove(member: SpaceMemberView): Promise<void> {
  const isSelf = member.subjectType === 'user' && member.subjectId === auth.user?.id
  if (!await dialogs.confirm({
    title: t('removeMember'),
    message: t(isSelf ? 'removeYourselfConfirm' : 'removeMemberConfirm', { name: nameOf(member), space: props.space.name }),
    danger: true,
    confirmLabel: t('removeMember'),
  })) return
  await run(() => Api.removeSpaceMember(props.space.key, member))
}

watch(() => props.space.key, load, { immediate: true })
</script>

<template>
  <section class="grid gap-4">
    <div>
      <h2 class="text-lg font-semibold">{{ t('members') }}</h2>
      <p class="mt-1 max-w-3xl text-sm text-[var(--c-text-muted)]">
        {{ t(space.access === 'members' ? 'spaceMembersClosedHint' : 'spaceMembersOpenHint') }}
      </p>
    </div>
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <Skeleton v-if="loading && !members.length" :label="t('loading')" :lines="3" />
    <ul v-else-if="members.length" class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
      <li v-for="member in members" :key="keyOf(member)" class="grid items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:gap-3">
        <div class="min-w-0">
          <p class="break-words font-medium">{{ nameOf(member) }}</p>
          <p class="text-sm text-[var(--c-text-muted)]">{{ kindOf(member) }}</p>
        </div>
        <select
          class="input text-sm"
          :value="member.role"
          :disabled="busy"
          :aria-label="t('roleOf', { name: nameOf(member) })"
          @change="setRole(member, ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="role in rolesFor(member.subjectType)" :key="role" :value="role">{{ spaceRoleLabel(role) }}</option>
        </select>
        <button class="btn-danger justify-self-start" type="button" :disabled="busy" :aria-label="t('removeNamedMember', { name: nameOf(member) })" @click="remove(member)">
          {{ t('remove') }}
        </button>
      </li>
    </ul>
    <p v-else-if="!error" class="text-sm text-[var(--c-text-muted)]">{{ t('noSpaceMembers') }}</p>

    <form class="card grid items-end gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_10rem_auto]" @submit.prevent="add">
      <FormField :label="t('personOrGroup')" for-id="space-new-member">
        <select id="space-new-member" v-model="added" class="input" required>
          <option value="" disabled>{{ t('choosePersonOrGroup') }}</option>
          <option v-if="!hasEveryone" :value="EVERYONE">{{ t('spaceEveryone') }}</option>
          <optgroup v-if="groupChoices.length" :label="t('adminGroups')">
            <option v-for="choice in groupChoices" :key="keyOf(choice)" :value="keyOf(choice)">{{ choice.name }}</option>
          </optgroup>
          <optgroup v-if="peopleChoices.length" :label="t('people')">
            <option v-for="choice in peopleChoices" :key="keyOf(choice)" :value="keyOf(choice)">{{ choice.name }}</option>
          </optgroup>
        </select>
      </FormField>
      <FormField :label="t('role')" for-id="space-new-role">
        <select id="space-new-role" v-model="addedRole" class="input">
          <option v-for="role in addableRoles" :key="role" :value="role">{{ spaceRoleLabel(role) }}</option>
        </select>
      </FormField>
      <button class="btn-primary justify-self-start" type="submit" :disabled="busy || !added">{{ t('addMember') }}</button>
    </form>

    <table class="w-full text-left text-sm">
      <caption class="mb-2 text-left font-semibold">{{ t('spaceRolesMean') }}</caption>
      <tbody>
        <tr v-for="role in SPACE_ROLES" :key="role" class="border-t border-[var(--c-border)] align-top">
          <th class="whitespace-nowrap py-2 pr-4 font-medium" scope="row">{{ spaceRoleLabel(role) }}</th>
          <td class="py-2 text-[var(--c-text-muted)]">
            {{ t(role === 'viewer' ? 'spaceRoleViewerHint' : role === 'editor' ? 'spaceRoleEditorHint' : 'spaceRoleFullHint') }}
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
