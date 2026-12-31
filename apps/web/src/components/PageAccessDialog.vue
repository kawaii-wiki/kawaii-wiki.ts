<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { SPACE_ROLES, type SpaceRole, type SpaceSubjectType } from '@kawaii-wiki/core'
import { Api, type RestrictionImpact, type RestrictionInput, type RestrictionSubjectView, type RestrictionView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { spaceRoleLabel } from '@/lib/labels'
import { syncedImpactLine } from '@/lib/syncedImpact'
import { useAuth } from '@/stores/auth'
import { useSpaces } from '@/stores/spaces'
import { useToast } from '@/composables/useToast'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import PageAccessCheck from '@/components/PageAccessCheck.vue'
import Skeleton from '@/components/Skeleton.vue'

const props = defineProps<{ open: boolean; path: string }>()
const emit = defineEmits<{ close: []; changed: [] }>()

const PREVIEW_DELAY_MS = 250

const { t } = useI18n()
const auth = useAuth()
const spaces = useSpaces()
const toast = useToast()

type Member = RestrictionInput['members'][number] & { name: string }

const access = ref<RestrictionView | null>(null)
const candidates = ref<RestrictionSubjectView[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)
const editing = ref(false)
const removing = ref(false)
const scope = ref<RestrictionInput['scope']>('page')
const members = ref<Member[]>([])
const added = ref('')
const addedRole = ref<SpaceRole>('viewer')
const impact = ref<RestrictionImpact | null>(null)
/** What the change does to the pages that show blocks of this one. */
const elsewhere = ref<string[]>([])
const checking = ref(false)
const lockoutAccepted = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
const body = ref<HTMLElement | null>(null)

/** A control that goes away or is disabled would drop the focus out of the dialog, so it moves on. */
async function focus(name: string): Promise<void> {
  await nextTick()
  body.value?.querySelector<HTMLElement>(`[data-focus="${name}"]`)?.focus()
}

const EVERYONE = 'everyone:'
const keyOf = ({ subjectType, subjectId }: { subjectType: SpaceSubjectType; subjectId: string | null }): string =>
  `${subjectType}:${subjectId ?? ''}`
const memberName = (member: { subjectType: SpaceSubjectType; name: string | null }): string =>
  member.subjectType === 'everyone' ? t('spaceEveryone') : member.name ?? t('unknown')
const kindOf = ({ subjectType }: { subjectType: SpaceSubjectType }): string =>
  t(subjectType === 'everyone' ? 'spaceEveryoneHint' : subjectType === 'group' ? 'group' : 'person')
/** Everyone can edit at most. */
const rolesFor = (subjectType: SpaceSubjectType): readonly SpaceRole[] =>
  subjectType === 'everyone' ? SPACE_ROLES.filter((role) => role !== 'full') : SPACE_ROLES

const unlisted = computed(() => {
  const listed = new Set(members.value.map(keyOf))
  return candidates.value.filter((candidate) => !listed.has(keyOf(candidate)))
})
const groupChoices = computed(() => unlisted.value.filter(({ subjectType }) => subjectType === 'group'))
const peopleChoices = computed(() => unlisted.value.filter(({ subjectType }) => subjectType === 'user'))
const hasEveryone = computed(() => members.value.some(({ subjectType }) => subjectType === 'everyone'))
const addableRoles = computed(() => rolesFor(added.value.startsWith('everyone:') ? 'everyone' : 'user'))
watch(addableRoles, (roles) => {
  if (!roles.includes(addedRole.value)) addedRole.value = 'viewer'
})

const inputOf = (): RestrictionInput => ({
  scope: scope.value,
  members: members.value.map(({ subjectType, subjectId, role }) => ({ subjectType, subjectId, role })),
})
const fingerprint = (input: { scope: string; members: ReadonlyArray<{ subjectType: SpaceSubjectType; subjectId: string | null; role: string }> }): string =>
  JSON.stringify([input.scope, input.members.map((member) => `${keyOf(member)}:${member.role}`).sort()])
const isUnchanged = computed(() => {
  const own = access.value?.restriction
  return Boolean(own?.members) && fingerprint({ scope: own!.scope, members: own!.members! }) === fingerprint(inputOf())
})
const showsForm = computed(() => Boolean(access.value?.canManage && (editing.value || access.value.restriction)))
const hasLockout = computed(() => Boolean(impact.value && Object.values(impact.value.lockout).some(Boolean)))
const impactLines = computed(() => {
  const found = impact.value
  if (!found) return []
  return [
    ...(found.lockout.read ? [t('accessLockoutRead')] : []),
    ...(found.lockout.edit && !found.lockout.read ? [t('accessLockoutEdit')] : []),
    ...(found.lockout.manage ? [t('accessLockoutManage')] : []),
    ...(found.loseReading ? [t('moveLosesReading', { count: found.loseReading })] : []),
    ...(found.gainReading ? [t('moveGainsReading', { count: found.gainReading })] : []),
    ...(found.loseEditing ? [t('moveLosesEditing', { count: found.loseEditing })] : []),
    ...(found.gainEditing ? [t('moveGainsEditing', { count: found.gainEditing })] : []),
    ...(found.publicBefore && !found.publicAfter ? [t('moveLosesPublic')] : []),
    ...(!found.publicBefore && found.publicAfter ? [t('moveGainsPublic')] : []),
    ...(found.endsLinks ? [t('accessEndsLinks', { count: found.endsLinks })] : []),
    ...elsewhere.value,
  ]
})
/** Whether there is a change to say something about. */
const hasPending = computed(() => removing.value || (showsForm.value && members.value.length > 0 && !isUnchanged.value))
const canSave = computed(() => !busy.value && hasPending.value && impact.value !== null && (!hasLockout.value || lockoutAccepted.value))
const canCheck = computed(() => Boolean(access.value?.canManage) && (auth.isAdmin || spaces.at(props.path)?.role === 'full'))

const clearTimer = (): void => {
  if (timer) clearTimeout(timer)
  timer = null
}
onBeforeUnmount(clearTimer)

const pending = computed(() => !hasPending.value ? '' : removing.value ? 'remove' : fingerprint(inputOf()))
watch(pending, (wanted) => {
  clearTimer()
  impact.value = null
  elsewhere.value = []
  lockoutAccepted.value = false
  checking.value = Boolean(wanted)
  if (!wanted) return
  timer = setTimeout(() => void loadImpact(wanted), removing.value ? 0 : PREVIEW_DELAY_MS)
})

/** Blocks of this page are shown elsewhere to whoever can open this one, so they follow who can. */
async function shownElsewhere(found: RestrictionImpact): Promise<string[]> {
  const subtree = scope.value === 'subtree'
  const loses = found.loseReading > 0 || (found.publicBefore && !found.publicAfter)
  const gains = found.gainReading > 0 || (!found.publicBefore && found.publicAfter)
  const lines = await Promise.all([
    loses ? syncedImpactLine([props.path], 'syncedImpactRestrict', { subtree }) : '',
    gains ? syncedImpactLine([props.path], 'syncedImpactOpen', { subtree }) : '',
  ])
  return lines.filter(Boolean)
}

async function loadImpact(wanted: string): Promise<void> {
  try {
    const found = await Api.previewPageAccess(props.path, removing.value ? null : inputOf())
    const lines = await shownElsewhere(found)
    if (pending.value !== wanted) return
    impact.value = found
    elsewhere.value = lines
    error.value = null
  } catch (e) {
    if (pending.value === wanted) error.value = friendlyError(e)
  } finally {
    if (pending.value === wanted) checking.value = false
  }
}

/** The form shows what is saved. */
function reset(view: RestrictionView): void {
  access.value = view
  editing.value = false
  removing.value = false
  added.value = ''
  scope.value = view.restriction?.scope ?? 'page'
  members.value = (view.restriction?.members ?? []).map((member) => ({
    subjectType: member.subjectType,
    subjectId: member.subjectId,
    role: member.role,
    name: memberName(member),
  }))
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  access.value = null
  candidates.value = []
  const path = props.path
  try {
    const view = await Api.pageAccess(path)
    const subjects = view.canManage ? await Api.pageAccessCandidates(path) : []
    if (path !== props.path) return
    candidates.value = subjects
    reset(view)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    loading.value = false
  }
}

function start(): void {
  editing.value = true
  scope.value = 'page'
  // Without the person who makes it, the first save would lock them out.
  members.value = auth.user ? [{ subjectType: 'user', subjectId: auth.user.id, role: 'full', name: auth.user.name }] : []
  void focus('scope')
}

function add(): void {
  if (!added.value) return
  const [type = '', ...id] = added.value.split(':')
  const subjectType = type as SpaceSubjectType
  const subjectId = id.join(':') || null
  const choice = candidates.value.find((candidate) => keyOf(candidate) === added.value)
  members.value = [...members.value, { subjectType, subjectId, role: addedRole.value, name: memberName({ subjectType, name: choice?.name ?? null }) }]
  added.value = ''
  void focus('member')
}

const drop = (member: Member): void => {
  members.value = members.value.filter((other) => other !== member)
  void focus('member')
}

const setRemoving = (next: boolean): void => {
  removing.value = next
  void focus(next ? 'keep' : 'remove')
}

async function save(): Promise<void> {
  if (!canSave.value) return
  const isRemoval = removing.value
  busy.value = true
  error.value = null
  try {
    const view = isRemoval
      ? await Api.unrestrictPage(props.path, lockoutAccepted.value)
      : await Api.restrictPage(props.path, inputOf(), lockoutAccepted.value)
    toast.success(t(isRemoval ? 'accessRemoved' : 'accessSaved'))
    emit('changed')
    // Somebody who locked themselves out may not see the page any more.
    if (hasLockout.value) emit('close')
    else reset(view)
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    busy.value = false
    void focus('close')
  }
}

const close = (): void => {
  if (!busy.value) emit('close')
}

watch(() => [props.open, props.path] as const, ([open]) => {
  if (open) void load()
  else clearTimer()
}, { immediate: true })
</script>

<template>
  <ModalDialog
    :open="open"
    :title="t('pageAccess')"
    panel-class="card max-h-full w-full max-w-xl overflow-y-auto p-4"
    @close="close"
  >
    <div ref="body" class="grid gap-4">
      <div>
        <h2 class="text-lg font-semibold">{{ t('pageAccess') }}</h2>
        <p class="mt-1 break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ path }}</p>
      </div>
      <Skeleton v-if="loading" :label="t('loading')" :lines="3" />

      <template v-if="access">
        <section v-if="access.inherited.length" class="grid gap-2 text-sm">
          <h3 class="font-semibold">{{ t('accessFromAbove') }}</h3>
          <ul class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
            <li v-for="above in access.inherited" :key="above.path" class="py-2">
              <RouterLink class="quiet-link break-all font-medium" :to="'/' + above.path" @click="close">{{ above.title ?? '/' + above.path }}</RouterLink>
              <ul v-if="above.members" class="mt-1 grid gap-0.5 text-[var(--c-text-muted)]">
                <li v-for="member in above.members" :key="keyOf(member) + member.role" class="break-words">
                  {{ memberName(member) }}: {{ spaceRoleLabel(member.role) }}
                </li>
              </ul>
              <p v-else class="text-[var(--c-text-muted)]">{{ t('accessHiddenMembers') }}</p>
            </li>
          </ul>
        </section>

        <form class="grid gap-3" @submit.prevent="save">
          <h3 class="text-sm font-semibold">{{ t('accessOwn') }}</h3>

          <template v-if="!showsForm">
            <template v-if="access.restriction">
              <p class="text-sm">{{ t('restricted') }}: {{ t(access.restriction.scope === 'subtree' ? 'accessScopeSubtree' : 'accessScopePage') }}</p>
              <p class="text-sm text-[var(--c-text-muted)]">{{ t('accessHiddenMembers') }}</p>
            </template>
            <template v-else>
              <p class="text-sm text-[var(--c-text-muted)]">{{ t('accessNotRestricted') }}</p>
              <button v-if="access.canManage" class="btn-ghost justify-self-start" type="button" @click="start">{{ t('restrictThisPage') }}</button>
            </template>
          </template>

          <template v-else-if="!removing">
            <p class="text-sm text-[var(--c-text-muted)]">{{ t('accessOnlyListed') }}</p>
            <fieldset class="grid gap-1 text-sm">
              <legend class="mb-1 font-medium">{{ t('accessScope') }}</legend>
              <label class="flex items-center gap-2"><input v-model="scope" type="radio" value="page" data-focus="scope" />{{ t('accessScopePage') }}</label>
              <label class="flex items-center gap-2"><input v-model="scope" type="radio" value="subtree" />{{ t('accessScopeSubtree') }}</label>
            </fieldset>

            <ul v-if="members.length" class="divide-y divide-[var(--c-border)] border-y border-[var(--c-border)]">
              <li v-for="member in members" :key="keyOf(member)" class="flex flex-wrap items-center gap-2 py-2">
                <div class="min-w-0 flex-[1_1_10rem]">
                  <p class="break-words text-sm font-medium">{{ member.name }}</p>
                  <p class="text-sm text-[var(--c-text-muted)]">{{ kindOf(member) }}</p>
                </div>
                <select v-model="member.role" class="input w-36 max-w-full text-sm" :disabled="busy" :aria-label="t('roleOf', { name: member.name })">
                  <option v-for="role in rolesFor(member.subjectType)" :key="role" :value="role">{{ spaceRoleLabel(role) }}</option>
                </select>
                <button class="btn-ghost" type="button" :disabled="busy" :aria-label="t('accessRemoveNamed', { name: member.name })" @click="drop(member)">
                  {{ t('remove') }}
                </button>
              </li>
            </ul>
            <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('accessNeedsMember') }}</p>

            <div class="flex flex-wrap items-end gap-2">
              <FormField class="min-w-0 flex-[1_1_12rem]" :label="t('personOrGroup')" for-id="page-access-member">
                <select id="page-access-member" v-model="added" class="input" data-focus="member">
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
              <FormField class="w-36 max-w-full" :label="t('role')" for-id="page-access-role">
                <select id="page-access-role" v-model="addedRole" class="input">
                  <option v-for="role in addableRoles" :key="role" :value="role">{{ spaceRoleLabel(role) }}</option>
                </select>
              </FormField>
              <button class="btn-ghost min-h-10" type="button" :disabled="busy || !added" @click="add">{{ t('accessAdd') }}</button>
            </div>
          </template>
          <p v-else class="text-sm">{{ t('accessRemoveConfirm') }}</p>

          <section v-if="hasPending" class="grid gap-2 border-t border-[var(--c-border)] pt-3 text-sm" aria-live="polite">
            <h4 class="font-semibold">{{ t('accessImpact') }}</h4>
            <p v-if="checking" class="text-[var(--c-text-muted)]">{{ t('accessChecking') }}</p>
            <template v-else-if="impact">
              <ul v-if="impactLines.length" class="grid list-disc gap-1 pl-5">
                <li v-for="line in impactLines" :key="line" class="break-words">{{ line }}</li>
              </ul>
              <p v-else class="text-[var(--c-text-muted)]">{{ t('accessNoChange') }}</p>
              <label v-if="hasLockout" class="flex items-start gap-2 font-medium">
                <input v-model="lockoutAccepted" class="mt-1 shrink-0" type="checkbox" />
                <span>{{ t('accessLockoutAccept') }}</span>
              </label>
            </template>
          </section>
          <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

          <div class="flex flex-wrap items-center justify-end gap-2">
            <template v-if="removing">
              <button class="btn-ghost" type="button" data-focus="keep" :disabled="busy" @click="setRemoving(false)">{{ t('cancel') }}</button>
              <button class="btn-danger-solid" type="submit" :disabled="!canSave">{{ t('accessRemove') }}</button>
            </template>
            <template v-else>
              <button v-if="showsForm && access.restriction" class="btn-danger mr-auto" type="button" data-focus="remove" :disabled="busy" @click="setRemoving(true)">
                {{ t('accessRemove') }}
              </button>
              <button class="btn-ghost" type="button" data-focus="close" :disabled="busy" @click="close">{{ t('close') }}</button>
              <button v-if="showsForm" class="btn-primary" type="submit" :disabled="!canSave">{{ t('accessSave') }}</button>
            </template>
          </div>
        </form>

        <PageAccessCheck v-if="canCheck" :path="path" :people="candidates.filter(({ subjectType }) => subjectType === 'user')" />
      </template>

      <template v-else-if="!loading">
        <p class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
        <button class="btn-ghost justify-self-end" type="button" @click="close">{{ t('close') }}</button>
      </template>
    </div>
  </ModalDialog>
</template>
