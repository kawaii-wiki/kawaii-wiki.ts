<script setup lang="ts">
/** Puts a Base into the text of a page: a new one, or another view of one that exists. */
import { computed, ref, shallowRef, watch } from 'vue'
import { Api, type BaseDetail, type BaseSummary } from '@/lib/api'
import { starterProperties } from '@/lib/bases'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{ open: boolean; page: string }>()
const emit = defineEmits<{ close: []; insert: [markdown: string] }>()
const { t } = useI18n()

const source = ref<'new' | 'existing'>('new')
const name = ref('')
const bases = shallowRef<BaseSummary[]>([])
const baseId = ref('')
const chosen = shallowRef<BaseDetail | null>(null)
const viewId = ref('')
/** A form belongs to the Base itself; no page takes a copy of it. */
const canCopy = ({ type }: { readonly type: string }): boolean => type !== 'form'
const busy = ref(false)
const error = ref<string | null>(null)
const ready = computed(() => source.value === 'new' ? Boolean(name.value.trim()) : Boolean(chosen.value && viewId.value))

watch(() => props.open, async (open) => {
  if (!open) return
  source.value = 'new'
  name.value = ''
  baseId.value = ''
  error.value = null
  try {
    // A view on a page belongs to its Base, so only somebody who may change the Base can add one.
    bases.value = (await Api.bases.list()).filter(({ canEdit }) => canEdit)
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}, { immediate: true })
watch(baseId, async (id) => {
  chosen.value = null
  viewId.value = ''
  if (!id) return
  try {
    const found = await Api.bases.get(id)
    if (baseId.value !== id) return
    chosen.value = found
    viewId.value = found.views.find(canCopy)?.id ?? ''
  } catch (cause) {
    error.value = friendlyError(cause)
  }
})

const insert = async (): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    let id: string
    if (source.value === 'new') {
      const base = await Api.bases.create({ page: props.page, name: name.value.trim(), kind: 'inline', viewName: t('baseTable'), properties: starterProperties() })
      id = base.views[0]!.id
    } else {
      const from = chosen.value!.views.find((view) => view.id === viewId.value)!
      id = (await Api.bases.addView(chosen.value!.id, { name: from.name, page: props.page, copyOf: from.id })).id
    }
    emit('insert', `\`\`\`base\nview: ${id}\n\`\`\`\n`)
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog :open="open" :title="t('baseInsert')" @close="emit('close')">
    <form class="grid gap-4" @submit.prevent="insert">
      <h2 class="text-lg font-semibold">{{ t('baseInsert') }}</h2>
      <fieldset class="grid gap-2 text-sm">
        <legend class="sr-only">{{ t('baseInsert') }}</legend>
        <label class="flex items-center gap-2"><input v-model="source" type="radio" value="new" name="base-source" />{{ t('baseInsertNew') }}</label>
        <label class="flex items-center gap-2"><input v-model="source" type="radio" value="existing" name="base-source" :disabled="!bases.length" />{{ t('baseInsertExisting') }}</label>
      </fieldset>
      <FormField v-if="source === 'new'" :label="t('name')" :hint="t('baseInsertNewHint')" for-id="base-insert-name">
        <input id="base-insert-name" v-model="name" class="input" required maxlength="200" />
      </FormField>
      <template v-else>
        <FormField :label="t('baseName')" for-id="base-insert-base">
          <select id="base-insert-base" v-model="baseId" class="input" required>
            <option value="" disabled>{{ t('baseChooseValue') }}</option>
            <option v-for="base in bases" :key="base.id" :value="base.id">{{ base.name }} (/{{ base.page.path }})</option>
          </select>
        </FormField>
        <FormField v-if="chosen" :label="t('baseStartFromView')" :hint="t('baseInsertExistingHint')" for-id="base-insert-view">
          <select id="base-insert-view" v-model="viewId" class="input" required><option v-for="view in chosen.views.filter(canCopy)" :key="view.id" :value="view.id">{{ view.name }}</option></select>
        </FormField>
      </template>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="!ready || busy">{{ busy ? t('saving') : t('insert') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
