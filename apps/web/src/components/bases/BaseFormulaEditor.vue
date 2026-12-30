<script setup lang="ts">
/** The text of a formula, with what is wrong with it and what could be written next. */
import { computed, nextTick, ref } from 'vue'
import { type Completion, type FormulaDiagnostic, type FormulaProperty, checkFormula, completeFormula } from '@kawaii-wiki/core'
import { formulaTypeLabel } from '@/lib/bases'
import { useI18n } from '@/lib/i18n'

const props = defineProps<{ modelValue: string; properties: readonly FormulaProperty[] }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const { t } = useI18n()

/** How many suggestions are listed at once. */
const SHOWN = 30

const field = ref<HTMLTextAreaElement | null>(null)
const cursor = ref(0)
const open = ref(false)
/** Asked for with the keyboard, also where no word is being typed. */
const asked = ref(false)
const active = ref(0)

const checked = computed(() => props.modelValue.trim() ? checkFormula(props.modelValue, props.properties) : null)
const completion = computed(() => completeFormula(props.modelValue, cursor.value, props.properties))
const options = computed(() => open.value && (asked.value || completion.value.to > completion.value.from) ? completion.value.options.slice(0, SHOWN) : [])

const describe = ({ code, from, to, name, expected, found }: FormulaDiagnostic): string => {
  const text = props.modelValue.slice(from, to).slice(0, 60)
  switch (code) {
    case 'syntax': return text ? t('baseFormulaSyntax', { text }) : t('baseFormulaIncomplete')
    case 'too_long': case 'too_complex': return t('baseFormulaTooLong')
    case 'unknown_function': return t('baseFormulaUnknownFunction', { name: name ?? text })
    case 'arguments': return t('baseFormulaArguments', { signature: expected ?? name ?? text })
    case 'unknown_property': return t('baseFormulaUnknownProperty', { name: name ?? text })
    case 'unusable_property': return t('baseFormulaUnusable', { name: name ?? text })
    case 'unit': return t('baseFormulaUnit', { name: name ?? text })
    case 'type': return t('baseFormulaWrongType', {
      text, expected: formulaTypeLabel((expected ?? 'any') as never), found: formulaTypeLabel((found ?? 'any') as never),
    })
  }
}

const place = (): void => { cursor.value = field.value?.selectionStart ?? props.modelValue.length }
const onInput = (): void => {
  emit('update:modelValue', field.value!.value)
  place()
  open.value = true
  asked.value = false
  active.value = 0
}
const close = (): void => {
  open.value = false
  asked.value = false
}

const accept = async (option: Completion): Promise<void> => {
  const { from, to } = completion.value
  emit('update:modelValue', props.modelValue.slice(0, from) + option.insert + props.modelValue.slice(to))
  close()
  await nextTick()
  field.value?.focus()
  field.value?.setSelectionRange(from + option.cursor, from + option.cursor)
  cursor.value = from + option.cursor
}

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === ' ' && event.ctrlKey) {
    event.preventDefault()
    place()
    open.value = true
    asked.value = true
    active.value = 0
    return
  }
  // While an input method composes a word, its keys belong to it.
  if (!options.value.length || event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + options.value.length) % options.value.length
    void nextTick(() => document.getElementById(`base-formula-option-${active.value}`)?.scrollIntoView?.({ block: 'nearest' }))
  } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault()
    void accept(options.value[active.value]!)
  } else if (event.key === 'Escape') {
    // Only the list closes: the dialog behind it stays open.
    event.preventDefault()
    event.stopPropagation()
    close()
  }
}
</script>

<template>
  <div class="grid gap-1.5">
    <label class="text-sm font-medium" for="base-property-formula">{{ t('baseFormula') }}</label>
    <textarea
      id="base-property-formula" ref="field" class="input min-h-24 font-mono text-sm" rows="3" required spellcheck="false" autocomplete="off" autocapitalize="off"
      :value="modelValue" aria-autocomplete="list" aria-controls="base-formula-options" :aria-activedescendant="options.length ? `base-formula-option-${active}` : undefined"
      :aria-invalid="Boolean(checked?.diagnostics.length)" aria-describedby="base-formula-status base-formula-hint"
      @input="onInput" @keydown="onKeydown" @keyup.left="place" @keyup.right="place" @keyup.home="place" @keyup.end="place" @click="place" @blur="close"
    ></textarea>
    <ul v-show="options.length" id="base-formula-options" class="max-h-40 overflow-y-auto rounded-md border border-[var(--c-border)]" role="listbox" :aria-label="t('baseFormulaSuggestions')">
      <li
        v-for="(option, index) in options" :id="`base-formula-option-${index}`" :key="`${option.kind}:${option.label}`" role="option"
        class="cursor-pointer break-words px-2 py-1 font-mono text-sm" :class="index === active ? 'bg-[var(--c-surface-muted)]' : ''" :aria-selected="index === active"
        @mousedown.prevent @click="accept(option)"
      >{{ option.kind === 'property' ? `prop("${option.label}")` : option.label }}</li>
    </ul>
    <div id="base-formula-status" class="text-sm" aria-live="polite">
      <ul v-if="checked?.diagnostics.length" class="grid gap-1 text-red-700 dark:text-red-400">
        <li v-for="(diagnostic, index) in checked.diagnostics.slice(0, 5)" :key="index" class="break-words">{{ describe(diagnostic) }}</li>
      </ul>
      <p v-else-if="checked" class="text-[var(--c-text-muted)]">{{ t('baseFormulaGives', { type: formulaTypeLabel(checked.type) }) }}</p>
    </div>
    <p id="base-formula-hint" class="text-xs text-[var(--c-text-muted)]">{{ t('baseFormulaHint') }}</p>
  </div>
</template>
