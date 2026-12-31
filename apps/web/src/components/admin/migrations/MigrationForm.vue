<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Api, ApiClientError, type MigrationAdapterView, type MigrationImportedView, type MigrationJobDetails, type Page, type SpaceView } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { DOCUMENT_TYPES, documentsArchive, documentsName } from '@/lib/documentFiles'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { pageStatuses, statusLabel } from '@/lib/labels'
import { migrationFieldLabel, migrationSourceHint, migrationSourceLabel, type MigrationPrefill } from '@/lib/migrations'
import FileInput from '@/components/FileInput.vue'
import FormField from '@/components/FormField.vue'
import MigrationCapabilities from './MigrationCapabilities.vue'

const props = defineProps<{
  sources: readonly MigrationAdapterView[]
  imported: readonly MigrationImportedView[]
  /** Pages of this wiki can be read without signing in. */
  guestsRead?: boolean
  /** What an earlier job was told, to import the same source again. */
  prefill?: MigrationPrefill | null
}>()
const emit = defineEmits<{ created: [job: MigrationJobDetails, file: File | null]; cancel: [] }>()
const { formatLocalDateTime, t } = useI18n()

/** Sources whose pages have the same ids in every export, so that an earlier import of one is the usual thing to update. */
const KNOWN_BY_ID: readonly string[] = ['notion-export', 'confluence-xml', 'confluence-html']

/** Stands in the choice until somebody makes it: which of several earlier imports this is cannot be told from here. */
const UNCHOSEN = '?'

const defaults = () => ({
  continues: '',
  pathPrefix: '',
  conflicts: 'keep' as 'keep' | 'replace' | 'review',
  defaultStatus: 'draft' as Page['status'],
  restrictedSpace: '',
  mapRestrictions: false,
  // Where the source says whom it lets in, leaving this out would open to others what only some could read.
  mapSpacePermissions: true,
})
// No source is assumed: an export read as the wrong one brings nothing, and does not say why.
const form = reactive({ adapter: props.prefill?.adapter ?? '', name: '', ...defaults() })
/** Who may read the pages of a source that does not say. Nothing is assumed: holding everything back would import nothing. */
const access = ref<'' | 'open' | 'space'>('')
/** Spaces for members only. The server says whether only administrators are in one. */
const privateSpaces = ref<SpaceView[]>([])
async function loadSpaces(): Promise<void> {
  try {
    privateSpaces.value = (await Api.spaces()).filter(({ type, access, state }) => type === 'team' && access === 'members' && state === 'active')
  } catch (e) {
    failure.value = { message: friendlyError(e) }
  }
}
// A space that was made in another tab is offered on coming back.
const onReturn = (): void => {
  if (!privateSpaces.value.length) void loadSpaces()
}
onMounted(() => {
  void loadSpaces()
  window.addEventListener('focus', onReturn)
})
onBeforeUnmount(() => window.removeEventListener('focus', onReturn))
const values = ref<Record<string, string | boolean>>({})
const file = ref<File | null>(null)
/** Of an import of Word and PDF files, which takes several of them. */
const documents = ref<File[]>([])
const saving = ref(false)
const failure = ref<{ message: string; field?: string } | null>(null)
// Started from a job further down the screen, the form is brought into view.
const heading = ref<HTMLElement | null>(null)
onMounted(() => {
  if (props.prefill) heading.value?.focus()
})

