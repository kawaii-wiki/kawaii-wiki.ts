<script setup lang="ts">
/** Turns the rows of a CSV file into rows of a Base: choose the file, match its columns, check, import. */
import { computed, ref, shallowRef, watch } from 'vue'
import {
  type BaseProperty,
  type CsvDelimiter,
  type CsvFormat,
  type CsvTable,
  CSV_DELIMITERS,
  DATE_ORDERS,
  formatCsv,
  isEditableType,
  parseCsv,
} from '@kawaii-wiki/core'
import type { BaseDetail, CsvImportAnswer } from '@/lib/api'
import { type ColumnTarget, type Encoding, type ImportProgress, ENCODINGS, NEW_TYPES, checkImport, decode, detectEncoding, guessTargets, newNames, runImport } from '@/lib/baseImport'
import { typeLabel } from '@/lib/bases'
import { downloadBlob } from '@/lib/download'
import { friendlyError, friendlyErrorMessage } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{ open: boolean; base: BaseDetail }>()
const emit = defineEmits<{ close: []; changed: [base: BaseDetail] }>()
const { t } = useI18n()

const delimiterLabels: Record<CsvDelimiter, MessageKey> = { ',': 'baseImportComma', ';': 'baseImportSemicolon', '\t': 'baseImportTab' }
const orderLabels: Record<(typeof DATE_ORDERS)[number], MessageKey> = { ymd: 'baseImportYearFirst', dmy: 'baseImportDayFirst', mdy: 'baseImportMonthFirst' }
const encodingLabels: Record<Encoding, string> = { 'utf-8': 'UTF-8', shift_jis: 'Shift_JIS', 'euc-jp': 'EUC-JP', 'utf-16le': 'UTF-16', 'windows-1252': 'Windows-1252' }

const file = shallowRef<{ readonly name: string; readonly bytes: Uint8Array } | null>(null)
const encoding = ref<Encoding>('utf-8')
const delimiter = ref<CsvDelimiter>(',')
const table = shallowRef<CsvTable | null>(null)
const targets = ref<ColumnTarget[]>([])
const dateOrder = ref<CsvFormat['dateOrder']>('ymd')
const decimal = ref<CsvFormat['decimal']>('.')
const check = shallowRef<CsvImportAnswer | null>(null)
const progress = shallowRef<ImportProgress | null>(null)
const state = ref<'choose' | 'checking' | 'running' | 'done'>('choose')
const stopping = ref(false)
const error = ref<string | null>(null)

const format = computed<CsvFormat>(() => ({ dateOrder: dateOrder.value, decimal: decimal.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }))
const reset = (): void => {
  file.value = null
  table.value = null
  targets.value = []
  check.value = null
  progress.value = null
  state.value = 'choose'
  stopping.value = false
  error.value = null
}
watch(() => props.open, (open) => { if (open) reset() }, { immediate: true })

const read = (chosen?: CsvDelimiter): void => {
  if (!file.value) return
  error.value = null
  const parsed = parseCsv(decode(file.value.bytes, encoding.value), chosen)
  if (!parsed.ok) {
    table.value = null
    error.value = friendlyErrorMessage({ kind: parsed.error.kind, message: parsed.error.message })
    return
  }
  table.value = parsed.value
  delimiter.value = parsed.value.delimiter
  // A locked Base gets no new properties, so no column is offered for one.
  const guessed = guessTargets(parsed.value, props.base.properties, format.value)
  targets.value = props.base.locked ? guessed.map((target) => target.startsWith('new:') ? '' : target) : guessed
}
const choose = async (event: Event): Promise<void> => {
  const input = (event.target as HTMLInputElement).files?.[0]
  if (!input) return
  file.value = { name: input.name, bytes: new Uint8Array(await input.arrayBuffer()) }
  encoding.value = detectEncoding(file.value.bytes)
  read()
}

const names = computed(() => table.value ? newNames(table.value.header, targets.value, props.base.properties, (number) => t('baseImportUnnamed', { number })) : [])
const columnName = (column: number): string => table.value?.header[column] || t('baseImportUnnamed', { number: column + 1 })
const examples = computed(() => table.value?.header.map((_, column) =>
  table.value!.rows.map((row) => row[column]!.trim()).filter(Boolean).slice(0, 3).map((cell) => cell.slice(0, 60)).join(' · ')) ?? [])
