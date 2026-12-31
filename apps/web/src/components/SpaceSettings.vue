<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SpaceAccess } from '@kawaii-wiki/core'
import { Api, type SpaceSubjectView, type SpaceView } from '@/lib/api'
import { downloadBlob } from '@/lib/download'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { importSummary } from '@/lib/importResults'
import { useAuth } from '@/stores/auth'
import { usePages } from '@/stores/pages'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import { useAiStatus } from '@/composables/useAiStatus'
import AiProviderNotice from '@/components/ai/AiProviderNotice.vue'
import { destinationOf } from '@/lib/aiSources'
import FileInput from '@/components/FileInput.vue'
import FormField from '@/components/FormField.vue'
import SpaceAccessField from '@/components/SpaceAccessField.vue'

const props = defineProps<{ space: SpaceView }>()
const emit = defineEmits<{ changed: []; removed: [] }>()

const auth = useAuth()
const pagesStore = usePages()
const dialogs = useDialogs()
const toast = useToast()
const { t } = useI18n()
// Says where the text would go, so that the choice below can be made knowing it.
const ai = useAiStatus(() => auth.user?.id)

const name = ref('')
const icon = ref('')
const description = ref('')
const access = ref<SpaceAccess>('site')
const publicSharing = ref(true)
const aiPolicy = ref<SpaceView['aiPolicy']>('off')
const ownerId = ref('')
const people = ref<SpaceSubjectView[]>([])
const skipExisting = ref(false)
const busy = ref(false)
const error = ref<string | null>(null)

const isPersonal = computed(() => props.space.type === 'personal')
const isDefault = computed(() => props.space.type === 'default')
const isActive = computed(() => props.space.state === 'active')
const closes = computed(() => access.value === 'members' && props.space.access !== 'members')

watch(() => props.space, (space) => {
  name.value = space.name
  icon.value = space.icon
  description.value = space.description
  access.value = space.access
  publicSharing.value = space.publicSharing
  aiPolicy.value = space.aiPolicy
  ownerId.value = space.owner?.id ?? ''
}, { immediate: true })

// Closing the space turns public links off, unless somebody ticks them again on purpose.
watch(closes, (value) => { publicSharing.value = value ? false : props.space.publicSharing })

watch(() => props.space.key, async (key) => {
  if (isPersonal.value) return
  const [members, candidates] = await Promise.all([Api.spaceMembers(key), Api.spaceCandidates(key)]).catch(() => [[], []] as const)
  people.value = [
    ...members.filter(({ subjectType, active }) => subjectType === 'user' && active).map((member) => ({ ...member, name: member.name ?? t('unknown') })),
    ...candidates.filter(({ subjectType }) => subjectType === 'user'),
  ].sort((a, b) => a.name.localeCompare(b.name))
}, { immediate: true })

async function run(change: () => Promise<unknown>, message: string): Promise<boolean> {
  busy.value = true
  error.value = null
  try {
    await change()
    if (message) toast.success(message)
    return true
  } catch (e) {
    error.value = friendlyError(e)
    return false
  } finally {
    busy.value = false
  }
}

const accessQuestion = (space: SpaceView): string => {
  if (!closes.value) return t('openSpaceConfirm', { name: space.name })
  const links = publicSharing.value ? [t('closeSpaceKeepsLinks')] : space.publicSharing ? [t('closeSpaceEndsLinks')] : []
  return [t('closeSpaceConfirm', { name: space.name }), ...links].join(' ')
}

/** Where the text of the space goes under a choice, as far as AI is on. */
const destinations = (policy: SpaceView['aiPolicy']): string[] => [...new Set([ai.value?.provider, ai.value?.embedding]
  .flatMap((endpoint) => (endpoint && (policy === 'any' || (policy === 'local' && endpoint.locality === 'local'))
    ? [destinationOf(t, endpoint)]
    : [])))]