const source = computed(() => props.sources.find(({ id }) => id === form.adapter))
/** What the job is called where nobody names it. */
const fileName = computed(() => (isDocuments.value ? documentsName(documents.value) : file.value?.name.replace(/\.zip$/i, '') ?? ''))
const isDocuments = computed(() => form.adapter === 'documents')
const documentsSize = computed(() => formatBytes(documents.value.reduce((sum, { size }) => sum + size, 0)))
/** Files are gathered from more than one folder, so another choice adds to them. The same file is there once. */
const inOrder = (left: File, right: File): number => left.name.localeCompare(right.name, undefined, { numeric: true })
const addDocuments = (chosen: FileList | null): void => {
  const same = (file: File): string => `${file.name}\u0000${file.size}\u0000${file.lastModified}`
  const known = new Set(documents.value.map(same))
  documents.value = [...documents.value, ...Array.from(chosen ?? []).filter((file) => !known.has(same(file)))].sort(inOrder)
}
const removeDocument = (index: number): void => {
  documents.value = documents.value.filter((_, at) => at !== index)
}
const isOldWord = ({ name }: File): boolean => /\.(doc|dot)$/i.test(name)
/** A file let go beside the field would be opened by the browser, and what was filled in would be gone. */
const allowDrop = (event: DragEvent): void => {
  if (isDocuments.value && event.dataTransfer?.types.includes('Files')) event.preventDefault()
}
const droppedOnForm = (event: DragEvent): void => {
  // The field has taken it already.
  if (!isDocuments.value || event.defaultPrevented || !event.dataTransfer?.files.length) return
  event.preventDefault()
  if (!saving.value) addDocuments(event.dataTransfer.files)
}
const isArchive = computed(() => source.value?.input === 'archive')
/** Only for an archive. What is behind a connection is known by its address. */
const earlier = computed(() => (isArchive.value ? props.imported.filter(({ adapter }) => adapter === form.adapter) : []))
const describeImport = (item: MigrationImportedView): string => t('migrationImported', {
  name: item.name ?? t('migrationImportedUnnamed'), date: formatLocalDateTime(item.importedAt), count: item.pages,
})
const chosenImport = computed(() => earlier.value.find(({ id }) => id === form.continues))
const asksAccess = computed(() => source.value?.fields.some(({ name }) => name === 'allPagesOpen') ?? false)
/** A field that the chosen way of signing in does not use is not asked for. */
const isUsed = (name: string): boolean => !(name === 'email' && values.value.auth === 'bearer')
  && !(name === 'cloudId' && values.value.auth !== 'bearer') && !(name === 'username' && values.value.auth === 'token')
const fields = computed(() => source.value?.fields.filter(({ name }) => name !== 'allPagesOpen' && isUsed(name)) ?? [])
const form$ = ref<HTMLFormElement | null>(null)
/** The button is at the end of a long form, and what is wrong may be out of sight. */
async function showFailure(): Promise<void> {
  await nextTick()
  form$.value?.querySelector('[role="alert"], p.text-red-700')?.scrollIntoView?.({ block: 'center' })
}
const errorFor = (field: string): string | null => (failure.value?.field === field ? failure.value.message : null)
// What was missing is there now.
watch([file, documents], () => {
  if ((file.value || documents.value.length) && failure.value?.field === 'file') failure.value = null
})
/** Where what only some people could see in the source can go: Confluence says which pages that is, Notion says nothing. */
const hasRestrictions = computed(() => !asksAccess.value && ['confluence-', 'notion-'].some((source) => form.adapter.startsWith(source)))
/** Only Confluence says whom it lets in. An HTML export does not, so there is nothing to set. */
const carriesRestrictions = computed(() => form.adapter.startsWith('confluence-') && form.adapter !== 'confluence-html')
/** Members go into the space of the source, which pages in a folder are not in. */
const carriesMembers = computed({
  get: () => !form.pathPrefix && form.mapSpacePermissions,
  set: (chosen: boolean) => { form.mapSpacePermissions = chosen },
})
const hasOwnField = computed(() => [
  'pathPrefix', 'file', ...(asksAccess.value ? ['access', 'restrictedSpace'] : []), ...(hasRestrictions.value ? ['restrictedSpace'] : []),
  ...(earlier.value.length ? ['continues'] : []), ...fields.value.map(({ name }) => name),
].includes(failure.value?.field ?? ''))

