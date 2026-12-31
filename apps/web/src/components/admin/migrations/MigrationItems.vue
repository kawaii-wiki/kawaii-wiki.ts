<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Api, type MigrationItemView } from '@/lib/api'
import type { MigrationItemQuery } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { migrationRemark, migrationResultLabel, isHeldForSpace } from '@/lib/migrations'
import { useDialogs } from '@/composables/useDialogs'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import AdminAsyncState from '../AdminAsyncState.vue'
import MigrationCompare from './MigrationCompare.vue'

const props = defineProps<{
  jobId: string
  /** Changes whenever the items may have changed. */
  version: string
  /** Before the job is applied, someone can still change where a page goes. */
  editable: boolean
  /** Nothing is written yet, so what an update would change can be looked at. */
  planned?: boolean
  /** The pages come from files, whose pictures and originals go with their page. */
  fromFiles?: boolean
  withDatabases?: boolean
  /** The job was told to wait for a decision on every conflict. */
  review: boolean
  /** Pages that differ on both sides. */
  conflicts: number
  /** Everything goes into the space for restricted content, which need not be said of each. */
  allApart?: boolean
}>()
const emit = defineEmits<{ decided: [] }>()
const { t } = useI18n()
const dialogs = useDialogs()

const LIMIT = 50
/** The most that the server gives at once. */
const ALL_AT_ONCE = 200
const SHORT = 2
const filters = {
  all: { label: 'all', query: {} },
  created: { label: 'migrationCreated', query: { action: 'create' } },
  updated: { label: 'migrationUpdated', query: { action: 'update' } },
  conflicts: { label: 'migrationShowConflicts', query: { conflicts: true } },
  issues: { label: 'migrationShowIssues', query: { withIssues: true } },
  idle: { label: 'migrationShowIdle', query: { action: 'none' } },
  failed: { label: 'migrationFailed', query: { state: 'failed' } },
  kept: { label: 'migrationKept', query: { state: 'kept' } },
  pages: { label: 'pages', query: { kind: 'page' } },
  files: { label: 'migrationFiles', query: { kind: 'asset' } },
  databases: { label: 'migrationDatabases', query: { kind: 'base' } },
  unsupported: { label: 'migrationUnsupported', query: { kind: 'other' } },
} as const satisfies Record<string, { label: string; query: MigrationItemQuery }>

const items = ref<MigrationItemView[]>([])
const filter = ref<keyof typeof filters>('all')
const offset = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
const heading = ref<HTMLElement | null>(null)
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

function turn(next: number): void {
  show(next)
  heading.value?.scrollIntoView?.({ block: 'start' })
}

/** For what points here from above, such as a check that waits for decisions. */
function showConflicts(): void {
  filter.value = 'conflicts'
  show(0)
  heading.value?.scrollIntoView?.({ block: 'start' })
  heading.value?.focus({ preventScroll: true })
}
defineExpose({ showConflicts })

