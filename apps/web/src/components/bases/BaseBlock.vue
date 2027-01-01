<script setup lang="ts">
/** A Base on a page: its views, the settings of the view that is shown, and the rows. */
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { type BaseProperty, type ViewConfig, type ViewType, VIEW_TYPES, isActionType, isDateProperty, isEditableType, isGroupable, queryable } from '@kawaii-wiki/core'
import { Api, type BaseRowView, type BaseView } from '@/lib/api'
import { useBase } from '@/composables/useBase'
import { useCopyUrl } from '@/composables/useCopyUrl'
import { useDialogs } from '@/composables/useDialogs'
import { useAuth } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import { type SaveValue, canGroupBoard, groupText, orderedColumns, valueAfterMove, viewLink } from '@/lib/bases'
import { doneProperties, sprintProperties } from '@/lib/carryOver'
import { nestRows, storingRole, viewTypeLabels } from '@/lib/baseLayouts'
import { useI18n } from '@/lib/i18n'
import AnchoredPanel from '@/components/AnchoredPanel.vue'
import AppIcon from '@/components/AppIcon.vue'
import FormField from '@/components/FormField.vue'
import Skeleton from '@/components/Skeleton.vue'
import BaseBoard from './BaseBoard.vue'
import BaseCalendar from './BaseCalendar.vue'
import BaseAutomationsDialog from './BaseAutomationsDialog.vue'
import BaseCards from './BaseCards.vue'
import BaseChart from './BaseChart.vue'
import BaseExportDialog from './BaseExportDialog.vue'
import BaseNotionDialog from './BaseNotionDialog.vue'
import BaseFormView from './BaseFormView.vue'
import BaseImportDialog from './BaseImportDialog.vue'
import BaseAccessDialog from './BaseAccessDialog.vue'
import BasePropertyDialog from './BasePropertyDialog.vue'
import BaseRowPanel from './BaseRowPanel.vue'
import BaseCarryOverDialog from './BaseCarryOverDialog.vue'
import BaseCarryOverNotice from './BaseCarryOverNotice.vue'
import BaseTable from './BaseTable.vue'
import BaseTemplatesDialog from './BaseTemplatesDialog.vue'
import BaseTimeline from './BaseTimeline.vue'
import BaseToolbar from './BaseToolbar.vue'
import BaseValueInput from './BaseValueInput.vue'
import { syncedImpactLine, withImpact } from '@/lib/syncedImpact'

const props = defineProps<{
  base?: string
  view?: string
  /** Settings from the address, for the view above. */
  settings?: ViewConfig | null
  /** The page this stands on. */
  page: string
  /** The address leads here, so it is scrolled into sight. */
  linked?: boolean
}>()
const emit = defineEmits<{ removed: [] }>()
const { t } = useI18n()
const dialogs = useDialogs()
const auth = useAuth()
const toast = useToast()
const copyUrl = useCopyUrl()
const router = useRouter()

const state = useBase(() => ({ base: props.base, view: props.view, settings: props.settings }))
const { base, view, canEditView } = state
const embedded = computed(() => Boolean(view.value?.embedded))
const locked = computed(() => Boolean(base.value?.locked))
/** A locked Base keeps its properties and the views that everybody shares. A view on a page stays open. */
const canEditSchema = computed(() => canEditView.value && !locked.value)
const canKeepView = computed(() => canEditView.value && (!locked.value || embedded.value))
const root = ref<HTMLElement | null>(null)
watch(() => state.loading.value, async (loading) => {
  if (loading || !props.linked) return
  await nextTick()
  root.value?.scrollIntoView({ block: 'start' })
})

// ── The menus: one at a time, next to the control that opened it ─────────────
type Menu = { readonly kind: 'base' | 'view' | 'newView' | 'bulk'; readonly anchor: HTMLElement } | { readonly kind: 'row'; readonly anchor: HTMLElement; readonly row: BaseRowView }
const menu = ref<Menu | null>(null)
const toggleMenu = (kind: 'base' | 'view' | 'newView' | 'bulk', event: MouseEvent): void => {
  menu.value = menu.value?.kind === kind ? null : { kind, anchor: event.currentTarget as HTMLElement }
}
const closeMenu = (): void => { menu.value = null }

