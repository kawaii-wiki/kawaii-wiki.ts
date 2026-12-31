<script setup lang="ts">
/**
 * Chooses a sprint to end and the one that follows, shows which unfinished rows that is about, and
 * carries them over in one step. Every row of the Base is looked at, not only what a view shows.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { type BaseProperty, optionsOf, orderRowProperties } from '@kawaii-wiki/core'
import BaseGlance from './BaseGlance.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Api, type BaseRowView } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { browserTimeZone, forwardProperties, glanceProperties } from '@/lib/baseLayouts'
import { carriedValue, doneProperties, likelySprint, obviousSprint, shownSprint, sprintProperties, unfinishedIn } from '@/lib/carryOver'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ state: BaseState }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const base = props.state.base.value!
const properties = orderRowProperties(base.properties, base.rowLayout ?? []).map(({ property }) => property)
const sprints = sprintProperties(properties)
const marks = doneProperties(properties)
/** Which property tells the sprint is only asked where the Base does not show it. */
const told = obviousSprint(sprints)
const glance = glanceProperties(forwardProperties(base.properties, props.state.config.value, base.rowLayout))

const sprintId = ref(likelySprint(sprints)?.id ?? '')
const sprint = computed<BaseProperty | undefined>(() => sprints.find(({ id }) => id === sprintId.value))
const doneId = ref(marks[0]?.id ?? '')
const done = computed(() => marks.find(({ id }) => id === doneId.value)!)
const from = ref('')
const to = ref('')

interface Sprint {
  readonly id: string
  readonly name: string
}
/** The sprints to choose from: the options of the property, or the rows of the Base that it links to. */
const choices = shallowRef<readonly Sprint[]>([])
const choosing = ref(false)
const failed = ref<string | null>(null)

/** Every row that a query finds, a page at a time. */
const everyRow = async (baseId: string, filter?: unknown): Promise<BaseRowView[]> => {
  const rows: BaseRowView[] = []
  let cursor: string | null = null
  do {
    const answer = await Api.bases.query(baseId, { ...(filter ? { filter } : {}), cursor, limit: 200, timeZone: browserTimeZone() })
    if (baseId === base.id) props.state.keepReferences(answer.references)
    rows.push(...answer.rows)
    cursor = answer.cursor
  } while (cursor)
  return rows
}

// The one after the one that ends is likely next.
watch(from, (chosen) => {
  const at = choices.value.findIndex(({ id }) => id === chosen)
  to.value = at < 0 ? '' : choices.value[at + 1]?.id ?? ''
})

/** The rows that would move, once both sprints are chosen. */
const found = shallowRef<BaseRowView[] | null>(null)
const looking = ref(false)
let looked = 0
const ready = computed(() => Boolean(sprint.value && from.value && to.value && from.value !== to.value))
const look = async (): Promise<void> => {
  const mine = ++looked
  found.value = null
  keptBack.value = new Set()
  failed.value = null
  looking.value = ready.value
  if (!ready.value) return
  try {
    const rows = await everyRow(base.id, unfinishedIn(sprint.value!, from.value, done.value))
    if (mine === looked) found.value = rows
  } catch (cause) {
    if (mine === looked) failed.value = friendlyError(cause)
  } finally {
    if (mine === looked) looking.value = false
  }
}
watch([sprintId, doneId, from, to], look)

// Last, so that the watchers above see the sprint that it chooses at once.
let listing = 0
watch(sprint, async (property) => {
  const mine = ++listing
  from.value = ''
  to.value = ''
  choices.value = []
  failed.value = null
  if (!property) return
  choosing.value = true
  try {
    const found = property.type === 'relation'
      ? (await everyRow(property.config.relation!.base)).map(({ id, title }) => ({ id, name: title }))
      : optionsOf(property).map(({ id, name }) => ({ id, name }))
    if (mine !== listing) return
    choices.value = found
    const shown = shownSprint(props.state.config.value.filter, property.id)
    from.value = found.some(({ id }) => id === shown) ? shown! : ''
  } catch (cause) {
    if (mine === listing) failed.value = friendlyError(cause)
  } finally {
    if (mine === listing) choosing.value = false
  }
}, { immediate: true })

