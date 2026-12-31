<script setup lang="ts">
/** Adds or changes a property. What a change would cost is shown before it happens. */
import { computed, ref, shallowRef, watch } from 'vue'
import {
  type BaseProperty,
  type FormulaProperty,
  type OptionColor,
  type PropertyAccess,
  type PropertyConfig,
  type SelectOption,
  type StatusGroup,
  NUMBER_FORMATS,
  OPTION_COLORS,
  PROPERTY_TYPES,
  STATUS_GROUPS,
  TITLE_PROPERTY,
  VALUE_LIMITS,
  canLimit,
  formulaTypeOf,
  isEditableType,
  isPropertyType,
  showFormula,
} from '@kawaii-wiki/core'
import { Api, type BaseDetail, type BaseReferences, type PropertyChange } from '@/lib/api'
import { newId, statusConfig, typeLabel } from '@/lib/bases'
import { friendlyError, isConflict } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import BaseButtonSettings from './BaseButtonSettings.vue'
import BaseColumnAccess from './BaseColumnAccess.vue'
import BaseFormulaEditor from './BaseFormulaEditor.vue'
import BaseLinkSettings from './BaseLinkSettings.vue'

const props = defineProps<{
  open: boolean
  base: BaseDetail
  /** `null` adds a new one. */
  property: BaseProperty | null
  /** Names for the ids in the settings of a button. */
  references?: BaseReferences
}>()
const emit = defineEmits<{
  close: []
  changed: [base: BaseDetail, property: BaseProperty]
  /** Somebody else was faster: the Base has to be read again. */
  stale: []
}>()
const { t } = useI18n()

const colorLabels: Record<OptionColor, MessageKey> = {
  gray: 'baseColorGray', brown: 'baseColorBrown', orange: 'baseColorOrange', yellow: 'baseColorYellow', green: 'baseColorGreen',
  blue: 'baseColorBlue', purple: 'baseColorPurple', pink: 'baseColorPink', red: 'baseColorRed',
}
const groupLabels: Record<StatusGroup, MessageKey> = { todo: 'baseStatusTodo', doing: 'baseStatusDoing', done: 'baseStatusDone' }
const formatLabels: Record<(typeof NUMBER_FORMATS)[number], MessageKey> = { plain: 'baseFormatPlain', comma: 'baseFormatComma', percent: 'baseFormatPercent', currency: 'baseFormatCurrency' }

const name = ref('')
const type = ref('text')
const options = ref<SelectOption[]>([])
const defaultOption = ref('')
const numberFormat = ref<PropertyConfig['numberFormat']>('plain')
const currency = ref('JPY')
const precision = ref('')
const withTime = ref(false)
const multiple = ref(true)
const expression = ref('')
/** The settings of a relation or a rollup, as their own fields have them. */
const link = ref<Record<string, unknown>>({})
const button = shallowRef<Record<string, unknown>>({})
/** Who may see the column; `null` is everyone who may see the row. */
const access = ref<PropertyAccess | null>(null)
const saving = ref(false)
const error = ref<string | null>(null)
const preview = ref<PropertyChange | null>(null)

const hasOptions = computed(() => ['select', 'status', 'multi_select'].includes(type.value))
/** Relations, formulas and rollups have settings of their own, and no values to convert. */
const isLinked = computed(() => type.value === 'relation' || type.value === 'rollup')
const hasOwnSettings = computed(() => isLinked.value || type.value === 'formula' || type.value === 'button')

/** What a formula reads, in the order in which the server looks up a name. The property itself is not offered. */
const readable = computed<FormulaProperty[]>(() => [...props.base.properties.filter(({ id }) => id !== props.property?.id), TITLE_PROPERTY]
  .map((property) => ({ id: property.id, name: property.name, type: property.id === 'title' ? 'text' : formulaTypeOf(property) })))
/** A type this version does not know can only be renamed. */
const fixedType = computed(() => props.property !== null && !isEditableType(props.property.type))
const types = computed(() => fixedType.value ? [props.property!.type] : props.property ? PROPERTY_TYPES.filter(isEditableType) : PROPERTY_TYPES)

const useConfig = (config: PropertyConfig): void => {
  options.value = (config.options ?? []).map((option) => ({ ...option }))
  defaultOption.value = typeof config.default === 'string' ? config.default : ''
  numberFormat.value = config.numberFormat ?? 'plain'
  currency.value = config.currency ?? 'JPY'
  precision.value = config.precision === undefined ? '' : String(config.precision)
  withTime.value = config.withTime === true
  multiple.value = config.multiple !== false
  expression.value = config.formula ? showFormula(config.formula, [...props.base.properties, TITLE_PROPERTY]) : ''
}

/** The version of the properties that the dialog was filled from. A change to a newer one is refused. */
let openedVersion = 0

