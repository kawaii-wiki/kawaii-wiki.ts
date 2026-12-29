<script setup lang="ts">
/** The editor for one value. It lives in a small panel, and saves when the panel closes. */
import { computed, onMounted, ref, watch } from 'vue'
import { type BaseProperty, type DateValue, type Json, optionsOf } from '@kawaii-wiki/core'
import { Api, type BaseReferences } from '@/lib/api'
import { itemsIn } from '@/lib/bases'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{
  baseId: string
  property: BaseProperty
  value: Json
  references: BaseReferences
}>()
const emit = defineEmits<{
  /** `references` names what was newly chosen. */
  save: [value: Json, references?: BaseReferences]
  close: []
}>()
const { t } = useI18n()

const type = computed(() => props.property.type)
const isList = computed(() => ['person', 'page', 'file'].includes(type.value))
const isText = computed(() => ['text', 'url', 'email', 'phone', 'number'].includes(type.value))
const single = computed(() => ['select', 'status'].includes(type.value) || (isList.value && props.property.config.multiple === false))
const error = ref<string | null>(null)

// ── Text and numbers ─────────────────────────────────────────────────────────
const text = ref(props.value === null || typeof props.value === 'object' ? '' : String(props.value))
const inputType = computed(() => ({ url: 'url', email: 'email', phone: 'tel' }[type.value] ?? 'text'))
const parsedText = (): { value: Json } | null => {
  const input = text.value.trim()
  if (!input) return { value: null }
  if (type.value !== 'number') return { value: type.value === 'long_text' ? text.value.trimEnd() : input }
  const number = Number(input.normalize('NFKC').replace(/[\s,]/g, ''))
  return Number.isFinite(number) ? { value: number } : null
}

// ── Days and times ───────────────────────────────────────────────────────────
const date = props.property.type === 'date' ? props.value as unknown as DateValue | null : null
const withTime = ref(date ? date.start.length > 10 : props.property.config.withTime === true)
const withEnd = ref(Boolean(date?.end))
const start = ref(date?.start ?? '')
const end = ref(date?.end ?? '')
// A time that was entered on another clock keeps that clock, because it is shown in these fields as entered.
const timeZone = date?.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
const fit = (point: string): string => !point ? '' : withTime.value ? (point.length > 10 ? point.slice(0, 16) : `${point}T09:00`) : point.slice(0, 10)
watch(withTime, () => { start.value = fit(start.value); end.value = fit(end.value) })
const parsedDate = (): { value: Json } => {
  if (!start.value) return { value: null }
  const last = withEnd.value && end.value ? fit(end.value) : ''
  return { value: { start: fit(start.value), ...(last ? { end: last } : {}), ...(withTime.value ? { timeZone } : {}) } as unknown as Json }
}

// ── Options, people, pages and files ─────────────────────────────────────────
const chosen = ref<string[]>(Array.isArray(props.value) ? [...props.value as string[]] : typeof props.value === 'string' && single.value ? [props.value] : [])
const names = ref<BaseReferences>({ users: {}, pages: {}, files: {} })
const known = computed<BaseReferences>(() => ({
  users: { ...props.references.users, ...names.value.users }, pages: { ...props.references.pages, ...names.value.pages }, files: { ...props.references.files, ...names.value.files },
}))
const search = ref('')
const found = ref<{ id: string; text: string; detail?: string; color?: string }[]>([])
const searching = ref(false)
const uploading = ref(false)
let latest = 0