const remarksOf = ({ reason, message, issues }: MigrationItemView): string[] => [
  // The result already says that nothing changed.
  ...((reason || message) && reason !== 'unchanged' && !(props.allApart && reason === 'restricted-staging')
    && !(reason === 'restricted' && isHeldForSpace(issues)) ? [migrationRemark({ code: reason, message })] : []),
  ...issues.map(migrationRemark),
]
const webAddress = ({ url }: MigrationItemView): string | undefined => (url && /^https?:\/\//i.test(url) ? url : undefined)
// A database stands on a page, so its path leads there.
// What a newer job left as it was is here as much as what it wrote.
const isInWiki = ({ kind, state, path, result }: MigrationItemView): boolean =>
  (kind === 'page' || kind === 'base') && Boolean(path) && (state === 'applied' || state === 'kept' || result === 'unchanged')
const canDecide = (item: MigrationItemView): boolean => props.editable && item.state === 'staged'
/** A page that is written without a conflict: its text can be read before that. A conflict is compared where it is decided. */
const canCompare = (item: MigrationItemView): boolean => item.kind === 'page' && (props.planned
  ? (item.action === 'update' || item.action === 'create') && choiceOf(item) === null
  // After writing, a conflict that was left as it was.
  : item.reason === 'changed-here' || item.reason === 'path-taken')
const comparingTitle = computed(() => (comparing.value
  ? t(comparing.value.action === 'create' ? 'migrationReadItem' : 'migrationCompareItem', { name: comparing.value.title }) : ''))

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

const comparing = ref<MigrationItemView | null>(null)
const editing = ref<MigrationItemView | null>(null)
const path = ref('')
const included = ref(true)
const choice = ref<Choice>('')
const saving = ref(false)
const decideError = ref<string | null>(null)
/** Saving what is already so would close the dialog as if something had been decided. */
const isChanged = computed(() => {
  const item = editing.value
  return Boolean(item) && (included.value !== item!.included || (item!.kind === 'page' && path.value !== item!.path)
    || (choice.value !== '' && choice.value !== choiceOf(item!)))
})
const title = computed(() => {
  const item = editing.value
  return item ? t(choiceOf(item) === null ? 'migrationDecideItem' : 'migrationCompareItem', { name: item.title }) : ''
})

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

/** How far a decision for all conflicts has come. */
const deciding = ref<{ done: number; total: number } | null>(null)
const decidedAll = ref('')

const conflictsToDecide = async (resolution: 'source' | 'target'): Promise<MigrationItemView[]> => {
  const found: MigrationItemView[] = []
  for (let from = 0; ; from += ALL_AT_ONCE) {
    const batch = await Api.adminMigrationItems(props.jobId, { conflicts: true, limit: ALL_AT_ONCE, offset: from })
    found.push(...batch)
    if (batch.length < ALL_AT_ONCE) break
  }
  // Only what nobody has decided: what was chosen one by one stays as chosen.
  return found.filter((item) => canDecide(item) && choiceOf(item) === '' && resolution !== choiceOf(item))
}

async function decideAll(resolution: 'source' | 'target'): Promise<void> {
  error.value = null
  decidedAll.value = ''
  try {
    const open = await conflictsToDecide(resolution)
    if (!open.length) {
      decidedAll.value = t('migrationDecideAllNone')
      return
    }
    const confirmLabel = t(resolution === 'source' ? 'migrationDecideAllTake' : 'migrationDecideAllKeep')
    const message = t(resolution === 'source' ? 'migrationDecideAllTakeConfirm' : 'migrationDecideAllKeepConfirm', { count: open.length })
    if (!await dialogs.confirm({ message, confirmLabel, danger: resolution === 'source' })) return
    deciding.value = { done: 0, total: open.length }
    for (const item of open) {
      await Api.adminDecideMigrationItem(props.jobId, item.id, { resolution })
      deciding.value.done += 1
    }
    decidedAll.value = t('migrationDecidedAll', { count: open.length })
  } catch (e) {
    error.value = friendlyError(e)
  } finally {
    const changed = deciding.value !== null
    deciding.value = null
    if (changed) {
      emit('decided')
      await load()
    }
  }
}
</script>

<template>
  <section class="grid grid-cols-1 gap-2" aria-labelledby="migration-items-heading">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h3 id="migration-items-heading" ref="heading" class="scroll-mt-20 font-semibold outline-none" tabindex="-1">
        {{ t(withDatabases ? 'migrationItemsWithDatabases' : 'migrationItems') }}
      </h3>
      <select v-model="filter" class="input w-auto max-w-full" :aria-label="t('migrationShow')" @change="show(0)">
        <option v-for="(item, key) in filters" :key="key" :value="key">{{ t(item.label) }}</option>
      </select>
    </div>
    <div v-if="editable && conflicts > 0" class="flex flex-wrap items-center gap-2">
      <button class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="deciding !== null" @click="decideAll('source')">{{ t('migrationDecideAllTake') }}</button>
      <button v-if="review" class="btn-ghost border border-[var(--c-border)]" type="button" :disabled="deciding !== null" @click="decideAll('target')">{{ t('migrationDecideAllKeep') }}</button>
      <p v-if="deciding" class="text-sm" role="status">{{ t('migrationProgress', deciding) }}</p>
      <p v-else-if="decidedAll" class="text-sm" role="status">{{ decidedAll }}</p>
    </div>
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <p v-if="!items.length" class="text-sm text-[var(--c-text-muted)]">{{ loading ? t('loading') : t('migrationNoItems') }}</p>
    <ul v-else class="card divide-y divide-[var(--c-border)] text-sm" :aria-label="t(withDatabases ? 'migrationItemsWithDatabases' : 'migrationItems')" :aria-busy="loading">
      <li v-for="item in items" :key="item.id" class="grid gap-x-4 gap-y-1 p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div class="min-w-0">
          <p class="break-words">
            <RouterLink v-if="isInWiki(item)" class="quiet-link font-medium" :to="`/${item.path}`">{{ item.title }}</RouterLink>
            <span v-else class="font-medium">{{ item.title }}</span>
            <!-- A database has the title and the path of the page that holds it. -->
            <span v-if="item.kind === 'base'" class="text-[var(--c-text-muted)]"> {{ t('migrationDatabaseNote') }}</span>
            <span> — {{ resultOf(item) }}</span>
          </p>
          <p v-if="item.path" class="break-all text-[var(--c-text-muted)]">{{ item.path }}</p>
          <p v-for="(remark, index) in remarksOf(item).slice(0, SHORT)" :key="index" class="break-words text-[var(--c-text-muted)]">{{ remark }}</p>
          <details v-if="remarksOf(item).length > SHORT" class="text-[var(--c-text-muted)]">
            <summary class="cursor-pointer">{{ t('migrationMoreRemarks', { count: remarksOf(item).length - SHORT }) }}</summary>
            <p v-for="(remark, index) in remarksOf(item).slice(SHORT)" :key="index" class="break-words">{{ remark }}</p>
          </details>
        </div>
        <div class="flex flex-wrap items-start gap-x-3 gap-y-1 sm:justify-end">
          <button
            v-if="canCompare(item)" class="quiet-link whitespace-nowrap" type="button"
            :aria-label="t(item.action === 'create' ? 'migrationReadItem' : 'migrationCompareItem', { name: item.title })" @click="comparing = item"
          >{{ t(item.action === 'create' ? 'migrationRead' : 'migrationCompare') }}</button>
          <a v-if="webAddress(item)" class="quiet-link whitespace-nowrap" :href="webAddress(item)" target="_blank" rel="noopener noreferrer" :aria-label="t('migrationOpenSourceOf', { name: item.title })">{{ t('migrationOpenSource') }}</a>
          <button
            v-if="canDecide(item)" class="btn-ghost whitespace-nowrap border border-[var(--c-border)]" type="button"
            :aria-label="t(choiceOf(item) !== null ? 'migrationCompareItem' : item.kind === 'page' ? 'migrationDecideItem' : 'migrationDecideFileItem', { name: item.title })" @click="edit(item)"
          >{{ t(choiceOf(item) !== null ? 'migrationCompareDecide' : item.kind === 'page' ? 'migrationDecide' : 'migrationDecideFile') }}</button>
        </div>
      </li>
    </ul>
    <div v-if="offset > 0 || hasMore" class="flex flex-wrap items-center justify-end gap-2">
      <p v-if="items.length" class="mr-auto text-sm text-[var(--c-text-muted)]">{{ t('migrationItemsRange', { from: offset + 1, to: offset + items.length }) }}</p>
      <button class="btn-ghost" type="button" :disabled="loading || offset === 0" @click="turn(offset - LIMIT)">{{ t('previous') }}</button>
      <button class="btn-ghost" type="button" :disabled="loading || !hasMore" @click="turn(offset + LIMIT)">{{ t('next') }}</button>
    </div>

    <ModalDialog :open="comparing !== null" :title="comparingTitle" panel-class="card max-h-full w-full max-w-3xl overflow-y-auto p-4" @close="comparing = null">
      <div v-if="comparing" class="grid grid-cols-1 gap-4">
        <h2 class="break-words text-lg font-semibold">{{ comparingTitle }}</h2>
        <MigrationCompare :job-id="jobId" :item-id="comparing.id" />
        <div class="flex justify-end">
          <button class="btn-ghost" type="button" @click="comparing = null">{{ t('close') }}</button>
        </div>
      </div>
    </ModalDialog>

    <ModalDialog :open="editing !== null" :title="title" :panel-class="`card max-h-full w-full overflow-y-auto p-4 ${editing && choiceOf(editing) !== null ? 'max-w-3xl' : 'max-w-lg'}`" @close="editing = null">
      <form v-if="editing" class="grid grid-cols-1 gap-4" @submit.prevent="decide">
        <h2 class="break-words text-lg font-semibold">{{ title }}</h2>
        <template v-if="choiceOf(editing) !== null">
          <MigrationCompare :job-id="jobId" :item-id="editing.id" />
          <fieldset class="grid gap-2 text-sm" aria-describedby="migration-conflict-hint">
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
        </template>
        <FormField v-if="editing.kind === 'page'" :label="t('path')" for-id="migration-item-path" :hint="t(fromFiles ? 'migrationItemWithFiles' : 'migrationItemAlone')">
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
          <button class="btn-primary" type="submit" :disabled="saving || !isChanged">{{ t('save') }}</button>
        </div>
      </form>
    </ModalDialog>
  </section>
</template>