watch(() => [props.open, props.property] as const, ([open]) => {
  if (!open) return
  openedVersion = props.base.schemaVersion
  name.value = props.property?.name ?? ''
  type.value = props.property?.type ?? 'text'
  useConfig(props.property?.config ?? {})
  access.value = props.property?.config.access ?? null
  error.value = null
  preview.value = null
}, { immediate: true })

// Texts become options on their own, so a property that gets options later starts without any.
watch(type, (next, before) => {
  preview.value = null
  if (next === 'status' && !options.value.length && !props.property) useConfig(statusConfig())
  if (next === 'status' && ['select', 'multi_select'].includes(before)) options.value = options.value.map((option) => ({ ...option, group: option.group ?? 'todo' }))
})
watch([options, name], () => { preview.value = null }, { deep: true })

const limitable = computed(() => canLimit({ type: type.value }))
/** Sent only when it is to change. A type that cannot be limited takes the limit off, which the dialog says. */
const accessChange = (): { access?: PropertyAccess | null } => {
  const before = props.property?.config.access ?? null
  const next = limitable.value ? access.value : null
  return JSON.stringify(next) === JSON.stringify(before) ? {} : { access: next }
}

const config = computed<PropertyConfig | Record<string, unknown>>(() => {
  if (isLinked.value) return link.value
  if (type.value === 'button') return button.value
  if (type.value === 'formula') return { formula: { expression: expression.value } }
  if (hasOptions.value) return { options: options.value, ...(defaultOption.value && type.value !== 'multi_select' ? { default: defaultOption.value } : {}) }
  if (type.value === 'number') {
    return { numberFormat: numberFormat.value, ...(numberFormat.value === 'currency' ? { currency: currency.value.trim().toUpperCase() } : {}), ...(precision.value === '' ? {} : { precision: Number(precision.value) }) }
  }
  if (type.value === 'date') return withTime.value ? { withTime: true } : {}
  return ['person', 'page', 'file'].includes(type.value) && !multiple.value ? { multiple: false } : {}
})

const addOption = (): void => {
  options.value = [...options.value, { id: newId(), name: '', color: OPTION_COLORS[options.value.length % OPTION_COLORS.length]!, ...(type.value === 'status' ? { group: 'todo' as const } : {}) }]
}
const moveOption = (index: number, by: number): void => {
  const next = [...options.value]
  const [option] = next.splice(index, 1)
  next.splice(index + by, 0, option!)
  options.value = next
}

