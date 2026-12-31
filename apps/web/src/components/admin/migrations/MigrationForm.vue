<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { Api, ApiClientError, type MigrationAdapterView, type MigrationImportedView, type MigrationJobDetails, type Page, type SpaceView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { pageStatuses, statusLabel } from '@/lib/labels'
import { migrationFieldLabel, migrationSourceHint, migrationSourceLabel } from '@/lib/migrations'
import FormField from '@/components/FormField.vue'
import MigrationCapabilities from './MigrationCapabilities.vue'

const props = defineProps<{ sources: readonly MigrationAdapterView[]; imported: readonly MigrationImportedView[] }>()
const emit = defineEmits<{ created: [job: MigrationJobDetails]; cancel: [] }>()
const { formatDateTime, t } = useI18n()

const form = reactive({
  adapter: props.sources[0]?.id ?? '',
  continues: '',
  name: '',
  pathPrefix: '',
  conflicts: 'keep' as 'keep' | 'replace' | 'review',
  defaultStatus: 'draft' as Page['status'],
  restrictedSpace: '',
  mapRestrictions: false,
})
/** Spaces for members only. The server says whether only administrators are in one. */
const privateSpaces = ref<SpaceView[]>([])
onMounted(async () => {
  try {
    privateSpaces.value = (await Api.spaces()).filter(({ type, access, state }) => type === 'team' && access === 'members' && state === 'active')
  } catch (e) {
    failure.value = { message: friendlyError(e) }
  }
})
const values = ref<Record<string, string | boolean>>({})
const saving = ref(false)
const failure = ref<{ message: string; field?: string } | null>(null)

const source = computed(() => props.sources.find(({ id }) => id === form.adapter))
/** Only for an archive. What is behind a connection is known by its address. */
const earlier = computed(() => (source.value?.input === 'archive' ? props.imported.filter(({ adapter }) => adapter === form.adapter) : []))
const errorFor = (field: string): string | null => (failure.value?.field === field ? failure.value.message : null)
/** Where what only some people could see in the source can go: Confluence says which pages that is, Notion says nothing. */
const hasRestrictions = computed(() => ['confluence-', 'notion-'].some((source) => form.adapter.startsWith(source)))
/** Only Confluence says whom it lets in. An HTML export does not, so there is nothing to set. */
const carriesRestrictions = computed(() => form.adapter.startsWith('confluence-') && form.adapter !== 'confluence-html')
const hasOwnField = computed(() => ['pathPrefix', ...(hasRestrictions.value ? ['restrictedSpace'] : []), ...(earlier.value.length ? ['continues'] : []), ...(source.value?.fields.map(({ name }) => name) ?? [])].includes(failure.value?.field ?? ''))

watch(source, (next) => {
  values.value = Object.fromEntries((next?.fields ?? []).map(({ name, kind, choices }) => [name, kind === 'flag' ? false : choices?.[0] ?? '']))
  form.continues = ''
  failure.value = null
}, { immediate: true })
// A newer import starts from what the earlier one was told: forgetting one of these changes what it does.
watch(() => form.continues, (id) => {
  const chosen = earlier.value.find((item) => item.id === id)
  if (!chosen) return
  form.pathPrefix = chosen.pathPrefix
  if (!chosen.settings) return
  const { conflicts, defaultStatus, restrictedSpace = '', mapRestrictions = false } = chosen.settings
  Object.assign(form, { conflicts, defaultStatus, restrictedSpace, mapRestrictions })
})

/** Credentials go their own way, so that they never end up among the options. */
const entered = (isSecret: boolean): Record<string, string | boolean> => Object.fromEntries((source.value?.fields ?? [])
  .filter(({ kind, name }) => (kind === 'secret') === isSecret && values.value[name] !== '')
  .map(({ name }) => [name, values.value[name] ?? '']))

async function create(): Promise<void> {
  saving.value = true
  failure.value = null
  try {
    const { adapter, continues, name, pathPrefix, conflicts, defaultStatus, restrictedSpace, mapRestrictions } = form
    const job = await Api.adminCreateMigration({
      adapter,
      name: name || migrationSourceLabel(adapter),
      target: {
        pathPrefix, conflicts, defaultStatus,
        ...(hasRestrictions.value && restrictedSpace ? { restrictedSpace } : {}),
        ...(carriesRestrictions.value && mapRestrictions ? { mapRestrictions } : {}),
      },
      ...(continues ? { continues } : {}),
      options: entered(false),
      secrets: entered(true) as Record<string, string>,
    })
    values.value = {}
    emit('created', job)
  } catch (e) {
    failure.value = { message: friendlyError(e), field: e instanceof ApiClientError ? e.field : undefined }
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="card mb-4 grid gap-4 p-4" @submit.prevent="create">
    <h3 class="font-semibold">{{ t('newMigration') }}</h3>
    <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-x-8 gap-y-4">
      <div class="grid min-w-0 grid-cols-1 content-start gap-4">
        <FormField :label="t('migrationSource')" for-id="migration-source" :hint="migrationSourceHint(form.adapter)">
          <select id="migration-source" v-model="form.adapter" class="input">
            <option v-for="item in sources" :key="item.id" :value="item.id">{{ migrationSourceLabel(item.id) }}</option>
          </select>
        </FormField>
        <template v-for="field in source?.fields" :key="`${form.adapter}:${field.name}`">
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
        <FormField v-if="earlier.length" :label="t('migrationContinues')" for-id="migration-continues" :hint="t('migrationContinuesHint')" :error="errorFor('continues')">
          <select id="migration-continues" v-model="form.continues" class="input">
            <option value="">{{ t('migrationContinuesNothing') }}</option>
            <option v-for="item in earlier" :key="item.id" :value="item.id">
              {{ t('migrationImported', { name: item.name ?? t('migrationImportedUnnamed'), date: formatDateTime(item.importedAt), count: item.pages }) }}
            </option>
          </select>
        </FormField>
        <FormField :label="t('name')" for-id="migration-name">
          <input id="migration-name" v-model.trim="form.name" class="input" maxlength="200" :placeholder="migrationSourceLabel(form.adapter)" />
        </FormField>
        <FormField :label="t('migrationFolder')" for-id="migration-folder" :hint="t('migrationFolderHint')" :error="errorFor('pathPrefix')">
          <input id="migration-folder" v-model.trim="form.pathPrefix" class="input" maxlength="200" />
        </FormField>
        <div v-if="carriesRestrictions" class="grid gap-1.5">
          <label class="flex items-start gap-2 text-sm">
            <input v-model="form.mapRestrictions" class="mt-1 shrink-0" type="checkbox" aria-describedby="migration-map-restrictions-hint" />
            <span>{{ t('migrationMapRestrictions') }}</span>
          </label>
          <p id="migration-map-restrictions-hint" class="text-xs text-[var(--c-text-muted)]">{{ t('migrationMapRestrictionsHint') }}</p>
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
        <FormField :label="t('migrationConflicts')" for-id="migration-conflicts" :hint="t('migrationConflictsHint')">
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
      <MigrationCapabilities v-if="source" class="self-start" :capabilities="source.capabilities" />
    </div>
    <p v-if="failure && !hasOwnField" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ failure.message }}</p>
    <div class="flex flex-wrap gap-2">
      <button class="btn-primary" type="submit" :disabled="saving || !source">{{ t('createMigration') }}</button>
      <button class="btn-ghost" type="button" :disabled="saving" @click="emit('cancel')">{{ t('cancel') }}</button>
    </div>
  </form>
</template>