/** The properties that a layout is built from. An empty list: it cannot be used with this Base. */
const propertiesFor = (type: ViewType): readonly BaseProperty[] => {
  const all = base.value?.properties ?? []
  if (type === 'board') return all.filter((property) => canGroupBoard(property.type))
  if (type === 'calendar' || type === 'timeline') return all.filter(isDateProperty)
  if (type === 'chart') return all.filter((property) => isGroupable(queryable(property).type))
  return type === 'gallery' ? all.filter((property) => property.type === 'file') : []
}
const needsProperty = (type: ViewType): boolean => type === 'board' || type === 'calendar' || type === 'timeline' || type === 'chart'
const usable = (type: ViewType): boolean => !needsProperty(type) || propertiesFor(type).length > 0
const newView = ref<{ name: string; type: ViewType; property: string }>({ name: '', type: 'table', property: '' })
const chooseType = (type: ViewType): void => {
  const choices = propertiesFor(type)
  const preferred = choices.find((property) => property.type === (type === 'board' || type === 'chart' ? 'status' : 'date'))
  newView.value = { ...newView.value, type, property: (preferred ?? choices[0])?.id ?? '' }
}
const propertyLabel = computed(() => {
  const { type } = newView.value
  return t(type === 'calendar' || type === 'timeline' ? 'baseDateProperty' : type === 'gallery' ? 'baseCover' : 'baseGroupBy')
})
const openNewView = (event: MouseEvent): void => {
  newView.value = { name: '', type: 'table', property: '' }
  toggleMenu('newView', event)
}
const addView = async (): Promise<void> => {
  const { name, type, property } = newView.value
  closeMenu()
  const config: ViewConfig = !property ? {}
    : type === 'board' || type === 'chart' ? { groupBy: [property] }
    : type === 'gallery' ? { cover: property }
    : { date: property }
  await state.addView({ name: name.trim() || t(viewTypeLabels[type]), type, config })
}
const renameView = async (target: BaseView): Promise<void> => {
  closeMenu()
  const name = await dialogs.prompt({ message: t('baseRenameView'), inputLabel: t('name'), defaultValue: target.name, required: true, confirmLabel: t('save') })
  if (name?.trim()) await state.renameView(target, name.trim())
}
const removeView = async (target: BaseView): Promise<void> => {
  closeMenu()
  if (await dialogs.confirm({ message: t('baseDeleteViewConfirm', { name: target.name }), danger: true, confirmLabel: t('baseDeleteView') })) await state.removeView(target)
}
const copyLink = async (): Promise<void> => {
  closeMenu()
  if (!base.value || !view.value) return
  await copyUrl(new URL(viewLink(embedded.value ? props.page : base.value.page.path, view.value, state.draft.value), location.origin).href, t('linkCopied'))
}
const saveAsNew = async (): Promise<void> => {
  if (!view.value) return
  const name = await dialogs.prompt({ message: t('baseNameNewView'), inputLabel: t('name'), defaultValue: view.value.name, required: true, confirmLabel: t('baseSaveAsView') })
  if (name?.trim()) await state.addView({ name: name.trim(), type: view.value.type, config: state.config.value })
}

const renameBase = async (): Promise<void> => {
  closeMenu()
  const current = base.value
  if (!current) return
  const name = await dialogs.prompt({ message: t('baseRename'), inputLabel: t('name'), defaultValue: current.name, required: true, confirmLabel: t('save') })
  if (!name?.trim()) return
  const next = await state.attempt(() => Api.bases.update(current.id, { name: name.trim() }))
  if (next) await state.acceptBase(next)
}
const setArchived = async (archived: boolean): Promise<void> => {
  closeMenu()
  const current = base.value
  if (!current) return
  const next = await state.attempt(() => Api.bases.update(current.id, { lifecycle: archived ? 'archived' : 'active' }))
  if (next) await state.acceptBase(next)
}
const removeBase = async (): Promise<void> => {
  closeMenu()
  const current = base.value
  if (!current || !await dialogs.confirm({ message: t('baseDeleteConfirm', { name: current.name }), danger: true, confirmLabel: t('baseDelete') })) return
  if (await state.attempt(() => Api.bases.remove(current.id))) emit('removed')
}