const save = async (): Promise<void> => {
  saving.value = true
  error.value = null
  try {
    if (!props.property) {
      const added = await Api.bases.addProperty(props.base.id, { name: name.value, type: type.value, ...(isPropertyType(type.value) ? { config: config.value } : {}), ...accessChange(), expectedVersion: props.base.schemaVersion })
      emit('changed', added.base, added.property)
      return
    }
    // Without options of its own, the server makes them out of the texts that are there.
    const madeOfTexts = hasOptions.value && type.value !== props.property.type && !options.value.length
    const patch = {
      name: name.value,
      ...(fixedType.value ? hasOwnSettings.value ? { config: config.value } : {} : { type: type.value, ...(madeOfTexts ? {} : { config: config.value }) }),
      ...accessChange(),
      expectedVersion: openedVersion,
    }
    if (!preview.value) {
      const planned = await Api.bases.updateProperty(props.base.id, props.property.id, { ...patch, dryRun: true })
      if (planned.lost) {
        preview.value = planned
        return
      }
    }
    const changed = await Api.bases.updateProperty(props.base.id, props.property.id, { ...patch, acceptLoss: Boolean(preview.value) })
    emit('changed', changed.base, changed.property)
  } catch (cause) {
    error.value = friendlyError(cause)
    if (isConflict(cause)) emit('stale')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="property ? t('baseEditProperty') : t('baseAddProperty')" panel-class="card max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto p-4" @close="emit('close')">
    <form class="grid gap-4" @submit.prevent="save">
      <h2 class="text-lg font-semibold">{{ property ? t('baseEditProperty') : t('baseAddProperty') }}</h2>
      <FormField :label="t('name')" for-id="base-property-name">
        <input id="base-property-name" v-model="name" class="input" required :maxlength="VALUE_LIMITS.propertyName" />
      </FormField>
      <FormField :label="t('baseType')" for-id="base-property-type">
        <select id="base-property-type" v-model="type" class="input" :disabled="fixedType">
          <option v-for="item in types" :key="item" :value="item">{{ typeLabel(item) }}</option>
        </select>
      </FormField>

      <fieldset v-if="hasOptions" class="grid gap-2">
        <legend class="mb-1.5 text-sm font-medium">{{ t('baseOptions') }}</legend>
        <p v-if="property && property.type !== type && !options.length" class="text-sm text-[var(--c-text-muted)]">{{ t('baseOptionsFromTexts') }}</p>
        <div v-for="(option, index) in options" :key="option.id" class="flex flex-wrap items-center gap-2">
          <input v-model="option.name" class="input min-w-32 flex-1" required :maxlength="VALUE_LIMITS.optionName" :aria-label="t('baseOptionName', { number: index + 1 })" />
          <select v-model="option.color" class="input w-auto" :aria-label="t('baseOptionColor', { name: option.name })">
            <option v-for="color in OPTION_COLORS" :key="color" :value="color">{{ t(colorLabels[color]) }}</option>
          </select>
          <select v-if="type === 'status'" v-model="option.group" class="input w-auto" :aria-label="t('baseOptionStage', { name: option.name })">
            <option v-for="group in STATUS_GROUPS" :key="group" :value="group">{{ t(groupLabels[group]) }}</option>
          </select>
          <span class="flex">
            <button class="btn-ghost" type="button" :disabled="index === 0" :aria-label="t('baseMoveUp', { name: option.name })" @click="moveOption(index, -1)">↑</button>
            <button class="btn-ghost" type="button" :disabled="index === options.length - 1" :aria-label="t('baseMoveDown', { name: option.name })" @click="moveOption(index, 1)">↓</button>
            <button class="btn-ghost" type="button" :aria-label="t('baseRemoveItem', { name: option.name })" @click="options = options.filter(({ id }) => id !== option.id)">×</button>
          </span>
        </div>
        <button class="btn-ghost justify-self-start" type="button" @click="addOption">{{ t('baseAddOption') }}</button>
      </fieldset>
      <FormField v-if="type === 'select' || type === 'status'" :label="t('baseDefaultValue')" for-id="base-property-default">
        <select id="base-property-default" v-model="defaultOption" class="input">
          <option value="">{{ t('baseEmptyValue') }}</option>
          <option v-for="option in options" :key="option.id" :value="option.id">{{ option.name }}</option>
        </select>
      </FormField>

      <template v-if="type === 'number'">
        <FormField :label="t('baseFormat')" for-id="base-property-format">
          <select id="base-property-format" v-model="numberFormat" class="input">
            <option v-for="format in NUMBER_FORMATS" :key="format" :value="format">{{ t(formatLabels[format]) }}</option>
          </select>
        </FormField>
        <FormField v-if="numberFormat === 'currency'" :label="t('baseCurrency')" :hint="t('baseCurrencyHint')" for-id="base-property-currency">
          <input id="base-property-currency" v-model="currency" class="input" required maxlength="3" pattern="[A-Za-z]{3}" />
        </FormField>
        <FormField :label="t('baseDecimals')" for-id="base-property-decimals">
          <select id="base-property-decimals" v-model="precision" class="input">
            <option value="">{{ t('baseDecimalsAsEntered') }}</option>
            <option v-for="digits in 7" :key="digits" :value="String(digits - 1)">{{ digits - 1 }}</option>
          </select>
        </FormField>
      </template>
      <label v-if="type === 'date'" class="flex items-center gap-2 text-sm"><input v-model="withTime" type="checkbox" />{{ t('baseWithTime') }}</label>
      <label v-if="['person', 'page', 'file'].includes(type)" class="flex items-center gap-2 text-sm"><input v-model="multiple" type="checkbox" />{{ t('baseAllowSeveral') }}</label>
      <BaseFormulaEditor v-if="type === 'formula'" v-model="expression" :properties="readable" />
      <BaseButtonSettings
        v-if="open && type === 'button'" :base="base" :property="property" :references="references ?? { users: {}, pages: {}, files: {} }" @update:model-value="button = $event"
      />
      <BaseLinkSettings v-if="isLinked" :key="type" :base="base" :property="property" :type="type === 'relation' ? 'relation' : 'rollup'" @update:model-value="link = $event" />

      <BaseColumnAccess v-if="open && limitable" v-model="access" :base-id="base.id" />
      <p v-else-if="property?.config.access" class="text-sm text-amber-800 dark:text-amber-200" role="alert">{{ t('baseAccessDropped') }}</p>
      <p v-else-if="type === 'file'" class="text-sm text-[var(--c-text-muted)]">{{ t('baseAccessFiles') }}</p>

      <section v-if="preview" class="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100" role="alert">
        <h3 class="font-semibold">{{ t('baseLossTitle', { count: preview.lost }) }}</h3>
        <p class="mt-1">{{ t('baseLossExplain') }}</p>
        <ul v-if="preview.failures.length" class="mt-2 grid max-h-40 gap-1 overflow-y-auto">
          <li v-for="failure in preview.failures" :key="failure.rowId" class="flex justify-between gap-3">
            <a class="min-w-0 truncate underline" :href="`/${failure.path}`" target="_blank" rel="noopener">{{ failure.title }}</a>
            <span class="min-w-0 truncate">{{ failure.text }}</span>
          </li>
        </ul>
      </section>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button :class="preview ? 'btn-danger-solid' : 'btn-primary'" type="submit" :disabled="saving">
          {{ saving ? t('saving') : preview ? t('baseChangeAnyway', { count: preview.lost }) : property ? t('save') : t('baseAddProperty') }}
        </button>
      </div>
    </form>
  </ModalDialog>
</template>
