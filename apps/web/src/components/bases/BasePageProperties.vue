<script setup lang="ts">
/** On the page of a row: which Base it belongs to, and its properties. */
import { onUnmounted, shallowRef, watch } from 'vue'
import { type BaseProperty, type Json, type RowLayoutEntry, isComputedType } from '@kawaii-wiki/core'
import { Api, type BaseReferences, type PageBases } from '@/lib/api'
import { useToast } from '@/composables/useToast'
import { friendlyError } from '@/lib/friendlyErrors'
import { newId } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'
import { onBaseEvent } from '@/lib/realtime'
import BaseRowProperties from './BaseRowProperties.vue'

type Entry = NonNullable<PageBases['row']>
const props = defineProps<{ entry: Entry }>()
const { t } = useI18n()
const toast = useToast()
const entry = shallowRef<Entry>(props.entry)
watch(() => props.entry, (next) => { entry.value = next })

const refresh = async (): Promise<void> => {
  const { base, row } = entry.value
  try {
    const [nextBase, next] = await Promise.all([Api.bases.get(base.id), Api.bases.row(base.id, row.id)])
    if (entry.value.row.id === row.id) entry.value = { base: nextBase, ...next }
  } catch {
    // The row was taken out, or the Base deleted. The next visit of the page shows that.
  }
}
/** A relation, a formula or a rollup can change with another row, of this Base or of a related one. */
const dependsOnOthers = (): boolean => entry.value.base.properties.some(({ type }) => type === 'relation' || isComputedType(type))
onUnmounted(onBaseEvent((event) => { if (event.base === entry.value.base.id && (!event.row || event.row === entry.value.row.id || dependsOnOthers())) void refresh() }))

const press = async (property: BaseProperty): Promise<void> => {
  const { base, row } = entry.value
  try {
    const pressed = await Api.bases.pressButton(base.id, row.id, property.id, newId())
    if (entry.value.row.id === row.id) entry.value = { base: entry.value.base, row: pressed.row, references: pressed.references }
    toast.success(pressed.created.length
      ? t('baseButtonAdded', { name: property.name, count: pressed.created.length })
      : t('baseButtonDone', { name: property.name }))
  } catch (cause) {
    toast.error(friendlyError(cause))
    void refresh()
  }
}

const arrange = async (rowLayout: RowLayoutEntry[], expected: readonly RowLayoutEntry[]): Promise<string | null> => {
  const id = entry.value.base.id
  try {
    const base = await Api.bases.update(id, { rowLayout, expectedRowLayout: expected })
    if (entry.value.base.id === id) entry.value = { ...entry.value, base }
    return null
  } catch (cause) {
    await refresh()
    return friendlyError(cause)
  }
}

const save = async (property: BaseProperty, value: Json, expected: Json, names?: BaseReferences): Promise<string | null> => {
  const before = entry.value
  if (JSON.stringify(before.row.values[property.id] ?? null) === JSON.stringify(value)) return null
  const values = Object.fromEntries(Object.entries({ ...before.row.values, [property.id]: value }).filter(([, item]) => item !== null))
  const references = names ? { users: { ...before.references.users, ...names.users }, pages: { ...before.references.pages, ...names.pages }, files: { ...before.references.files, ...names.files } } : before.references
  const optimistic = { ...before, references, row: { ...before.row, values } }
  entry.value = optimistic
  try {
    entry.value = { base: before.base, ...await Api.bases.updateRow(before.base.id, before.row.id, { values: { [property.id]: value }, expected: { [property.id]: expected } }) }
    return null
  } catch (cause) {
    // What was read in the meantime is newer than what was here before.
    if (entry.value === optimistic) entry.value = before
    const reason = friendlyError(cause)
    toast.error(reason)
    void refresh()
    return reason
  }
}
</script>

<template>
  <section class="mb-5 max-w-[72ch] border-b border-[var(--c-border)] pb-4" :aria-label="t('baseProperties')">
    <p class="mb-1 px-2 text-sm text-[var(--c-text-muted)]">
      {{ t('baseRowOf') }} <RouterLink class="quiet-link" :to="`/${entry.base.page.path}`">{{ entry.base.name }}</RouterLink>
    </p>
    <BaseRowProperties
      :key="entry.row.id" :base-id="entry.base.id" :properties="entry.base.properties" :row="entry.row" :references="entry.references" :save="save" :press="press"
      :layout="entry.base.rowLayout" :arrange="entry.base.canEdit && !entry.base.locked ? arrange : undefined"
    />
  </section>
</template>