async function save(): Promise<void> {
  const { space } = props
  const added = destinations(aiPolicy.value).filter((to) => !destinations(space.aiPolicy).includes(to))
  // "Also outside services" holds for whatever provider is set later, so it is asked about also while none is outside.
  const outside = [ai.value?.provider, ai.value?.embedding].some((endpoint) => endpoint?.locality === 'cloud')
  const later = aiPolicy.value === 'any' && space.aiPolicy !== 'any' && !outside
  if (!isPersonal.value && space.pages && (added.length || later) && !await dialogs.confirm({
    title: t('aiAllowSending'),
    message: [
      ...(added.length ? [t('aiConfirmAllow', { name: space.name, count: space.pages, where: added.join(t('listSeparator')) })] : []),
      ...(later ? [t('aiConfirmAllowLater', { name: space.name })] : []),
    ].join(' '),
    confirmLabel: t('aiAllowSending'),
  })) return
  if (access.value !== space.access && !await dialogs.confirm({
    title: t('changeSpaceAccess'),
    message: accessQuestion(space),
    confirmLabel: t('changeSpaceAccess'),
  })) return
  const changes = isPersonal.value ? {} : {
    ...(access.value === space.access ? {} : { access: access.value }),
    ...(ownerId.value === (space.owner?.id ?? '') ? {} : { ownerId: ownerId.value || null }),
    ...(publicSharing.value === space.publicSharing && !closes.value ? {} : { publicSharing: publicSharing.value }),
    ...(aiPolicy.value === space.aiPolicy ? {} : { aiPolicy: aiPolicy.value }),
  }
  if (await run(() => Api.updateSpace(space.key, { name: name.value, icon: icon.value, description: description.value, ...changes }), t('spaceSaved'))) emit('changed')
}

async function setArchived(archived: boolean): Promise<void> {
  const { key, name: spaceName } = props.space
  if (archived && !await dialogs.confirm({ title: t('archiveSpace'), message: t('archiveSpaceConfirm', { name: spaceName }), confirmLabel: t('archiveSpace') })) return
  if (await run(() => archived ? Api.archiveSpace(key) : Api.unarchiveSpace(key), t(archived ? 'spaceArchived' : 'spaceUnarchived'))) emit('changed')
}

async function remove(): Promise<void> {
  const { key, name: spaceName, pages } = props.space
  if (!await dialogs.confirm({
    title: t('deleteSpace'),
    message: t('deleteSpaceConfirm', { name: spaceName, count: pages }),
    danger: true,
    confirmLabel: t('deleteSpace'),
  })) return
  if (await run(() => Api.deleteSpace(key), t('spaceDeleted'))) emit('removed')
}

const exportSpace = (format: 'json' | 'zip'): Promise<boolean> =>
  run(async () => downloadBlob(
    await Api.exportSpace(props.space.key, format),
    `${props.space.key.replace(/^~/, 'personal-')}-${new Date().toISOString().slice(0, 10)}.${format}`,
  ), '')

async function importPages(files: FileList | null): Promise<void> {
  const file = files?.[0]
  if (!file) return
  let summary = ''
  let isComplete = false
  const done = await run(async () => {
    const manifest = JSON.parse(await file.text()) as Parameters<typeof Api.importSpace>[1]
    const result = await Api.importSpace(props.space.key, manifest, skipExisting.value ? 'skip' : 'upsert')
    summary = importSummary(result)
    isComplete = [...result.results, ...result.bases].every(({ ok }) => ok)
  }, '')
  if (!done) return
  if (isComplete) toast.success(summary)
  else error.value = summary
  await pagesStore.refresh()
  emit('changed')
}
</script>

