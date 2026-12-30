<script setup lang="ts">
/** The conditions of a filter, and groups of conditions within it. */
import { computed } from 'vue'
import { type BaseProperty, type Filter, type Json, DATE_WINDOWS, OPERATORS, QUERY_LIMITS, kindOf, optionsOf, queryable } from '@kawaii-wiki/core'
import type { BaseReferences } from '@/lib/api'
import { operatorLabel, titleProperty, windowLabels } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'

type Group = { readonly and: readonly Filter[] } | { readonly or: readonly Filter[] }
type Condition = Extract<Filter, { property: string }>

const props = withDefaults(defineProps<{
  modelValue: Filter | undefined
  properties: readonly BaseProperty[]
  references: BaseReferences
  depth?: number
}>(), { depth: 0 })
const emit = defineEmits<{ 'update:modelValue': [filter: Filter | undefined] }>()
const { t } = useI18n()
const auth = useAuth()

const group = computed<Group>(() => {
  const filter = props.modelValue
  return !filter ? { and: [] } : 'property' in filter ? { and: [filter] } : filter
})
const joiner = computed(() => 'and' in group.value ? 'and' : 'or')
const parts = computed<readonly Filter[]>(() => 'and' in group.value ? group.value.and : group.value.or)
// A formula or a rollup is compared as what it comes to.
const choices = computed(() => [titleProperty(), ...props.properties].map(queryable).filter(({ type }) => kindOf(type)))
const propertyOf = (condition: Condition): BaseProperty | undefined => choices.value.find(({ id }) => id === condition.property)

const update = (next: readonly Filter[], by: 'and' | 'or' = joiner.value): void =>
  emit('update:modelValue', next.length || props.depth ? by === 'and' ? { and: next } : { or: next } : undefined)
const replace = (index: number, part: Filter | undefined): void =>
  update(part ? parts.value.map((item, at) => at === index ? part : item) : parts.value.filter((_, at) => at !== index))

/** The condition with a value that fits it, so that the filter is never in between two states. */
const conditionFor = (property: BaseProperty, operator?: string, value?: Json): Condition => {
  const kind = kindOf(property.type)!
  const operators: readonly string[] = OPERATORS[kind]
  const name = operator && operators.includes(operator) ? operator : kind === 'option' ? 'any_of' : kind === 'list' ? 'contains' : operators[0]!
  if (name === 'empty' || name === 'not_empty') return { property: property.id, operator: name }
  return { property: property.id, operator: name, ...(value === undefined ? {} : { value }) }
}

const operatorsOf = (condition: Condition): readonly string[] => {
  const kind = kindOf(propertyOf(condition)?.type ?? '')
  return kind ? OPERATORS[kind] : []
}

type Control = 'none' | 'text' | 'number' | 'check' | 'day' | 'days' | 'window' | 'option' | 'options' | 'reference'
const controlOf = (condition: Condition): Control => {
  const property = propertyOf(condition)
  const kind = kindOf(property?.type ?? '')
  const { operator } = condition
  if (operator === 'empty' || operator === 'not_empty') return 'none'
  if (kind === 'checkbox') return 'check'
  if (kind === 'number') return 'number'
  if (kind === 'date') return operator === 'within' ? 'window' : operator === 'between' ? 'days' : 'day'
  const several = ['any_of', 'none_of', 'all_of'].includes(operator)
  if (property && optionsOf(property).length) return several ? 'options' : 'option'
  if (kind === 'list' && property?.type !== 'multi_select') return 'reference'
  return 'text'
}