// ── CSV ──────────────────────────────────────────────────────────────────────
const transfer = ref<'import' | 'export' | 'notion' | null>(null)
const openTransfer = (kind: 'import' | 'export' | 'notion'): void => {
  closeMenu()
  transfer.value = kind
}
// What a CSV file can hold: a button has no value.
const shownProperties = computed(() => orderedColumns(base.value?.properties ?? [], state.config.value)
  .filter(({ hidden, property }) => !hidden && !isActionType(property.type)).map(({ property }) => property))
const selection = computed(() => ({
  filter: state.config.value.filter ?? null, sorts: state.config.value.sorts ?? [], search: state.search.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
}))

// ── Properties ───────────────────────────────────────────────────────────────
const propertyDialog = ref<{ property: BaseProperty | null } | null>(null)
/** The property whose audience is being looked at. */
const audienceOf = ref<BaseProperty | null>(null)
const showAudience = (property: BaseProperty): void => { propertyDialog.value = null; audienceOf.value = property }
const removeProperty = async (property: BaseProperty): Promise<void> => {
  const current = base.value
  if (!current || !await dialogs.confirm({ message: t('baseDeletePropertyConfirm', { name: property.name }), danger: true, confirmLabel: t('baseDeleteProperty') })) return
  const next = await state.attempt(() => Api.bases.removeProperty(current.id, property.id, current.schemaVersion))
  if (next) await state.acceptBase(next)
}

// ── Rows ─────────────────────────────────────────────────────────────────────
const openRow = ref<string | null>(null)
const selected = ref<ReadonlySet<string>>(new Set())
const select = (ids: readonly string[], on: boolean): void => {
  const next = new Set(selected.value)
  for (const id of ids) {
    if (on) next.add(id)
    else next.delete(id)
  }
  selected.value = next
}
const selectedRows = computed(() => state.rows.value.filter(({ id }) => selected.value.has(id)))
const boardProperty = computed(() => view.value?.type === 'board' ? base.value?.properties.find(({ id }) => id === state.config.value.groupBy?.[0]) : undefined)
const parent = computed(() => base.value ? storingRole(base.value.properties, 'subitems') : undefined)
/** Rows that stand below a parent are not moved up or down one by one. */
const nested = computed(() => ['table', 'list'].includes(view.value?.type ?? '') && nestRows(state.rows.value, parent.value?.id).some(({ depth }) => depth > 0))
const addSubItem = async (row: BaseRowView): Promise<void> => {
  const property = parent.value
  closeMenu()
  if (!property) return
  const title = await dialogs.prompt({ message: t('baseAddSubItemTo', { title: row.title }), inputLabel: t('baseTitle'), required: true, confirmLabel: t('baseAddSubItem') })
  if (title?.trim()) await state.addRow(title.trim(), { [property.id]: [row.id] })
}

// ── Lock, templates and tasks ────────────────────────────────────────────────
const templatesOpen = ref(false)
const carryOverOpen = ref(false)
/** A Base can end a sprint when something tells the sprint of a row, and something whether it is finished. */
const canCarryOver = computed(() => Boolean(base.value) && sprintProperties(base.value!.properties).length > 0 && doneProperties(base.value!.properties).length > 0)
const carryRunning = computed(() => ['carrying', 'undoing'].includes(state.carryOver.current.value?.phase ?? ''))
const automationsOpen = ref(false)
const addedFromTemplate = (rowId: string): void => {
  templatesOpen.value = false
  if (state.findRow(rowId)) openRow.value = rowId
}
const setLocked = async (lock: boolean): Promise<void> => {
  closeMenu()
  const current = base.value
  if (!current) return
  const next = await state.attempt(() => Api.bases.update(current.id, { locked: lock }))
  if (next) await state.acceptBase(next)
}
const missingRoles = computed(() => (['subitems', 'dependencies'] as const).filter((role) => base.value && !storingRole(base.value.properties, role)))
/** Gives the Base what tasks need: a parent for each row, and what each row waits for. */
const setUpTasks = async (): Promise<void> => {
  const roles = missingRoles.value
  closeMenu()
  for (const role of roles) {
    const current = base.value
    if (!current) return
    const [name, inverseName] = role === 'subitems' ? [t('baseParentItem'), t('baseSubItems')] : [t('baseBlockedBy'), t('baseBlocking')]
    const added = await state.attempt(() => Api.bases.addProperty(current.id, {
      name, type: 'relation', config: { relation: { base: current.id, twoWay: true, inverseName, role } }, expectedVersion: current.schemaVersion,
    }))
    if (!added) return
    await state.acceptBase(added.base)
  }
}