<template>
  <div class="grid gap-8">
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <form class="grid max-w-2xl gap-4" @submit.prevent="save">
      <h2 class="text-lg font-semibold">{{ t('spaceSettings') }}</h2>
      <div class="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <FormField :label="t('spaceName')" for-id="space-settings-name">
          <input id="space-settings-name" v-model="name" class="input" maxlength="80" required />
        </FormField>
        <FormField :label="t('spaceIcon')" for-id="space-settings-icon">
          <input id="space-settings-icon" v-model="icon" class="input" maxlength="24" />
        </FormField>
      </div>
      <FormField :label="t('description')" for-id="space-settings-description">
        <textarea id="space-settings-description" v-model="description" class="input" rows="2" maxlength="500"></textarea>
      </FormField>
      <template v-if="!isPersonal">
        <SpaceAccessField v-model="access" :disabled="isDefault" :hint="isDefault ? t('defaultSpaceStaysOpen') : undefined" />
        <FormField :label="t('spaceOwner')" for-id="space-settings-owner" :hint="t('spaceOwnerHint')">
          <select id="space-settings-owner" v-model="ownerId" class="input">
            <option value="">{{ t('noSpaceOwner') }}</option>
            <option v-for="person in people" :key="person.subjectId ?? ''" :value="person.subjectId ?? ''">{{ person.name }}</option>
          </select>
        </FormField>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="publicSharing" class="mt-1 shrink-0" type="checkbox" />
          <span>
            <span class="block font-medium">{{ t('spacePublicSharing') }}</span>
            <span class="block text-[var(--c-text-muted)]">{{ t('spacePublicSharingHint') }}</span>
          </span>
        </label>
        <FormField :label="t('aiSpacePolicy')" for-id="space-settings-ai" :hint="t('aiSpacePolicyHint')">
          <select id="space-settings-ai" v-model="aiPolicy" class="input">
            <option value="off">{{ t('aiSpacePolicyOff') }}</option>
            <option value="local">{{ t('aiSpacePolicyLocal') }}</option>
            <option value="any">{{ t('aiSpacePolicyAny') }}</option>
          </select>
        </FormField>
        <div v-if="ai?.provider || ai?.reason === 'disabled'" class="text-sm text-[var(--c-text-muted)]">
          <AiProviderNotice v-if="ai.provider" :provider="ai.provider" sentence="aiProviderNow" />
          <p v-if="ai.embedding && aiPolicy !== 'off' && aiPolicy !== space.aiPolicy">{{ t('aiDraftsSent') }}</p>
          <p v-if="ai.reason === 'disabled'">{{ t('aiDisabled') }}</p>
        </div>
      </template>
      <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('personalSpaceHint') }}</p>
      <button class="btn-primary justify-self-start" type="submit" :disabled="busy || !name.trim()">{{ t('saveSpace') }}</button>
    </form>

    <section class="grid max-w-2xl gap-3 border-t border-[var(--c-border)] pt-6">
      <h2 class="text-lg font-semibold">{{ t('exportAndImport') }}</h2>
      <div class="flex flex-wrap gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="exportSpace('json')">{{ t('downloadJson') }}</button>
        <button class="btn-ghost" type="button" :disabled="busy" @click="exportSpace('zip')">{{ t('downloadMarkdownZip') }}</button>
      </div>
      <template v-if="isActive">
        <p class="text-sm text-[var(--c-text-muted)]">{{ t('importIntoSpaceHint') }}</p>
        <label class="flex items-center gap-2 text-sm"><input v-model="skipExisting" class="shrink-0" type="checkbox" />{{ t('keepExistingPages') }}</label>
        <label class="grid gap-1 text-sm">
          <span>{{ t('importIntoSpace') }}</span>
          <FileInput accept="application/json,.json" :disabled="busy" @change="importPages($event)" />
        </label>
      </template>
    </section>

    <section class="grid max-w-2xl gap-3 border-t border-[var(--c-border)] pt-6">
      <h2 class="text-lg font-semibold">{{ t('archiveOrDelete') }}</h2>
      <p v-if="isDefault" class="text-sm text-[var(--c-text-muted)]">{{ t('defaultSpaceStays') }}</p>
      <template v-else>
        <p class="text-sm text-[var(--c-text-muted)]">{{ t('archiveSpaceHint') }} {{ t(isPersonal || auth.isAdmin ? 'deleteSpaceHintAdmin' : 'deleteSpaceHint') }}</p>
        <div class="flex flex-wrap gap-2">
          <button v-if="isActive" class="btn-ghost" type="button" :disabled="busy" @click="setArchived(true)">{{ t('archiveSpace') }}</button>
          <button v-else class="btn-ghost" type="button" :disabled="busy" @click="setArchived(false)">{{ t('unarchiveSpace') }}</button>
          <button class="btn-danger" type="button" :disabled="busy" @click="remove">{{ t('deleteSpace') }}</button>
        </div>
      </template>
    </section>
  </div>
</template>