const find = async (): Promise<void> => {
  const query = search.value.trim()
  if (!isList.value) {
    found.value = optionsOf(props.property)
      .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
      .map(({ id, name, color }) => ({ id, text: name, color }))
    return
  }
  if (type.value === 'file') return
  const mine = ++latest
  searching.value = true
  try {
    if (type.value === 'person') {
      const people = await Api.bases.people(props.baseId, query)
      if (mine !== latest) return
      names.value = { ...names.value, users: { ...names.value.users, ...Object.fromEntries(people.map(({ id, name }) => [id, { name }])) } }
      found.value = people.map(({ id, name }) => ({ id, text: name }))
    } else {
      const pages = await Api.bases.pages(props.baseId, query)
      if (mine !== latest) return
      names.value = { ...names.value, pages: { ...names.value.pages, ...Object.fromEntries(pages.map(({ id, path, title, icon }) => [id, { path, title, icon }])) } }
      found.value = pages.map(({ id, path, title }) => ({ id, text: title, detail: `/${path}` }))
    }
    error.value = null
  } catch (cause) {
    if (mine === latest) error.value = friendlyError(cause)
  } finally {
    if (mine === latest) searching.value = false
  }
}
let timer: ReturnType<typeof setTimeout> | undefined
watch(search, () => {
  clearTimeout(timer)
  timer = setTimeout(() => void find(), isList.value ? 200 : 0)
})
onMounted(find)

const chosenItems = computed(() => isList.value ? itemsIn(props.property, chosen.value, known.value) : [])

const saveChosen = (): void => emit('save', !chosen.value.length ? null : ['select', 'status'].includes(type.value) ? chosen.value[0]! : [...chosen.value], names.value)

const toggle = (id: string): void => {
  const without = chosen.value.filter((item) => item !== id)
  chosen.value = without.length < chosen.value.length ? without : single.value ? [id] : [...chosen.value, id]
  saveChosen()
  if (single.value) emit('close')
}

const upload = async (files: FileList | null): Promise<void> => {
  if (!files?.length) return
  uploading.value = true
  try {
    const added = await Promise.all([...files].map((file) => Api.uploadAsset(file)))
    names.value = { ...names.value, files: { ...names.value.files, ...Object.fromEntries(added.map(({ id, filename, url }) => [id, { name: filename, url, mime: '' }])) } }
    const ids = added.map(({ id }) => id)
    chosen.value = single.value ? ids.slice(-1) : [...chosen.value, ...ids]
    saveChosen()
    error.value = null
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    uploading.value = false
  }
}

