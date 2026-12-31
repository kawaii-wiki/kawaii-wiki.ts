<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Api, type MigrationItemView } from '@/lib/api'
import type { MigrationItemQuery } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { migrationRemark, migrationResultLabel } from '@/lib/migrations'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import AdminAsyncState from '../AdminAsyncState.vue'

const props = defineProps<{
  jobId: string
  /** Changes whenever the items may have changed. */
  version: string
  /** Before the job is applied, someone can still change where a page goes. */
  editable: boolean
  withDatabases?: boolean
  /** The job was told to wait for a decision on every conflict. */
  review: boolean
}>()
const emit = defineEmits<{ decided: [] }>()
const { t } = useI18n()

const LIMIT = 50
const SHORT = 3
const filters = {
  all: { label: 'all', query: {} },
  pages: { label: 'pages', query: { kind: 'page' } },
  files: { label: 'migrationFiles', query: { kind: 'asset' } },
  databases: { label: 'migrationDatabases', query: { kind: 'base' } },
  unsupported: { label: 'migrationUnsupported', query: { kind: 'other' } },
  idle: { label: 'migrationShowIdle', query: { action: 'none' } },
  issues: { label: 'migrationShowIssues', query: { withIssues: true } },
  conflicts: { label: 'migrationShowConflicts', query: { conflicts: true } },
  failed: { label: 'migrationFailed', query: { state: 'failed' } },
  kept: { label: 'migrationKept', query: { state: 'kept' } },
} as const satisfies Record<string, { label: string; query: MigrationItemQuery }>

const items = ref<MigrationItemView[]>([])
const filter = ref<keyof typeof filters>('all')
const offset = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
let generation = 0

async function load(): Promise<void> {
  const current = ++generation
  loading.value = true
  error.value = null
  try {
    // One more than fits says whether there is another page.
    const found = await Api.adminMigrationItems(props.jobId, { ...filters[filter.value].query, limit: LIMIT + 1, offset: offset.value })
    if (current !== generation) return
    items.value = found.slice(0, LIMIT)
    hasMore.value = found.length > LIMIT
  } catch (e) {
    if (current === generation) error.value = friendlyError(e)
  } finally {
    if (current === generation) loading.value = false
  }
}

function show(next: number): void {
  offset.value = Math.max(0, next)
  void load()
}

watch(() => props.version, () => void load(), { immediate: true })

const remarksOf = ({ reason, message, issues }: MigrationItemView): string[] =>
  [...(reason || message ? [migrationRemark({ code: reason, message })] : []), ...issues.map(migrationRemark)]