// A newer import starts from what the earlier one was told: forgetting one of these changes what it does.
watch(() => form.continues, (id) => {
  const chosen = earlier.value.find((item) => item.id === id)
  if (!chosen) return
  form.pathPrefix = chosen.pathPrefix
  if (asksAccess.value && chosen.allPagesOpen) access.value = 'open'
  if (!chosen.settings) return
  const { conflicts, defaultStatus, restrictedSpace = '', mapRestrictions = false, mapSpacePermissions = false } = chosen.settings
  Object.assign(form, { conflicts, defaultStatus, restrictedSpace, mapRestrictions, mapSpacePermissions })
  if (asksAccess.value && !chosen.allPagesOpen && restrictedSpace) access.value = 'space'
})

watch(source, (next, previous) => {
  values.value = Object.fromEntries((next?.fields ?? []).map(({ name, kind, choices }) => [name, kind === 'flag' ? false : choices?.[0] ?? '']))
  Object.assign(form, defaults())
  access.value = ''
  file.value = null
  documents.value = []
  failure.value = null
  const given = previous === undefined ? props.prefill : null
  if (!given) {
    // An import whose job is gone has no name to tell what it was, so it is not chosen for anybody.
    if (next && KNOWN_BY_ID.includes(next.id)) form.continues = earlier.value.length > 1 ? UNCHOSEN : earlier.value.find((item) => item.name)?.id ?? ''
    return
  }
  const {
    options = {}, continues = '', name = '', pathPrefix = '', conflicts, defaultStatus, restrictedSpace = '', mapRestrictions = false,
    mapSpacePermissions = false,
  } = given
  for (const [key, value] of Object.entries(options)) {
    if (key in values.value && (typeof value === 'string' || typeof value === 'boolean')) values.value[key] = value
  }
  Object.assign(form, {
    name, pathPrefix, restrictedSpace, mapRestrictions, mapSpacePermissions, ...(conflicts ? { conflicts } : {}), ...(defaultStatus ? { defaultStatus } : {}),
  })
  form.continues = earlier.value.some((item) => item.id === continues) ? continues : ''
  access.value = options.allPagesOpen === true ? 'open' : restrictedSpace ? 'space' : ''
}, { immediate: true })

/** Credentials go their own way, so that they never end up among the options. */
const entered = (isSecret: boolean): Record<string, string | boolean> => Object.fromEntries(fields.value
  .filter(({ kind, name }) => (kind === 'secret') === isSecret && values.value[name] !== '')
  .map(({ name }) => [name, values.value[name] ?? '']))