const boardGroups = computed(() => boardProperty.value ? (state.answer.value?.groups ?? []).map(({ key }) => key) : [])
const groupOf = (row: BaseRowView): string | null => state.answer.value?.groups?.find(({ rows }) => rows.some(({ id }) => id === row.id))?.key ?? null
const moveToGroup = async (row: BaseRowView, to: string | null): Promise<void> => {
  const property = boardProperty.value
  closeMenu()
  if (!property) return
  // The row as it was when the menu was opened: a change since then is refused, not written over.
  const seen = row.values[property.id] ?? null
  const value = valueAfterMove(property, seen, groupOf(row), to)
  if (value !== undefined) await state.setValues(row.id, { [property.id]: value }, undefined, { expected: { [property.id]: seen } })
}
const canOrder = computed(() => canEditView.value && !state.config.value.sorts?.length && !state.config.value.groupBy?.length && !state.search.value && !nested.value)
const placeOf = (row: BaseRowView): number => state.rows.value.findIndex(({ id }) => id === row.id)
const moveBy = async (row: BaseRowView, by: 1 | -1): Promise<void> => {
  const order = state.rows.value.map(({ id }) => id).filter((id) => id !== row.id)
  const index = placeOf(row) + by
  closeMenu()
  // Up is in front of the row above, which need not be the first of all when a filter hides rows.
  await state.moveRow(row.id, by < 0 ? { before: order[index]! } : order[index - 1]!)
}
const release = async (row: BaseRowView): Promise<void> => {
  closeMenu()
  if (await dialogs.confirm({ message: t('baseReleaseConfirm', { title: row.title }), confirmLabel: t('baseRelease') })) await state.releaseRow(row.id)
}
const trash = async (rows: readonly BaseRowView[]): Promise<void> => {
  closeMenu()
  const question = rows.length === 1 ? t('deletePageConfirm', { title: rows[0]!.title, path: rows[0]!.path }) : t('baseTrashRowsConfirm', { count: rows.length })
  const message = withImpact(question, await syncedImpactLine(rows.map(({ path }) => path), 'syncedImpactGone'))
  if (!await dialogs.confirm({ title: t('moveToTrash'), message, danger: true, confirmLabel: t('moveToTrash') })) return
  for (const row of rows) if (!await state.trashRow(row)) return
  selected.value = new Set()
}

const bulkProperty = ref('')
const bulkChoices = computed(() => base.value?.properties.filter(({ type }) => isEditableType(type) || type === 'relation') ?? [])
const bulkTarget = computed(() => bulkChoices.value.find(({ id }) => id === bulkProperty.value))
const editableSelected = computed(() => selectedRows.value.filter(({ canEdit }) => canEdit))
/** The changes to selected rows that are not finished. */
const saving = ref(0)
let queue: Promise<unknown> = Promise.resolve()
let choices = 0
/** For each cell, which choice was made for it last. */
const latestChoice = new Map<string, number>()