const setProperty = (index: number, id: string): void => {
  const property = choices.value.find((item) => item.id === id)
  if (property) replace(index, conditionFor(property))
}
const setOperator = (index: number, condition: Condition, operator: string): void => {
  const property = propertyOf(condition)
  if (!property) return
  const before = controlOf(condition)
  const after = controlOf({ ...condition, operator })
  const value = before === after ? condition.value
    : before === 'option' && after === 'options' ? [condition.value as string].filter(Boolean)
      : before === 'options' && after === 'option' ? (condition.value as string[] | undefined)?.[0] : undefined
  replace(index, conditionFor(property, operator, value as Json | undefined))
}
const setValue = (index: number, condition: Condition, value: Json | undefined): void =>
  replace(index, { property: condition.property, operator: condition.operator, ...(value === undefined || value === '' ? {} : { value }) })
const setNumber = (index: number, condition: Condition, input: string): void => {
  const number = Number(input)
  setValue(index, condition, input.trim() && Number.isFinite(number) ? number : undefined)
}
const setDay = (index: number, condition: Condition, at: 0 | 1, day: string): void => {
  const [from = '', to = ''] = (condition.value as string[] | undefined) ?? []
  setValue(index, condition, at === 0 ? [day, to || day] : [from || day, day])
}
const toggleOption = (index: number, condition: Condition, id: string): void => {
  const chosen = (condition.value as string[] | undefined) ?? []
  setValue(index, condition, chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id])
}
/** People, pages and files that some row on the screen refers to. */
const referencesFor = (property: BaseProperty): { id: string; name: string }[] => {
  const { users, pages, files } = props.references
  if (property.type === 'page' || property.type === 'relation') return Object.entries(pages).map(([id, { title }]) => ({ id, name: title }))
  if (property.type === 'file') return Object.entries(files).map(([id, { name }]) => ({ id, name }))
  const others = Object.entries(users).filter(([id]) => id !== auth.user?.id).map(([id, { name }]) => ({ id, name }))
  return [{ id: 'me', name: t('baseMe') }, ...others]
}
</script>