/** Moves through the list with the arrow keys, from the search field and within it. */
const onListKeydown = (event: KeyboardEvent): void => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const root = event.currentTarget as HTMLElement
  const stops = [...root.querySelectorAll<HTMLElement>('[data-choice], [data-search]')]
  const index = stops.indexOf(document.activeElement as HTMLElement)
  const next = stops[index + (event.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  event.preventDefault()
  next.focus()
}

/** What is in the fields, or null when it cannot be saved. */
const commit = (): boolean => {
  const next = type.value === 'date' ? parsedDate() : isText.value || type.value === 'long_text' ? parsedText() : undefined
  if (next === undefined) return true
  if (!next) {
    error.value = t('baseNeedsNumber')
    return false
  }
  emit('save', next.value)
  return true
}
const finish = (): void => { if (commit()) emit('close') }
const clear = (): void => {
  emit('save', null)
  emit('close')
}
defineExpose({ commit })
</script>

<template>
  <div class="grid gap-2" @keydown="onListKeydown">
    <form v-if="isText" @submit.prevent="finish">
      <input v-model="text" class="input" :type="inputType" :inputmode="type === 'number' ? 'decimal' : undefined" :aria-label="property.name" :aria-invalid="Boolean(error)" data-autofocus />
      <button class="sr-only" type="submit">{{ t('save') }}</button>
    </form>

    <template v-else-if="type === 'long_text'">
      <textarea v-model="text" class="input min-h-32" rows="6" :aria-label="property.name" data-autofocus @keydown.ctrl.enter.prevent="finish" @keydown.meta.enter.prevent="finish"></textarea>
      <button class="btn-primary justify-self-end" type="button" @click="finish">{{ t('save') }}</button>
    </template>

    <form v-else-if="type === 'date'" class="grid gap-2" @submit.prevent="finish">
      <label class="grid gap-1">
        <span>{{ withEnd ? t('baseDateStart') : t('baseTypeDate') }}</span>
        <input v-model="start" class="input" :type="withTime ? 'datetime-local' : 'date'" data-autofocus />
      </label>
      <label v-if="withEnd" class="grid gap-1">
        <span>{{ t('baseDateEnd') }}</span>
        <input v-model="end" class="input" :type="withTime ? 'datetime-local' : 'date'" :min="start" />
      </label>
      <label class="flex items-center gap-2"><input v-model="withEnd" type="checkbox" />{{ t('baseWithEnd') }}</label>
      <label class="flex items-center gap-2"><input v-model="withTime" type="checkbox" />{{ t('baseWithTime') }}</label>
      <p v-if="withTime" class="text-[var(--c-text-muted)]">{{ t('baseTimeZoneNote', { zone: timeZone }) }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="clear">{{ t('clear') }}</button>
        <button class="btn-primary" type="submit">{{ t('save') }}</button>
      </div>
    </form>

    <template v-else-if="type === 'file'">
      <ul v-if="chosenItems.length" class="grid gap-1">
        <li v-for="item in chosenItems" :key="item.id" class="flex items-center justify-between gap-2">
          <a v-if="item.href" class="quiet-link min-w-0 truncate" :href="item.href" target="_blank" rel="noopener">{{ item.text }}</a>
          <span v-else class="min-w-0 truncate italic text-[var(--c-text-muted)]">{{ item.text }}</span>
          <button class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: item.text })" @click="toggle(item.id)">{{ t('remove') }}</button>
        </li>
      </ul>
      <label class="grid gap-1">
        <span>{{ uploading ? t('uploading') : t('baseAddFiles') }}</span>
        <input class="input" type="file" :multiple="!single" :disabled="uploading" @change="upload(($event.target as HTMLInputElement).files)" />
      </label>
    </template>

    <template v-else>
      <div v-if="chosenItems.length" class="flex flex-wrap gap-1">
        <button
          v-for="item in chosenItems" :key="item.id" type="button"
          class="max-w-full truncate rounded border border-[var(--c-border)] px-2 py-0.5 hover:bg-[var(--c-surface-muted)]"
          :aria-label="t('baseRemoveItem', { name: item.text })" @click="toggle(item.id)"
        >{{ item.text }} <span aria-hidden="true">×</span></button>
      </div>
      <input v-model="search" class="input" type="search" :placeholder="t('baseSearchChoices')" :aria-label="t('baseSearchChoices')" data-search data-autofocus />
      <ul class="grid" role="listbox" :aria-label="property.name" :aria-multiselectable="!single" :aria-busy="searching">
        <li
          v-for="item in found" :key="item.id" role="option" tabindex="-1" data-choice
          class="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-[var(--c-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--c-accent-text)]"
          :aria-selected="chosen.includes(item.id)"
          @click="toggle(item.id)" @keydown.enter.prevent="toggle(item.id)" @keydown.space.prevent="toggle(item.id)"
        >
          <span class="w-4 shrink-0" aria-hidden="true">{{ chosen.includes(item.id) ? '✓' : '' }}</span>
          <span v-if="item.color" class="base-option" :data-color="item.color">{{ item.text }}</span>
          <span v-else class="min-w-0"><span class="block truncate">{{ item.text }}</span><span v-if="item.detail" class="block truncate text-[var(--c-text-muted)]">{{ item.detail }}</span></span>
        </li>
      </ul>
      <p v-if="!found.length && !searching" class="px-2 text-[var(--c-text-muted)]">{{ t('baseNoChoices') }}</p>
      <button v-if="chosen.length && single" class="btn-ghost justify-self-start" type="button" @click="clear">{{ t('clear') }}</button>
    </template>
    <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
  </div>
</template>