/** Sets a property on the rows that are selected now, one after the other. A later choice for a cell takes over. */
const setForSelected = (property: BaseProperty): SaveValue => (value, _, names) => {
  const ids = editableSelected.value.map(({ id }) => id)
  const mine = ++choices
  const isLatest = (id: string): boolean => latestChoice.get(`${id}:${property.id}`) === mine
  for (const id of ids) latestChoice.set(`${id}:${property.id}`, mine)
  saving.value += 1
  const run = queue.then(async () => {
    let done = 0
    let reason: string | null = null
    for (const id of ids) {
      if (!isLatest(id)) continue
      if (!await state.setValues(id, { [property.id]: value }, names, { onError: (why) => { reason = why } })) break
      done += 1
    }
    saving.value -= 1
    if (!ids.length || ids.some(isLatest)) toast.success(t('baseChangedRows', { count: done }))
    return reason
  })
  queue = run
  return run
}
const clearSelected = (): void => {
  const property = bulkTarget.value
  closeMenu()
  if (property) void setForSelected(property)(null, null)
}
const bulkInput = ref<InstanceType<typeof BaseValueInput> | null>(null)
const closeBulk = async (reason: string): Promise<void> => {
  const shown = menu.value
  if (reason !== 'escape' && bulkInput.value && !await bulkInput.value.commit()) return
  // While the rows were saved, another menu may have been opened.
  if (menu.value === shown) closeMenu()
}
const goTo = (path: string): void => { void router.push(`/${path}`) }
</script>