const properties = computed<readonly BaseProperty[]>(() => props.base.properties.filter(({ type }) => isEditableType(type) && type !== 'file'))
const typeOf = (target: ColumnTarget): string | undefined => target.startsWith('new:') ? target.slice(4) : properties.value.find(({ id }) => target === `property:${id}`)?.type
const has = (type: string): boolean => targets.value.some((target) => typeOf(target) === type)
/** Everything but a new property can be chosen for one column only. */
const isTaken = (target: ColumnTarget, column: number): boolean => targets.value.some((other, at) => at !== column && other === target)
const hasTitle = computed(() => targets.value.includes('title'))
const plan = computed(() => table.value && { table: table.value, targets: targets.value, names: names.value, format: format.value })
// What was checked is what will be imported.
watch([targets, format], () => {
  check.value = null
  error.value = null
}, { deep: true })

const newOptions = computed(() => check.value?.newOptions.flatMap((options, column) => options.length ? [{ name: columnName(column), options }] : []) ?? [])
const problems = computed(() => (progress.value ?? check.value)?.problems ?? [])
const problemCount = computed(() => (progress.value ?? check.value)?.problemCount ?? 0)
const sentence = (message: string): string => friendlyErrorMessage({ kind: 'validation', message })
const saveProblems = (): void => downloadBlob(new Blob([formatCsv([
  [t('baseImportRowNumber'), t('baseImportColumn'), t('baseImportValue'), t('baseImportProblem')],
  ...problems.value.map(({ row, column, text, message }) => [String(row), column === null ? '' : columnName(column), text, sentence(message)]),
])], { type: 'text/csv' }), `${file.value?.name.replace(/\.\w+$/, '') ?? 'import'}-problems.csv`)

const submit = async (): Promise<void> => {
  if (!plan.value || !hasTitle.value) return
  error.value = null
  try {
    if (!check.value) {
      state.value = 'checking'
      check.value = await checkImport(props.base, plan.value)
      state.value = 'choose'
      return
    }
    state.value = 'running'
    progress.value = await runImport(props.base, plan.value, check.value.newOptions, {
      changed: (base) => emit('changed', base),
      progress: (next) => { progress.value = next },
      stopped: () => stopping.value,
    })
    state.value = 'done'
  } catch (cause) {
    error.value = friendlyError(cause)
    // Rows may be there already, so this does not start again from the first one.
    state.value = state.value === 'running' ? 'done' : 'choose'
  }
  if (state.value === 'done') emit('changed', props.base)
}
const close = (): void => {
  if (state.value !== 'running') emit('close')
}
</script>