async function create(): Promise<void> {
  failure.value = null
  if (isArchive.value && !(isDocuments.value ? documents.value.length : file.value)) {
    failure.value = { message: t(isDocuments.value ? 'migrationDocumentsRequired' : 'migrationFileRequired'), field: 'file' }
    return await showFailure()
  }
  if (asksAccess.value && (!access.value || (access.value === 'space' && !form.restrictedSpace))) {
    failure.value = { message: t('migrationAccessRequired'), field: 'access' }
    return await showFailure()
  }
  if (form.continues === UNCHOSEN) {
    failure.value = { message: t('migrationContinuesRequired'), field: 'continues' }
    return await showFailure()
  }
  saving.value = true
  let sent = file.value
  if (isDocuments.value) {
    try {
      sent = await documentsArchive(documents.value)
    } catch (e) {
      failure.value = { message: (e as Error).message, field: 'file' }
      saving.value = false
      return await showFailure()
    }
  }
  try {
    const { adapter, continues, name, pathPrefix, conflicts, defaultStatus, restrictedSpace, mapRestrictions } = form
    const space = asksAccess.value ? (access.value === 'space' ? restrictedSpace : '') : hasRestrictions.value ? restrictedSpace : ''
    const job = await Api.adminCreateMigration({
      adapter,
      name: name || fileName.value || migrationSourceLabel(adapter),
      target: {
        pathPrefix, conflicts, defaultStatus,
        ...(space ? { restrictedSpace: space } : {}),
        ...(carriesRestrictions.value && mapRestrictions ? { mapRestrictions } : {}),
        ...(carriesRestrictions.value && carriesMembers.value ? { mapSpacePermissions: true } : {}),
      },
      ...(continues ? { continues } : {}),
      options: { ...entered(false), ...(asksAccess.value ? { allPagesOpen: access.value === 'open' } : {}) },
      secrets: entered(true) as Record<string, string>,
    })
    values.value = {}
    emit('created', job, isArchive.value ? sent : null)
  } catch (e) {
    failure.value = { message: friendlyError(e), field: e instanceof ApiClientError ? e.field : undefined }
    void showFailure()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form ref="form$" class="card mb-4 grid gap-4 p-4" @submit.prevent="create" @dragover="allowDrop" @drop="droppedOnForm">
    <h3 ref="heading" class="scroll-mt-20 font-semibold outline-none" tabindex="-1">
      {{ prefill && chosenImport ? t('migrationNewerOf', { name: chosenImport.name ?? t('migrationImportedUnnamed') }) : t('newMigration') }}
    </h3>
    <div class="grid max-w-2xl grid-cols-1 gap-4">
      <FormField :label="t('migrationSource')" for-id="migration-source" :hint="migrationSourceHint(form.adapter)">
        <select id="migration-source" v-model="form.adapter" class="input" required>
          <option value="" disabled>{{ t('migrationChooseSource') }}</option>
          <option v-for="item in sources" :key="item.id" :value="item.id">{{ migrationSourceLabel(item.id) }}</option>
        </select>
      </FormField>
      <MigrationCapabilities v-if="source" :capabilities="source.capabilities" />
      <FormField v-if="isDocuments" :label="t('migrationDocuments')" :hint="t('migrationDocumentsHint')" :error="errorFor('file')">
        <FileInput
          droppable multiple :accept="DOCUMENT_TYPES" :aria-label="t('migrationDocuments')" :disabled="saving"
          :summary="documents.length ? t(documents.length === 1 ? 'migrationDocumentsChosenOne' : 'migrationDocumentsChosen', { count: documents.length, size: documentsSize }) : t('noFileSelected')"
          @change="addDocuments"
        />
        <button v-if="documents.length > 1" class="quiet-link mt-2 text-sm" type="button" :disabled="saving" @click="documents = []">{{ t('migrationDocumentsClear') }}</button>
        <ul v-if="documents.length" class="mt-2 max-h-72 divide-y divide-[var(--c-border)] overflow-y-auto rounded-md border border-[var(--c-border)] text-sm" :aria-label="t('migrationDocumentsList')">
          <li v-for="(chosen, index) in documents" :key="`${index}:${chosen.name}`" class="flex items-center justify-between gap-2 py-1 pl-3 pr-1">
            <span class="min-w-0 break-all">
              {{ chosen.name }}
              <span v-if="isOldWord(chosen)" class="block text-[var(--c-text-muted)]">{{ t('migrationDocumentsOldWord') }}</span>
            </span>
            <button class="btn-ghost shrink-0" type="button" :disabled="saving" :aria-label="t('migrationDocumentsRemove', { name: chosen.name })" @click="removeDocument(index)">{{ t('migrationDocumentsTakeOut') }}</button>
          </li>
        </ul>
      </FormField>
      <FormField v-else-if="isArchive" :key="form.adapter" :label="t('migrationArchive')" :error="errorFor('file')">
        <FileInput accept="application/zip,.zip" :aria-label="t('migrationArchive')" :disabled="saving" @change="file = $event?.[0] ?? null" />
      </FormField>
      <template v-for="field in fields" :key="`${form.adapter}:${field.name}`">
        <label v-if="field.kind === 'flag'" class="flex items-start gap-2 text-sm">
          <input v-model="values[field.name]" class="mt-1 shrink-0" type="checkbox" />
          <span>{{ migrationFieldLabel(form.adapter, field.name) }}</span>
        </label>
        <FormField
          v-else
          :label="migrationFieldLabel(form.adapter, field.name)"
          :for-id="`migration-field-${field.name}`"
          :hint="field.kind === 'secret' ? t('migrationCredentialHint') : undefined"
          :error="errorFor(field.name)"
        >
          <select v-if="field.kind === 'choice'" :id="`migration-field-${field.name}`" v-model="values[field.name]" class="input">
            <option v-for="choice in field.choices" :key="choice" :value="choice">{{ migrationFieldLabel(form.adapter, field.name, choice) }}</option>
          </select>
          <input
            v-else
            :id="`migration-field-${field.name}`"
            v-model.trim="values[field.name]"
            class="input"
            :type="field.kind === 'secret' ? 'password' : field.kind === 'url' ? 'url' : 'text'"
            :autocomplete="field.kind === 'secret' ? 'new-password' : 'off'"
            :required="field.required"
          />
        </FormField>
      </template>
      <fieldset v-if="asksAccess" class="grid gap-2 text-sm" aria-describedby="migration-access-hint">
        <legend class="mb-1 font-medium">{{ t('migrationAccess') }}</legend>
        <p id="migration-access-hint" class="text-[var(--c-text-muted)]">{{ t('migrationAccessHint') }}</p>
        <label class="flex items-start gap-2">
          <input v-model="access" class="mt-1 shrink-0" type="radio" name="migration-access" value="open" required />
          <span>{{ t('migrationAccessOpen') }}</span>
        </label>
        <p v-if="guestsRead" class="pl-6 font-semibold">{{ t('migrationGuestsRead') }}</p>
        <label class="flex items-start gap-2">
          <input v-model="access" class="mt-1 shrink-0" type="radio" name="migration-access" value="space" :disabled="!privateSpaces.length" />
          <span>{{ t('migrationAccessSpace') }}</span>
        </label>
        <p v-if="!privateSpaces.length" class="pl-6 text-[var(--c-text-muted)]">
          {{ t('migrationAccessNoSpace') }}
          <a class="quiet-link" href="/_spaces" target="_blank">{{ t('spaces') }}</a>
        </p>
        <p v-if="access === 'space' && form.adapter === 'notion-export'" class="pl-6 text-[var(--c-text-muted)]">{{ t('migrationAccessSpaceNote') }}</p>
        <select v-if="access === 'space'" v-model="form.restrictedSpace" class="input" :aria-label="t('migrationRestrictedSpace')" required>
          <option value="" disabled>{{ t('migrationChooseSpace') }}</option>
          <option v-for="space in privateSpaces" :key="space.key" :value="space.key">{{ space.name }} ({{ space.key }})</option>
        </select>
        <p v-if="errorFor('access') || errorFor('restrictedSpace')" class="text-red-700 dark:text-red-400" role="alert">{{ errorFor('access') ?? errorFor('restrictedSpace') }}</p>
      </fieldset>
      <FormField v-if="earlier.length" :label="t('migrationContinues')" for-id="migration-continues" :hint="t('migrationContinuesHint')" :error="errorFor('continues')">
        <select id="migration-continues" v-model="form.continues" class="input">
          <option v-if="form.continues === UNCHOSEN" :value="UNCHOSEN" disabled>{{ t('migrationChooseContinues') }}</option>
          <option value="">{{ t('migrationContinuesNothing') }}</option>
          <option v-for="item in earlier" :key="item.id" :value="item.id">
            {{ describeImport(item) }}
          </option>
        </select>
        <!-- A narrow list cuts off what tells the imports apart. -->
        <p v-if="chosenImport" class="mt-1 break-words text-sm sm:hidden">{{ describeImport(chosenImport) }}</p>
      </FormField>
      <div v-if="carriesRestrictions" class="grid gap-1.5">
        <label class="flex items-start gap-2 text-sm">
          <input v-model="form.mapRestrictions" class="mt-1 shrink-0" type="checkbox" aria-describedby="migration-map-restrictions-hint" />
          <span>{{ t('migrationMapRestrictions') }}</span>
        </label>
        <p id="migration-map-restrictions-hint" class="text-xs text-[var(--c-text-muted)]">{{ t('migrationMapRestrictionsHint') }}</p>
        <label class="mt-1.5 flex items-start gap-2 text-sm">
          <input v-model="carriesMembers" class="mt-1 shrink-0" type="checkbox" :disabled="Boolean(form.pathPrefix)" aria-describedby="migration-map-spaces-hint" />
          <span>{{ t('migrationMapSpacePermissions') }}</span>
        </label>
        <p id="migration-map-spaces-hint" class="text-xs text-[var(--c-text-muted)]">
          {{ t(form.pathPrefix ? 'migrationMapSpacePermissionsFolder' : 'migrationMapSpacePermissionsHint') }}
        </p>
      </div>
      <FormField
        v-if="hasRestrictions"
        :label="t('migrationRestrictedSpace')"
        for-id="migration-restricted-space"
        :hint="t('migrationRestrictedSpaceHint')"
        :error="errorFor('restrictedSpace')"
      >
        <select id="migration-restricted-space" v-model="form.restrictedSpace" class="input">
          <option value="">{{ t('migrationRestrictedSpaceNone') }}</option>
          <option v-for="space in privateSpaces" :key="space.key" :value="space.key">{{ space.name }} ({{ space.key }})</option>
        </select>
      </FormField>
      <details v-if="source" class="text-sm" :open="errorFor('pathPrefix') !== null || undefined">
        <!-- Where the pages go and what they are there, without opening this. -->
        <summary class="cursor-pointer font-medium">
          {{ t('migrationMoreSettings') }}
          <span class="font-normal text-[var(--c-text-muted)]">{{ t('migrationSettingsNow', { place: form.pathPrefix ? `/${form.pathPrefix}` : t('migrationTopLevel'), status: statusLabel(form.defaultStatus) }) }}</span>
        </summary>
        <div class="mt-3 grid gap-4">
          <FormField :label="t('name')" for-id="migration-name">
            <input id="migration-name" v-model.trim="form.name" class="input" maxlength="200" :placeholder="fileName || migrationSourceLabel(form.adapter)" />
          </FormField>
          <FormField :label="t('migrationFolder')" for-id="migration-folder" :hint="t('migrationFolderHint')" :error="errorFor('pathPrefix')">
            <input id="migration-folder" v-model.trim="form.pathPrefix" class="input" maxlength="200" />
          </FormField>
          <FormField :label="t('migrationConflicts')" for-id="migration-conflicts" :hint="t(isDocuments ? 'migrationFilesConflictsHint' : 'migrationConflictsHint')">
            <select id="migration-conflicts" v-model="form.conflicts" class="input">
              <option value="keep">{{ t('migrationConflictsKeep') }}</option>
              <option value="replace">{{ t('migrationConflictsReplace') }}</option>
              <option value="review">{{ t('migrationConflictsReview') }}</option>
            </select>
          </FormField>
          <FormField :label="t('migrationDefaultStatus')" for-id="migration-status" :hint="t('migrationDefaultStatusHint')">
            <select id="migration-status" v-model="form.defaultStatus" class="input">
              <option v-for="status in pageStatuses" :key="status" :value="status">{{ statusLabel(status) }}</option>
            </select>
          </FormField>
        </div>
      </details>
    </div>
    <p v-if="failure && !hasOwnField" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ failure.message }}</p>
    <div class="flex flex-wrap items-center gap-2">
      <button class="btn-primary" type="submit" :disabled="saving || !source">{{ t('createMigration') }}</button>
      <button class="btn-ghost" type="button" :disabled="saving" @click="emit('cancel')">{{ t('cancel') }}</button>
      <p class="text-sm text-[var(--c-text-muted)]">{{ t('migrationCreateHint') }}</p>
    </div>
  </form>
</template>