const webAddress = ({ url }: MigrationItemView): string | undefined => (url && /^https?:\/\//i.test(url) ? url : undefined)
// A database stands on a page, so its path leads there.
const isInWiki = ({ kind, state }: MigrationItemView): boolean => (kind === 'page' || kind === 'base') && (state === 'applied' || state === 'kept')
const canDecide = (item: MigrationItemView): boolean => props.editable && item.state === 'staged'

type Choice = '' | 'source' | 'target'
/** What can be decided about a page that was changed on both sides. Null when there is nothing to decide. */
const choiceOf = ({ kind, reason, issues }: MigrationItemView): Choice | null => {
  if (kind !== 'page') return null
  if (issues.some(({ code }) => code === 'replaced-by-review')) return 'source'
  if (reason === 'kept-by-review') return 'target'
  return reason === 'changed-here' || reason === 'path-taken' ? '' : null
}

/** A conflict that somebody has decided, or that waits to be, is told apart from one that is only left alone. */
const resultOf = (item: MigrationItemView): string => {
  if (item.reason === 'kept-by-review') return t('migrationResultKept')
  // A page that a rollback kept names the same reason, and waits for nothing.
  return props.review && item.result === 'conflicts' && choiceOf(item) === '' ? t('migrationResultWaits') : migrationResultLabel(item.result)
}

const editing = ref<MigrationItemView | null>(null)
const path = ref('')
const included = ref(true)
const choice = ref<Choice>('')
const saving = ref(false)
const decideError = ref<string | null>(null)
const title = computed(() => (editing.value ? t('migrationDecideItem', { name: editing.value.title }) : ''))

function edit(item: MigrationItemView): void {
  editing.value = item
  path.value = item.path ?? ''
  included.value = item.included
  choice.value = choiceOf(item) ?? ''
  decideError.value = null
}

async function decide(): Promise<void> {
  const item = editing.value
  if (!item) return
  saving.value = true
  decideError.value = null
  try {
    await Api.adminDecideMigrationItem(props.jobId, item.id, {
      included: included.value,
      ...(item.kind === 'page' && path.value !== item.path ? { path: path.value } : {}),
      ...(choice.value && choice.value !== choiceOf(item) ? { resolution: choice.value } : {}),
    })
    editing.value = null
    emit('decided')
    await load()
  } catch (e) {
    decideError.value = friendlyError(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section>
    <div class="mb-2 flex flex-wrap items-center justify-between gap-3">
      <h3 class="font-semibold">{{ t(withDatabases ? 'migrationItemsWithDatabases' : 'migrationItems') }}</h3>
      <select v-model="filter" class="input w-auto max-w-full" :aria-label="t('migrationShow')" @change="show(0)">
        <option v-for="(item, key) in filters" :key="key" :value="key">{{ t(item.label) }}</option>
      </select>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <div class="card overflow-x-auto" role="region" tabindex="0" :aria-label="t(withDatabases ? 'migrationItemsWithDatabases' : 'migrationItems')">
      <table class="w-full min-w-[640px] text-sm" :aria-busy="loading">
        <thead class="border-b border-[var(--c-border)] text-left text-[var(--c-text-muted)]">
          <tr>
            <th class="p-3 font-medium" scope="col">{{ t('migrationItemTitle') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('path') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('migrationResult') }}</th>
            <th class="p-3 font-medium" scope="col">{{ t('migrationRemarks') }}</th>
            <th v-if="editable" class="p-3 font-medium" scope="col">{{ t('actions') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!items.length"><td class="p-3 text-[var(--c-text-muted)]" :colspan="editable ? 5 : 4">{{ loading ? t('loading') : t('migrationNoItems') }}</td></tr>
          <tr v-for="item in items" :key="item.id" class="border-b border-[var(--c-border)] align-top last:border-0">
            <td class="max-w-64 break-words p-3">
              <a v-if="webAddress(item)" class="quiet-link" :href="webAddress(item)" target="_blank" rel="noopener noreferrer">{{ item.title }}</a>
              <template v-else>{{ item.title }}</template>
              <!-- A database has the title and the path of the page that holds it. -->
              <span v-if="item.kind === 'base'" class="block whitespace-nowrap text-[var(--c-text-muted)]">{{ t('migrationDatabase') }}</span>
            </td>
            <td class="max-w-64 break-words p-3">
              <RouterLink v-if="isInWiki(item)" class="quiet-link" :to="`/${item.path}`">{{ item.path }}</RouterLink>
              <template v-else>{{ item.path }}</template>
            </td>
            <td class="p-3">{{ resultOf(item) }}</td>
            <td class="p-3 text-[var(--c-text-muted)]">
              <p v-for="(remark, index) in remarksOf(item).slice(0, SHORT)" :key="index" class="break-words">{{ remark }}</p>
              <details v-if="remarksOf(item).length > SHORT">
                <summary class="cursor-pointer">{{ t('migrationMoreRemarks', { count: remarksOf(item).length - SHORT }) }}</summary>
                <p v-for="(remark, index) in remarksOf(item).slice(SHORT)" :key="index" class="break-words">{{ remark }}</p>
              </details>
            </td>
            <td v-if="editable" class="p-3">
              <button v-if="canDecide(item)" class="btn-ghost whitespace-nowrap" type="button" :aria-label="t('migrationDecideItem', { name: item.title })" @click="edit(item)">{{ t('migrationDecide') }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="offset > 0 || hasMore" class="mt-2 flex flex-wrap justify-end gap-2">
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="show(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || !hasMore" @click="show(offset + LIMIT)">{{ t('next') }}</button>
    </div>

    <ModalDialog :open="editing !== null" :title="title" panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4" @close="editing = null">
      <form v-if="editing" class="grid gap-4" @submit.prevent="decide">
        <h2 class="break-words text-lg font-semibold">{{ title }}</h2>
        <fieldset v-if="choiceOf(editing) !== null" class="grid gap-2 text-sm" aria-describedby="migration-conflict-hint">
          <legend class="mb-1 font-medium">{{ t('migrationConflictChoice') }}</legend>
          <label class="flex items-start gap-2">
            <input v-model="choice" class="mt-1" type="radio" name="migration-conflict" value="target" />
            <span>{{ t('migrationConflictKeep') }}</span>
          </label>
          <label class="flex items-start gap-2">
            <input v-model="choice" class="mt-1" type="radio" name="migration-conflict" value="source" />
            <span>{{ t('migrationConflictTake') }}</span>
          </label>
          <p id="migration-conflict-hint" class="text-[var(--c-text-muted)]">{{ t('migrationConflictChoiceHint') }}</p>
          <p v-if="editing.path">
            <!-- In another tab, so that what was chosen here stays. -->
            <RouterLink class="quiet-link" :to="`/${editing.path}`" target="_blank">{{ t('migrationConflictOpen') }}</RouterLink>
          </p>
        </fieldset>
        <FormField v-if="editing.kind === 'page'" :label="t('path')" for-id="migration-item-path">
          <input id="migration-item-path" v-model.trim="path" class="input" maxlength="500" required />
        </FormField>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="included" class="mt-1" type="checkbox" />
          <span>{{ t('migrationInclude') }}</span>
        </label>
        <p v-if="editing.reason === 'restricted'" class="text-sm">{{ t('migrationRestrictedHint') }}</p>
        <p v-if="decideError" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ decideError }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button class="btn-ghost" type="button" :disabled="saving" @click="editing = null">{{ t('cancel') }}</button>
          <button class="btn-primary" type="submit" :disabled="saving">{{ t('save') }}</button>
        </div>
      </form>
    </ModalDialog>
  </section>
</template>