<template>
  <ModalDialog :open="open" :title="t('baseImport')" panel-class="card max-h-[calc(100vh-2rem)] w-full max-w-3xl overflow-y-auto p-4" @close="close">
    <form class="grid grid-cols-1 gap-4 text-sm" @submit.prevent="submit">
      <h2 class="text-lg font-semibold">{{ t('baseImport') }}</h2>

      <template v-if="state !== 'running' && state !== 'done'">
        <FormField :label="t('baseImportFile')" :hint="t('baseImportFileHint')" for-id="base-import-file">
          <input id="base-import-file" class="w-full min-w-0 text-sm" type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" @change="choose" />
        </FormField>
        <div v-if="file" class="flex flex-wrap gap-4">
          <FormField :label="t('baseImportEncoding')" for-id="base-import-encoding">
            <select id="base-import-encoding" v-model="encoding" class="input" @change="read()"><option v-for="item in ENCODINGS" :key="item" :value="item">{{ encodingLabels[item] }}</option></select>
          </FormField>
          <FormField :label="t('baseImportDelimiter')" for-id="base-import-delimiter">
            <select id="base-import-delimiter" v-model="delimiter" class="input" @change="read(delimiter)"><option v-for="item in CSV_DELIMITERS" :key="item" :value="item">{{ t(delimiterLabels[item]) }}</option></select>
          </FormField>
          <FormField v-if="has('date')" :label="t('baseImportDates')" for-id="base-import-dates">
            <select id="base-import-dates" v-model="dateOrder" class="input"><option v-for="order in DATE_ORDERS" :key="order" :value="order">{{ t(orderLabels[order]) }}</option></select>
          </FormField>
          <FormField v-if="has('number')" :label="t('baseImportDecimal')" for-id="base-import-decimal">
            <select id="base-import-decimal" v-model="decimal" class="input"><option value=".">1,234.5</option><option value=",">1.234,5</option></select>
          </FormField>
        </div>

        <div v-if="table" class="overflow-x-auto" role="region" tabindex="0" :aria-label="t('baseImportColumns')">
          <table class="w-full border-collapse text-left">
            <thead><tr class="border-b border-[var(--c-border)]"><th class="py-2 pr-4 font-semibold" scope="col">{{ t('baseImportColumn') }}</th><th class="py-2 pr-4 font-semibold" scope="col">{{ t('baseImportExample') }}</th><th class="py-2 font-semibold" scope="col">{{ t('baseImportTarget') }}</th></tr></thead>
            <tbody>
              <tr v-for="(_, column) in table.header" :key="column" class="border-b border-[var(--c-border)] align-top">
                <th class="max-w-48 break-words py-2 pr-4 font-medium" scope="row">{{ columnName(column) }}</th>
                <td class="max-w-72 break-words py-2 pr-4 text-[var(--c-text-muted)]">{{ examples[column] }}</td>
                <td class="py-2">
                  <select v-model="targets[column]" class="input min-w-40" :aria-label="t('baseImportTargetOf', { name: columnName(column) })">
                    <option value="">{{ t('baseImportSkip') }}</option>
                    <option value="title" :disabled="isTaken('title', column)">{{ t('baseTitle') }}</option>
                    <option value="content" :disabled="isTaken('content', column)">{{ t('baseImportContent') }}</option>
                    <optgroup v-if="properties.length" :label="t('baseImportExisting')">
                      <option v-for="property in properties" :key="property.id" :value="`property:${property.id}`" :disabled="isTaken(`property:${property.id}`, column)">{{ property.name }}</option>
                    </optgroup>
                    <optgroup v-if="!base.locked" :label="t('baseImportNew')"><option v-for="type in NEW_TYPES" :key="type" :value="`new:${type}`">{{ typeLabel(type) }}</option></optgroup>
                  </select>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="table && !hasTitle" role="status">{{ t('baseImportNeedsTitle') }}</p>
      </template>

      <section v-if="check || progress" class="grid grid-cols-1 gap-2 rounded-md border border-[var(--c-border)] p-3" aria-live="polite">
        <template v-if="progress || state === 'running'">
          <p class="font-semibold">{{ state === 'done' ? t('baseImportDone', { count: progress?.created ?? 0 }) : t('baseImportRunning', { done: progress?.done ?? 0, total: table?.rows.length ?? 0 }) }}</p>
          <progress v-if="state === 'running'" class="w-full" :value="progress?.done ?? 0" :max="table?.rows.length ?? 1" :aria-label="t('baseImport')" />
          <p v-if="state === 'done' && progress && progress.done < (table?.rows.length ?? 0)">{{ t('baseImportStopped', { row: progress.done + 1 }) }}</p>
        </template>
        <p v-else-if="check" class="font-semibold">{{ t('baseImportPlan', { count: check.created }) }}</p>
        <p v-if="(progress ?? check)?.skipped">{{ t('baseImportSkipped', { count: (progress ?? check)!.skipped }) }}</p>
        <p v-for="item in progress ? [] : newOptions" :key="item.name" class="break-words">{{ t('baseImportNewOptions', { name: item.name, options: item.options.slice(0, 20).join(t('listSeparator')) + (item.options.length > 20 ? '…' : '') }) }}</p>
        <template v-if="problemCount">
          <p>{{ t('baseImportProblems', { count: problemCount }) }}</p>
          <ul class="grid max-h-48 grid-cols-1 gap-1 overflow-y-auto" tabindex="0" :aria-label="t('baseImportProblem')">
            <li v-for="(problem, index) in problems.slice(0, 100)" :key="index" class="break-words">
              <span class="font-medium">{{ t('baseImportRow', { row: problem.row }) }}</span> {{ sentence(problem.message) }} <span v-if="problem.text" class="text-[var(--c-text-muted)]">{{ problem.text }}</span>
            </li>
          </ul>
          <button class="btn-ghost justify-self-start" type="button" @click="saveProblems">{{ t('baseImportSaveProblems') }}</button>
        </template>
      </section>

      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button v-if="state === 'running'" class="btn-ghost" type="button" :disabled="stopping" @click="stopping = true">{{ t('baseImportStop') }}</button>
        <button v-else-if="state === 'done'" class="btn-primary" type="button" @click="emit('close')">{{ t('close') }}</button>
        <template v-else>
          <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
          <button class="btn-primary" type="submit" :disabled="!table || !hasTitle || state === 'checking' || check?.created === 0">
            {{ state === 'checking' ? t('loading') : check ? t('baseImportRun', { count: check.created }) : t('baseImportCheck') }}
          </button>
        </template>
      </div>
    </form>
  </ModalDialog>
</template>