<template>
  <div class="grid gap-2" :class="depth ? 'rounded border border-[var(--c-border)] p-2' : ''">
    <label v-if="parts.length > 1" class="flex items-center gap-2">
      <span>{{ t('baseFilterJoin') }}</span>
      <select class="input w-auto" :value="joiner" @change="update(parts, ($event.target as HTMLSelectElement).value as 'and' | 'or')">
        <option value="and">{{ t('baseFilterAll') }}</option>
        <option value="or">{{ t('baseFilterAny') }}</option>
      </select>
    </label>
    <p v-if="!parts.length" class="text-[var(--c-text-muted)]">{{ t('baseNoFilter') }}</p>

    <div v-for="(part, index) in parts" :key="index" class="flex items-start gap-2">
      <BaseFilterEditor v-if="!('property' in part)" class="min-w-0 flex-1" :model-value="part" :properties="properties" :references="references" :depth="depth + 1" @update:model-value="replace(index, $event)" />
      <div v-else class="flex min-w-0 flex-1 flex-wrap gap-2">
        <select class="input min-w-28 flex-1" :value="part.property" :aria-label="t('baseProperty')" @change="setProperty(index, ($event.target as HTMLSelectElement).value)">
          <option v-for="property in choices" :key="property.id" :value="property.id">{{ property.name }}</option>
        </select>
        <select class="input min-w-28 flex-1" :value="part.operator" :aria-label="t('baseCondition')" @change="setOperator(index, part, ($event.target as HTMLSelectElement).value)">
          <option v-for="operator in operatorsOf(part)" :key="operator" :value="operator">{{ operatorLabel(operator) }}</option>
        </select>
        <template v-if="controlOf(part) === 'options'">
          <fieldset class="flex basis-full flex-wrap gap-x-3 gap-y-1" :aria-label="t('baseFilterValue')">
            <label v-for="option in optionsOf(propertyOf(part)!)" :key="option.id" class="flex items-center gap-1.5">
              <input type="checkbox" :checked="(part.value as string[] | undefined)?.includes(option.id)" @change="toggleOption(index, part, option.id)" />
              <span class="base-option" :data-color="option.color">{{ option.name }}</span>
            </label>
          </fieldset>
        </template>
        <select v-else-if="controlOf(part) === 'option'" class="input min-w-28 flex-1" :value="part.value ?? ''" :aria-label="t('baseFilterValue')" @change="setValue(index, part, ($event.target as HTMLSelectElement).value)">
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="option in optionsOf(propertyOf(part)!)" :key="option.id" :value="option.id">{{ option.name }}</option>
        </select>
        <select
          v-else-if="controlOf(part) === 'reference'" class="input min-w-28 flex-1" :aria-label="t('baseFilterValue')"
          :value="Array.isArray(part.value) ? part.value[0] ?? '' : part.value ?? ''"
          @change="setValue(index, part, ['any_of', 'none_of', 'all_of'].includes(part.operator) ? [($event.target as HTMLSelectElement).value] : ($event.target as HTMLSelectElement).value)"
        >
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="item in referencesFor(propertyOf(part)!)" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
        <select v-else-if="controlOf(part) === 'check'" class="input min-w-28 flex-1" :value="part.value === undefined ? '' : String(part.value)" :aria-label="t('baseFilterValue')" @change="setValue(index, part, ($event.target as HTMLSelectElement).value === 'true')">
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option value="true">{{ t('baseChecked') }}</option>
          <option value="false">{{ t('baseUnchecked') }}</option>
        </select>
        <select v-else-if="controlOf(part) === 'window'" class="input min-w-28 flex-1" :value="part.value ?? ''" :aria-label="t('baseFilterValue')" @change="setValue(index, part, ($event.target as HTMLSelectElement).value)">
          <option value="" disabled>{{ t('baseChooseValue') }}</option>
          <option v-for="window in DATE_WINDOWS" :key="window" :value="window">{{ t(windowLabels[window]) }}</option>
        </select>
        <input v-else-if="controlOf(part) === 'day'" class="input min-w-28 flex-1" type="date" :value="part.value ?? ''" :aria-label="t('baseFilterValue')" @change="setValue(index, part, ($event.target as HTMLInputElement).value)" />
        <span v-else-if="controlOf(part) === 'days'" class="flex basis-full flex-wrap gap-2">
          <input class="input min-w-28 flex-1" type="date" :value="(part.value as string[] | undefined)?.[0] ?? ''" :aria-label="t('baseDateStart')" @change="setDay(index, part, 0, ($event.target as HTMLInputElement).value)" />
          <input class="input min-w-28 flex-1" type="date" :value="(part.value as string[] | undefined)?.[1] ?? ''" :aria-label="t('baseDateEnd')" @change="setDay(index, part, 1, ($event.target as HTMLInputElement).value)" />
        </span>
        <input v-else-if="controlOf(part) === 'number'" class="input min-w-28 flex-1" inputmode="decimal" :value="part.value ?? ''" :aria-label="t('baseFilterValue')" @change="setNumber(index, part, ($event.target as HTMLInputElement).value)" />
        <input v-else-if="controlOf(part) === 'text'" class="input min-w-28 flex-1" :value="Array.isArray(part.value) ? part.value.join(', ') : part.value ?? ''" :aria-label="t('baseFilterValue')" @change="setValue(index, part, ($event.target as HTMLInputElement).value)" />
      </div>
      <button class="btn-ghost" type="button" :aria-label="t('baseRemoveCondition', { number: index + 1 })" @click="replace(index, undefined)">×</button>
    </div>

    <div class="flex flex-wrap gap-2">
      <button class="btn-ghost" type="button" @click="update([...parts, conditionFor(choices[0]!)])">{{ t('baseAddCondition') }}</button>
      <button v-if="depth < QUERY_LIMITS.depth - 1" class="btn-ghost" type="button" @click="update([...parts, { [joiner === 'and' ? 'or' : 'and']: [conditionFor(choices[0]!)] } as unknown as Filter])">{{ t('baseAddConditionGroup') }}</button>
    </div>
  </div>
</template>
