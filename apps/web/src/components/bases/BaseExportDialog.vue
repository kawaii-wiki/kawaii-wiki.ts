<script setup lang="ts">
/** Saves the rows of a view as CSV. What a file cannot carry is said before. */
import { computed, ref, watch } from 'vue'
import { type BaseProperty, csvLoss } from '@kawaii-wiki/core'
import { Api, type CsvExportBody } from '@/lib/api'
import { downloadBlob } from '@/lib/download'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{
  open: boolean
  base: { readonly id: string; readonly name: string }
  /** The properties that the view shows, in its order. */
  properties: readonly BaseProperty[]
  selection: Omit<CsvExportBody, 'columns'>
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const busy = ref(false)
const error = ref<string | null>(null)
watch(() => props.open, () => { error.value = null })

const namesOf = (loss: ReturnType<typeof csvLoss>): string =>
  props.properties.filter(({ type }) => csvLoss(type) === loss).map(({ name }) => name).join(t('listSeparator'))
const byName = computed(() => namesOf('name-only'))
const notRead = computed(() => namesOf('not-read'))
const limited = computed(() => props.properties.filter((property) => property.limited).map(({ name }) => name).join(t('listSeparator')))

const save = async (): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    const columns = props.properties.map(({ id }) => id)
    downloadBlob(await Api.bases.exportCsv(props.base.id, { ...props.selection, columns }), `${props.base.name}.csv`)
    emit('close')
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="t('baseExport')" @close="emit('close')">
    <form class="grid gap-4 text-sm" @submit.prevent="save">
      <h2 class="text-lg font-semibold">{{ t('baseExport') }}</h2>
      <p>{{ t('baseExportExplain') }}</p>
      <div class="grid gap-1">
        <h3 class="font-semibold">{{ t('baseExportLoss') }}</h3>
        <ul class="list-disc pl-5">
          <li v-if="byName">{{ t('baseExportLossNames', { names: byName }) }}</li>
          <li v-if="notRead">{{ t('baseExportLossFixed', { names: notRead }) }}</li>
          <li>{{ t('baseExportLossPages') }}</li>
        </ul>
      </div>
      <p v-if="limited" class="text-amber-800 dark:text-amber-200">{{ t('baseAccessExport', { names: limited }) }}</p>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy">{{ busy ? t('loading') : t('baseExportDownload') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
