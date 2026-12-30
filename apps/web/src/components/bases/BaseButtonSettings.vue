<script setup lang="ts">
/** What a button does when it is pressed: values it writes into its row, and rows it adds. */
import { computed, ref, shallowRef, watch } from 'vue'
import {
  type BaseProperty,
  type ButtonAction,
  type ButtonToken,
  type Json,
  BUTTON_LIMITS,
  isEditableType,
} from '@kawaii-wiki/core'
import { Api, type BaseDetail, type BaseReferences, type BaseSummary, type BaseTemplates } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import BaseCell from './BaseCell.vue'

const props = defineProps<{
  base: BaseDetail
  /** `null` adds a new one. */
  property: BaseProperty | null
  /** Names for the ids among the values. */
  references: BaseReferences
  /** Another list of actions than a button's: it has words of its own. */
  heading?: string
  explain?: string
  tokenNames?: Partial<Record<ButtonToken, string>>
  /** Whether the list may be empty. */
  optional?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [config: Record<string, unknown>] }>()
const { t } = useI18n()

/** One action while it is being written. */
interface Draft {
  readonly key: number
  readonly type: 'set' | 'add_row'
  readonly property?: string
  readonly value?: Json
  readonly token?: ButtonToken
  readonly base?: string
  readonly title?: string
  readonly link?: string
  readonly template?: string
}
let keys = 0
const settable = computed(() => props.base.properties.filter(({ type }) => isEditableType(type) && type !== 'file' && type !== 'page'))
const newAction = (): Draft => settable.value.length
  ? { key: ++keys, type: 'set', property: settable.value[0]!.id, value: null }
  : { key: ++keys, type: 'add_row', base: props.base.id }
// Replaced as a whole; looking into the values is too deep for the types.
const actions = shallowRef<Draft[]>(props.property?.config.button?.actions.map((action) => ({ key: ++keys, ...action }) as Draft) ?? [newAction()])
const change = (key: number, next: Partial<Draft>): void => {
  actions.value = actions.value.map((action) => action.key === key ? { ...action, ...next } : action)
}
const replace = (key: number, next: Draft): void => {
  actions.value = actions.value.map((action) => action.key === key ? next : action)
}
const setType = (action: Draft, type: string): void =>
  replace(action.key, type === 'set' ? { key: action.key, type: 'set', property: settable.value[0]?.id, value: null } : { key: action.key, type: 'add_row', base: props.base.id })