const editable = computed(() => (found.value ?? []).filter(({ canEdit }) => canEdit))
const kept = computed(() => (found.value?.length ?? 0) - editable.value.length)
/** Rows that were unchecked: they stay where they are. */
const keptBack = shallowRef<ReadonlySet<string>>(new Set())
const movable = computed(() => editable.value.filter(({ id }) => !keptBack.value.has(id)))
const choose = (id: string, moves: boolean): void => {
  const next = new Set(keptBack.value)
  if (moves) next.delete(id)
  else next.add(id)
  keptBack.value = next
}
const nameOf = (id: string): string => choices.value.find((choice) => choice.id === id)?.name ?? ''

const carry = (): void => {
  const property = sprint.value
  if (!property || !movable.value.length) return
  void props.state.carryOver.carry({
    baseId: base.id, property: property.id, from: nameOf(from.value), to: nameOf(to.value),
    rows: movable.value.map((row) => {
      const before = row.values[property.id] ?? null
      return { id: row.id, before, after: carriedValue(property, before, from.value, to.value), unfinished: { [done.value.id]: row.values[done.value.id] ?? null } }
    }),
  })
  emit('close')
}
</script>

<template>
  <ModalDialog :open="true" :title="t('baseCarryOver')" panel-class="card grid max-h-full w-full max-w-lg grid-cols-1 overflow-y-auto p-4" @close="emit('close')">
    <form class="grid grid-cols-1 gap-3 text-sm" @submit.prevent="carry">
      <h2 class="text-lg font-semibold">{{ t('baseCarryOver') }}</h2>
      <label v-if="!told" class="grid grid-cols-1 gap-1">
        <span>{{ t('baseCarrySprint') }}</span>
        <select v-model="sprintId" class="input min-w-0" data-carry-sprint>
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="property in sprints" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </label>
      <label class="grid grid-cols-1 gap-1">
        <span>{{ t('baseCarryFrom') }}</span>
        <select v-model="from" class="input min-w-0" :disabled="!choices.length" data-carry-from>
          <option value="" disabled>{{ choosing ? t('loading') : t('baseChooseValue') }}</option>
          <option v-for="choice in choices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
        </select>
      </label>
      <label class="grid grid-cols-1 gap-1">
        <span>{{ t('baseCarryTo') }}</span>
        <select v-model="to" class="input min-w-0" :disabled="!from" data-carry-to>
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="choice in choices.filter(({ id }) => id !== from)" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
        </select>
      </label>
      <p v-if="sprint && !choosing && !failed && choices.length < 2" class="text-[var(--c-text-muted)]">{{ t('baseCarryNeedsTwo', { name: sprint.name }) }}</p>
      <label v-if="marks.length > 1" class="grid grid-cols-1 gap-1">
        <span>{{ t('baseCarryDoneBy') }}</span>
        <select v-model="doneId" class="input min-w-0">
          <option v-for="property in marks" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
      </label>
      <p class="text-[var(--c-text-muted)]">{{ t(done.type === 'checkbox' ? 'baseCarryUnchecked' : 'baseCarryNotDone', { name: done.name }) }}</p>

      <div class="grid grid-cols-1 gap-1" aria-live="polite">
        <p v-if="looking">{{ t('loading') }}</p>
        <template v-else-if="found">
          <p class="font-medium">{{ movable.length ? t('baseCarryFound', { count: movable.length }) : editable.length ? t('baseCarryNoneChosen') : t('baseCarryNothing') }}</p>
          <ul v-if="editable.length" class="grid max-h-60 grid-cols-1 gap-1 overflow-y-auto">
            <li v-for="row in editable" :key="row.id">
              <label class="flex items-start gap-2">
                <input type="checkbox" class="mt-1 shrink-0" :checked="!keptBack.has(row.id)" @change="choose(row.id, ($event.target as HTMLInputElement).checked)" />
                <span class="min-w-0">
                  <span class="block break-words">{{ row.title }}</span>
                  <BaseGlance :row="row" :status="glance.status" :person="glance.person" :references="state.references.value" />
                </span>
              </label>
            </li>
          </ul>
          <p v-if="kept" class="text-[var(--c-text-muted)]">{{ t('baseCarryNotYours', { count: kept }) }}</p>
        </template>
      </div>
      <div v-if="failed" class="flex flex-wrap items-center gap-2">
        <p class="text-red-700 dark:text-red-400" role="alert">{{ failed }}</p>
        <button v-if="ready" class="btn-ghost" type="button" @click="look">{{ t('retry') }}</button>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="!movable.length">{{ movable.length ? t('baseCarryMove', { count: movable.length }) : t('baseCarryMoveNone') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