<template>
  <section ref="root" class="base-block not-prose grid grid-cols-1 min-w-0 scroll-mt-20 gap-2 text-sm" :aria-label="base?.name ?? t('baseName')">
    <Skeleton v-if="state.loading.value && !base" :label="t('loading')" :lines="4" />
    <p v-else-if="state.missing.value" class="rounded-md border border-[var(--c-border)] p-3 text-[var(--c-text-muted)]">{{ t('baseMissing') }}</p>
    <div v-else-if="state.error.value && !state.answer.value" class="rounded-md border border-[var(--c-border)] p-3">
      <p role="alert">{{ state.error.value }}</p>
      <button class="btn-ghost mt-2" type="button" @click="state.reload()">{{ t('retry') }}</button>
    </div>
    <template v-else-if="base && view">
      <header class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="min-w-0 text-xl font-semibold">
          <RouterLink v-if="base.page.path !== page" class="quiet-link" :to="`/${base.page.path}`">{{ base.name }}</RouterLink>
          <template v-else>{{ base.name }}</template>
          <span v-if="embedded" class="font-normal text-[var(--c-text-muted)]"> / {{ view.name }}</span>
        </h2>
        <button class="btn-ghost" type="button" aria-haspopup="dialog" :aria-expanded="menu?.kind === 'base'" :aria-label="t('moreActionsFor', { name: base.name })" @click="toggleMenu('base', $event)"><AppIcon name="more" :size="16" /></button>
      </header>
      <p v-if="base.lifecycle === 'archived'" class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-3 py-2">{{ t('baseArchivedNotice') }}</p>

      <nav v-if="!embedded && (base.views.length > 1 || canEditView)" class="flex flex-wrap items-center gap-1 border-b border-[var(--c-border)]" :aria-label="t('baseViews')">
        <template v-for="item in base.views" :key="item.id">
          <button
            class="base-tab" type="button" :aria-current="item.id === view.id ? 'true' : undefined"
            :aria-haspopup="item.id === view.id ? 'dialog' : undefined" :aria-expanded="item.id === view.id ? menu?.kind === 'view' : undefined"
            @click="item.id === view.id ? toggleMenu('view', $event) : state.showView(item)"
          >{{ item.name }}<AppIcon v-if="item.id === view.id" name="chevron-down" :size="14" /></button>
        </template>
        <button v-if="canEditSchema" class="btn-ghost gap-1" type="button" aria-haspopup="dialog" :aria-expanded="menu?.kind === 'newView'" @click="openNewView"><AppIcon name="plus" :size="14" />{{ t('baseAddView') }}</button>
      </nav>

      <p v-if="locked && canEditView" class="rounded-md border border-[var(--c-border)] bg-[var(--c-surface-muted)] px-3 py-2">{{ t('baseLockedNotice') }}</p>
      <BaseToolbar v-if="view.type !== 'form'" :state="state" @add-property="propertyDialog = { property: null }" />
      <div v-if="state.dirty.value" class="flex flex-wrap items-center gap-2 rounded-md bg-[var(--c-surface-muted)] px-3 py-1.5" role="status">
        <span class="mr-auto">{{ canKeepView ? t('baseUnsavedView') : t('baseUnsavedViewReader') }}</span>
        <button class="btn-ghost" type="button" @click="state.discardConfig()">{{ t('baseResetView') }}</button>
        <button v-if="canEditSchema && !embedded" class="btn-ghost" type="button" @click="saveAsNew">{{ t('baseSaveAsView') }}</button>
        <button v-if="canKeepView" class="btn-primary" type="button" @click="state.saveView()">{{ t('baseSaveView') }}</button>
      </div>
      <div v-if="selectedRows.length" class="flex flex-wrap items-center gap-2 rounded-md bg-[var(--c-surface-muted)] px-3 py-1.5" role="status">
        <span class="mr-auto">{{ t('baseSelectedRows', { count: selectedRows.length }) }}</span>
        <button v-if="bulkChoices.length" class="btn-ghost" type="button" aria-haspopup="dialog" :aria-expanded="menu?.kind === 'bulk'" :disabled="saving > 0" @click="bulkProperty = bulkProperty || bulkChoices[0]!.id; toggleMenu('bulk', $event)">{{ t('baseSetProperty') }}</button>
        <button class="btn-danger" type="button" @click="trash(selectedRows)">{{ t('moveToTrash') }}</button>
        <button class="btn-ghost" type="button" @click="selected = new Set()">{{ t('baseClearSelection') }}</button>
      </div>
      <p v-if="state.error.value" class="text-red-700 dark:text-red-400" role="alert">{{ state.error.value }}</p>
      <BaseCarryOverNotice :state="state" />
      <p v-if="view.partial" class="text-sm text-amber-800 dark:text-amber-200" role="status">{{ t('baseViewPartial') }}</p>

      <BaseFormView v-if="view.type === 'form'" :key="view.id" :state="state" :editable="canEditSchema" />
      <Skeleton v-else-if="!state.answer.value" :label="t('loading')" :lines="4" />
      <BaseBoard v-else-if="view.type === 'board'" :state="state" @open="openRow = $event.id" @row-menu="(row, anchor) => menu = { kind: 'row', row, anchor }" />
      <BaseCards
        v-else-if="view.type === 'list' || view.type === 'gallery'" :state="state" :layout="view.type" @open="openRow = $event.id" @row-menu="(row, anchor) => menu = { kind: 'row', row, anchor }"
      />
      <BaseCalendar v-else-if="view.type === 'calendar'" :state="state" @open="openRow = $event.id" />
      <BaseTimeline v-else-if="view.type === 'timeline'" :state="state" @open="openRow = $event.id" />
      <BaseChart v-else-if="view.type === 'chart'" :state="state" />
      <BaseTable
        v-else :state="state" :selected="selected" @select="select" @open="openRow = $event.id" @row-menu="(row, anchor) => menu = { kind: 'row', row, anchor }"
        @add-property="propertyDialog = { property: null }" @edit-property="propertyDialog = { property: $event }" @access="showAudience" @remove-property="removeProperty"
      />

      <BaseRowPanel :state="state" :row-id="openRow" @close="openRow = null" />
      <BaseCarryOverDialog v-if="carryOverOpen" :state="state" @close="carryOverOpen = false" />
      <BaseTemplatesDialog :open="templatesOpen" :state="state" @close="templatesOpen = false" @added="addedFromTemplate" />
      <BaseAutomationsDialog :open="automationsOpen" :base="base" :references="state.references.value" @close="automationsOpen = false" />
      <BasePropertyDialog
        :open="Boolean(propertyDialog)" :base="base" :property="propertyDialog?.property ?? null" :references="state.references.value"
        @close="propertyDialog = null" @changed="(next) => { propertyDialog = null; void state.acceptBase(next) }" @stale="state.reload()" @access="showAudience"
      />
      <BaseAccessDialog
        :open="Boolean(audienceOf)" :base="base" :property="audienceOf"
        @close="audienceOf = null" @changed="(next) => { audienceOf = null; void state.acceptBase(next) }" @stale="state.reload()"
      />

      <BaseExportDialog :open="transfer === 'export'" :base="base" :properties="shownProperties" :selection="selection" @close="transfer = null" />
      <BaseImportDialog :open="transfer === 'import'" :base="base" @close="transfer = null" @changed="state.acceptBase($event)" />
      <BaseNotionDialog v-if="auth.isAdmin" :open="transfer === 'notion'" :base="base" @close="transfer = null" />

      <AnchoredPanel v-if="menu?.kind === 'base'" :anchor="menu.anchor" :label="base.name" panel-class="w-64" @close="closeMenu">
        <button class="menu-item" type="button" @click="copyLink">{{ t('baseCopyViewLink') }}</button>
        <button class="menu-item" type="button" @click="openTransfer('export')">{{ t('baseExport') }}</button>
        <button v-if="auth.isAdmin" class="menu-item" type="button" @click="openTransfer('notion')">{{ t('baseNotionSend') }}…</button>
        <template v-if="canEditView">
          <button v-if="base.canEdit" class="menu-item" type="button" @click="openTransfer('import')">{{ t('baseImport') }}</button>
          <button class="menu-item" type="button" @click="closeMenu(); templatesOpen = true">{{ t('baseTemplates') }}</button>
          <button v-if="canCarryOver" class="menu-item" type="button" :disabled="carryRunning" @click="closeMenu(); carryOverOpen = true">{{ t('baseCarryOver') }}…</button>
          <button v-if="base.canEdit" class="menu-item" type="button" @click="closeMenu(); automationsOpen = true">{{ t('baseAutomations') }}</button>
          <button v-if="!locked && missingRoles.length" class="menu-item" type="button" @click="setUpTasks">{{ t('baseSetUpTasks') }}</button>
          <button v-if="embedded" class="menu-item" type="button" @click="renameView(view!)">{{ t('baseRenameView') }}</button>
          <button v-if="!locked" class="menu-item" type="button" @click="renameBase">{{ t('baseRename') }}</button>
          <button class="menu-item" type="button" @click="setLocked(!locked)">{{ locked ? t('baseUnlock') : t('baseLock') }}</button>
          <button class="menu-item" type="button" @click="setArchived(true)">{{ t('baseArchive') }}</button>
          <button v-if="!embedded && !locked" class="menu-item text-red-700 dark:text-red-400" type="button" @click="removeBase">{{ t('baseDelete') }}</button>
        </template>
        <button v-else-if="base.lifecycle === 'archived'" class="menu-item" type="button" @click="setArchived(false)">{{ t('baseUnarchive') }}</button>
      </AnchoredPanel>
      <AnchoredPanel v-else-if="menu?.kind === 'view'" :anchor="menu.anchor" :label="view.name" panel-class="w-64" @close="closeMenu">
        <button class="menu-item" type="button" @click="copyLink">{{ t('baseCopyViewLink') }}</button>
        <template v-if="canEditSchema">
          <button class="menu-item" type="button" @click="renameView(view!)">{{ t('baseRenameView') }}</button>
          <button class="menu-item" type="button" @click="closeMenu(); saveAsNew()">{{ t('baseDuplicateView') }}</button>
          <button v-if="base.views.length > 1" class="menu-item text-red-700 dark:text-red-400" type="button" @click="removeView(view!)">{{ t('baseDeleteView') }}</button>
        </template>
      </AnchoredPanel>
      <AnchoredPanel v-else-if="menu?.kind === 'newView'" :anchor="menu.anchor" :label="t('baseAddView')" @close="closeMenu">
        <form class="grid gap-3 p-1" @submit.prevent="addView">
          <FormField :label="t('name')" for-id="base-view-name"><input id="base-view-name" v-model="newView.name" class="input" maxlength="100" :placeholder="t(viewTypeLabels[newView.type])" /></FormField>
          <FormField :label="t('baseViewType')" for-id="base-view-type">
            <select id="base-view-type" class="input" :value="newView.type" @change="chooseType(($event.target as HTMLSelectElement).value as ViewType)">
              <option v-for="type in VIEW_TYPES" :key="type" :value="type" :disabled="!usable(type)">{{ t(viewTypeLabels[type]) }}</option>
            </select>
          </FormField>
          <FormField v-if="propertiesFor(newView.type).length" :label="propertyLabel" for-id="base-view-property">
            <select id="base-view-property" v-model="newView.property" class="input">
              <option v-if="!needsProperty(newView.type)" value="">{{ t('baseNoCover') }}</option>
              <option v-for="property in propertiesFor(newView.type)" :key="property.id" :value="property.id">{{ property.name }}</option>
            </select>
          </FormField>
          <p v-if="!usable('board')" class="text-[var(--c-text-muted)]">{{ t('baseBoardNeedsGroup') }}</p>
          <p v-if="!usable('calendar')" class="text-[var(--c-text-muted)]">{{ t('baseNeedsDate') }}</p>
          <button class="btn-primary justify-self-end" type="submit">{{ t('baseAddView') }}</button>
        </form>
      </AnchoredPanel>
      <AnchoredPanel v-else-if="menu?.kind === 'bulk'" :anchor="menu.anchor" :label="t('baseSetProperty')" @close="closeBulk">
        <div class="grid gap-3 p-1">
          <FormField :label="t('baseProperty')" for-id="base-bulk-property">
            <select id="base-bulk-property" v-model="bulkProperty" class="input"><option v-for="property in bulkChoices" :key="property.id" :value="property.id">{{ property.name }}</option></select>
          </FormField>
          <label v-if="bulkTarget?.type === 'checkbox'" class="flex items-center gap-2"><input type="checkbox" @change="setForSelected(bulkTarget!)(($event.target as HTMLInputElement).checked || null, null)" />{{ t('baseChecked') }}</label>
          <BaseValueInput
            v-else-if="bulkTarget" ref="bulkInput" :key="bulkTarget.id" bulk :base-id="base.id" :property="bulkTarget" :value="null" :references="state.references.value" :path="base.page.path"
            :save="setForSelected(bulkTarget)" @close="closeMenu"
          />
          <button v-if="bulkTarget" class="btn-ghost justify-self-start" type="button" @click="clearSelected">{{ t('baseClearInSelected', { count: editableSelected.length }) }}</button>
        </div>
      </AnchoredPanel>
      <AnchoredPanel v-else-if="menu?.kind === 'row'" :key="menu.row.id" :anchor="menu.anchor" :label="menu.row.title" panel-class="w-64" @close="closeMenu">
        <button class="menu-item" type="button" @click="goTo(menu.row.path)">{{ t('baseOpenPage') }}</button>
        <template v-if="menu.row.canEdit && canEditView">
          <template v-if="canOrder">
            <button class="menu-item" type="button" :disabled="placeOf(menu.row) === 0" @click="moveBy(menu.row, -1)">{{ t('baseMoveRowUp') }}</button>
            <button class="menu-item" type="button" :disabled="placeOf(menu.row) === state.rows.value.length - 1" @click="moveBy(menu.row, 1)">{{ t('baseMoveRowDown') }}</button>
          </template>
          <template v-if="boardProperty">
            <template v-for="key in boardGroups" :key="String(key)">
              <button v-if="key !== groupOf(menu.row)" class="menu-item" type="button" @click="moveToGroup(menu.row, key)">{{ t('baseMoveTo', { group: groupText(boardProperty, key, state.references.value) }) }}</button>
            </template>
          </template>
          <button v-if="parent" class="menu-item" type="button" @click="addSubItem(menu.row)">{{ t('baseAddSubItem') }}</button>
          <button class="menu-item" type="button" @click="release(menu.row)">{{ t('baseRelease') }}</button>
          <button class="menu-item text-red-700 dark:text-red-400" type="button" @click="trash([menu.row])">{{ t('moveToTrash') }}</button>
        </template>
      </AnchoredPanel>
    </template>
  </section>
</template>