// ── What the actions that add rows can choose from ───────────────────────────
const bases = shallowRef<BaseSummary[]>([])
const targets = shallowRef<Record<string, { detail: BaseDetail; templates: BaseTemplates['templates'] }>>({})
const error = ref<string | null>(null)
const load = async (id: string): Promise<void> => {
  if (targets.value[id]) return
  try {
    const detail = await Api.bases.get(id)
    const templates = detail.canEdit ? (await Api.bases.templates(id)).templates : []
    targets.value = { ...targets.value, [id]: { detail, templates } }
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}
watch(() => actions.value.flatMap((action) => action.type === 'add_row' && action.base ? [action.base] : []).join(' '), (ids) => {
  for (const id of ids.split(' ').filter(Boolean)) void load(id)
}, { immediate: true })
void Api.bases.list()
  .then((found) => { bases.value = found.filter(({ canEdit, lifecycle }) => canEdit && lifecycle === 'active') })
  .catch((cause: unknown) => { error.value = friendlyError(cause) })

const baseChoices = computed(() => bases.value.some(({ id }) => id === props.base.id) ? bases.value : [...bases.value, props.base as unknown as BaseSummary])
/** The relations of a Base that can link a new row there back to the row of the button. */
const linksOf = (id: string | undefined): BaseProperty[] =>
  (targets.value[id ?? '']?.detail.properties ?? []).filter(({ type, config }) => type === 'relation' && config.relation?.base === props.base.id)

// ── Values ───────────────────────────────────────────────────────────────────
const names = shallowRef<BaseReferences>(props.references)
const propertyOf = (id: string | undefined): BaseProperty | undefined => settable.value.find((property) => property.id === id)
const tokensFor = (property: BaseProperty | undefined): ButtonToken[] => property?.type === 'person' ? ['me']
  : property?.type === 'date' ? property.config.withTime ? ['today', 'now'] : ['today'] : []
const tokenLabels = { today: 'baseTokenToday', now: 'baseTokenNow', me: 'baseTokenMe' } as const
const tokenLabel = (token: ButtonToken): string => props.tokenNames?.[token] ?? t(tokenLabels[token])
const setValue = (key: number) => (value: Json, _: Json, found?: BaseReferences): Promise<string | null> => {
  change(key, { value })
  if (found) {
    names.value = { users: { ...names.value.users, ...found.users }, pages: { ...names.value.pages, ...found.pages }, files: { ...names.value.files, ...found.files } }
  }
  return Promise.resolve(null)
}

const config = computed<Record<string, unknown>>(() => ({
  button: {
    actions: actions.value.map((action): ButtonAction => action.type === 'set'
      ? { type: 'set', property: action.property ?? '', value: action.token ? null : action.value ?? null, ...(action.token ? { token: action.token } : {}) }
      : {
          type: 'add_row', base: action.base ?? '',
          ...(action.title?.trim() ? { title: action.title.trim() } : {}),
          ...(action.link ? { link: action.link } : {}),
          ...(action.template ? { template: action.template } : {}),
        }),
  },
}))
watch(config, (next) => emit('update:modelValue', next), { immediate: true })
const chosen = (event: Event): string => (event.target as HTMLSelectElement).value
</script>

<template>
  <fieldset class="grid gap-3 text-sm">
    <legend class="mb-1.5 font-medium">{{ heading ?? t('baseButtonActions') }}</legend>
    <p class="text-[var(--c-text-muted)]">{{ explain ?? t('baseButtonExplain') }}</p>
    <div v-for="(action, index) in actions" :key="action.key" class="grid gap-2 rounded-md border border-[var(--c-border)] p-2" role="group" :aria-label="t('baseButtonAction', { number: index + 1 })">
      <div class="flex items-center gap-2">
        <select class="input min-w-0 flex-1" :value="action.type" :aria-label="t('baseButtonAction', { number: index + 1 })" @change="setType(action, chosen($event))">
          <option value="set" :disabled="!settable.length">{{ t('baseButtonSetValue') }}</option>
          <option value="add_row">{{ t('baseButtonAddRow') }}</option>
        </select>
        <button v-if="optional || actions.length > 1" class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: t('baseButtonAction', { number: index + 1 }) })" @click="actions = actions.filter(({ key }) => key !== action.key)">×</button>
      </div>

      <template v-if="action.type === 'set'">
        <label class="grid gap-1">
          <span>{{ t('baseProperty') }}</span>
          <select class="input" :value="action.property" required @change="replace(action.key, { key: action.key, type: 'set', property: chosen($event), value: null })">
            <option v-for="item in settable" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <template v-if="propertyOf(action.property)">
          <label v-if="tokensFor(propertyOf(action.property)).length" class="grid gap-1">
            <span>{{ t('baseButtonValue') }}</span>
            <select class="input" :value="action.token ?? ''" @change="change(action.key, { token: (chosen($event) || undefined) as ButtonToken | undefined, value: null })">
              <option value="">{{ t('baseButtonFixedValue') }}</option>
              <option v-for="token in tokensFor(propertyOf(action.property))" :key="token" :value="token">{{ tokenLabel(token) }}</option>
            </select>
          </label>
          <div v-if="!action.token" class="rounded-md border border-[var(--c-border)]">
            <BaseCell
              :base-id="base.id" :property="propertyOf(action.property)!" :value="action.value ?? null" :references="names"
              :row-title="t('baseButtonAction', { number: index + 1 })" :row-path="base.page.path" editable wrap :save="setValue(action.key)"
            />
          </div>
        </template>
      </template>

      <template v-else>
        <label class="grid gap-1">
          <span>{{ t('baseButtonTarget') }}</span>
          <select class="input" :value="action.base" required @change="replace(action.key, { key: action.key, type: 'add_row', base: chosen($event), title: action.title })">
            <option v-for="item in baseChoices" :key="item.id" :value="item.id">{{ item.name }} (/{{ item.page.path }})</option>
          </select>
        </label>
        <label class="grid gap-1">
          <span>{{ t('baseButtonRowTitle') }}</span>
          <input class="input" :value="action.title ?? ''" :maxlength="BUTTON_LIMITS.title" @input="change(action.key, { title: ($event.target as HTMLInputElement).value })" />
        </label>
        <label v-if="linksOf(action.base).length" class="grid gap-1">
          <span>{{ t('baseButtonLink') }}</span>
          <select class="input" :value="action.link ?? ''" @change="change(action.key, { link: chosen($event) || undefined })">
            <option value="">{{ t('baseButtonNoLink') }}</option>
            <option v-for="item in linksOf(action.base)" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
        <label v-if="targets[action.base ?? '']?.templates.length" class="grid gap-1">
          <span>{{ t('baseTemplate') }}</span>
          <select class="input" :value="action.template ?? ''" @change="change(action.key, { template: chosen($event) || undefined })">
            <option value="">{{ t('baseButtonDefaultTemplate') }}</option>
            <option v-for="item in targets[action.base ?? '']!.templates" :key="item.id" :value="item.id">{{ item.name }}</option>
          </select>
        </label>
      </template>
    </div>
    <button v-if="actions.length < BUTTON_LIMITS.actions" class="btn-ghost justify-self-start" type="button" @click="actions = [...actions, newAction()]">{{ t('baseButtonAddAction') }}</button>
    <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
  </fieldset>
</template>
