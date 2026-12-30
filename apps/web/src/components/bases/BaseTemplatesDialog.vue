<script setup lang="ts">
/** What new rows of a Base can start from. */
import { computed, ref, shallowRef, watch } from 'vue'
import { type BaseProperty, type Json, isEditableType } from '@kawaii-wiki/core'
import { Api, type BaseReferences, type BaseRowView, type BaseTemplates } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import FormField from '@/components/FormField.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import BaseRowProperties from './BaseRowProperties.vue'

type Template = BaseTemplates['templates'][number]
const props = defineProps<{ open: boolean; state: BaseState }>()
const emit = defineEmits<{ close: []; added: [rowId: string] }>()
const { t } = useI18n()

const base = computed(() => props.state.base.value!)
const NONE: BaseReferences = { users: {}, pages: {}, files: {} }
const templates = shallowRef<Template[] | null>(null)
const references = shallowRef<BaseReferences>(NONE)
const error = ref<string | null>(null)
const busy = ref(false)
/** The one that is being written. Without an id it is a new one. */
const draft = ref<{ id: string | null; name: string; title: string; content: string } | null>(null)
// Replaced as a whole; looking into the values is too deep for the types.
const values = shallowRef<Record<string, Json>>({})
const deleting = ref<string | null>(null)

const fillable = computed(() => base.value.properties.filter(({ type }) => type === 'relation' || (isEditableType(type) && type !== 'file')))
const asRow = computed(() => ({
  id: 'template', path: base.value.page.path, title: draft.value?.name ?? '', icon: '', values: values.value, version: 0, canEdit: true, updatedAt: 0,
}) as unknown as BaseRowView)

const merge = (next: BaseReferences): void => {
  references.value = {
    users: { ...references.value.users, ...next.users }, pages: { ...references.value.pages, ...next.pages }, files: { ...references.value.files, ...next.files },
  }
}
const run = async (work: () => Promise<void>): Promise<void> => {
  busy.value = true
  error.value = null
  try {
    await work()
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    busy.value = false
  }
}
const load = (): Promise<void> => run(async () => {
  const found = await Api.bases.templates(base.value.id)
  templates.value = found.templates
  merge(found.references)
})
watch(() => props.open, (open) => {
  if (!open) return
  templates.value = null
  draft.value = null
  deleting.value = null
  void load()
}, { immediate: true })

const edit = (template: Template | null): void => {
  error.value = null
  values.value = { ...template?.values }
  draft.value = { id: template?.id ?? null, name: template?.name ?? '', title: template?.title ?? '', content: template?.content ?? '' }
}
const setValue = (property: BaseProperty, value: Json, _: Json, names?: BaseReferences): Promise<string | null> => {
  const next = { ...values.value }
  if (value === null) delete next[property.id]
  else next[property.id] = value
  values.value = next
  if (names) merge(names)
  return Promise.resolve(null)
}
const save = (): Promise<void> => run(async () => {
  const { id, name, title, content } = draft.value!
  const body = { name, title, content, values: values.value }
  await (id ? Api.bases.updateTemplate(base.value.id, id, body) : Api.bases.addTemplate(base.value.id, body))
  draft.value = null
  await load()
})
const remove = (template: Template): Promise<void> => run(async () => {
  await Api.bases.removeTemplate(base.value.id, template.id)
  deleting.value = null
  // The Base no longer has it as its default.
  if (base.value.defaultTemplate === template.id) await props.state.acceptBase(await Api.bases.get(base.value.id))
  await load()
})
const setDefault = (template: Template): Promise<void> => run(async () => {
  const defaultTemplate = base.value.defaultTemplate === template.id ? null : template.id
  await props.state.acceptBase(await Api.bases.update(base.value.id, { defaultTemplate }))
})
/** A template holds no buttons. */
const noPress = (): Promise<void> => Promise.resolve()
const addRow = async (template: Template): Promise<void> => {
  busy.value = true
  const row = await props.state.addRow(template.title || template.name, {}, undefined, template.id)
  busy.value = false
  if (row) emit('added', row.id)
}
</script>

<template>
  <ModalDialog :open="open" :title="t('baseTemplates')" panel-class="card max-h-[calc(100vh-2rem)] w-full max-w-lg overflow-y-auto p-4" @close="emit('close')">
    <div v-if="!draft" class="grid gap-4 text-sm">
      <h2 class="text-lg font-semibold">{{ t('baseTemplates') }}</h2>
      <p class="text-[var(--c-text-muted)]">{{ t('baseTemplatesExplain') }}</p>
      <p v-if="templates && !templates.length">{{ t('baseNoTemplates') }}</p>
      <ul v-if="templates?.length" class="grid divide-y divide-[var(--c-border)] rounded-md border border-[var(--c-border)]">
        <li v-for="template in templates" :key="template.id" class="grid gap-2 p-3">
          <p class="break-words">
            <span class="font-medium">{{ template.name }}</span>
            <span v-if="base.defaultTemplate === template.id" class="text-[var(--c-text-muted)]"> ({{ t('baseDefaultTemplate') }})</span>
          </p>
          <div v-if="deleting === template.id" class="flex flex-wrap items-center gap-2" role="alert">
            <span class="mr-auto">{{ t('baseDeleteTemplateConfirm', { name: template.name }) }}</span>
            <button class="btn-ghost" type="button" @click="deleting = null">{{ t('cancel') }}</button>
            <button class="btn-danger-solid" type="button" :disabled="busy" @click="remove(template)">{{ t('baseDeleteTemplate') }}</button>
          </div>
          <div v-else class="flex flex-wrap gap-1">
            <button class="btn-ghost" type="button" :disabled="busy" :aria-label="t('baseAddRowFrom', { name: template.name })" @click="addRow(template)">{{ t('baseAddFromTemplate') }}</button>
            <button class="btn-ghost" type="button" :aria-label="t('baseEditTemplate', { name: template.name })" @click="edit(template)">{{ t('edit') }}</button>
            <button class="btn-ghost" type="button" :disabled="busy" :aria-pressed="base.defaultTemplate === template.id" @click="setDefault(template)">
              {{ base.defaultTemplate === template.id ? t('baseUnsetDefaultTemplate') : t('baseSetDefaultTemplate') }}
            </button>
            <button class="btn-ghost text-red-700 dark:text-red-400" type="button" @click="deleting = template.id">{{ t('baseDeleteTemplate') }}</button>
          </div>
        </li>
      </ul>
      <p v-if="error" class="text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
        <button class="btn-primary" type="button" :disabled="!templates" @click="edit(null)">{{ t('baseNewTemplate') }}</button>
      </div>
    </div>
    <form v-else class="grid gap-4" @submit.prevent="save">
      <h2 class="text-lg font-semibold">{{ draft.id ? t('baseEditTemplate', { name: draft.name }) : t('baseNewTemplate') }}</h2>
      <FormField :label="t('name')" for-id="base-template-name"><input id="base-template-name" v-model="draft.name" class="input" required maxlength="200" /></FormField>
      <FormField :label="t('baseTemplateRowTitle')" :hint="t('baseTemplateRowTitleHint')" for-id="base-template-title">
        <input id="base-template-title" v-model="draft.title" class="input" maxlength="200" />
      </FormField>
      <FormField :label="t('baseTemplateContent')" :hint="t('baseTemplateContentHint')" for-id="base-template-content">
        <textarea id="base-template-content" v-model="draft.content" class="input min-h-32 font-mono" rows="6" maxlength="100000"></textarea>
      </FormField>
      <fieldset v-if="fillable.length" class="grid gap-1">
        <legend class="mb-1.5 text-sm font-medium">{{ t('baseProperties') }}</legend>
        <BaseRowProperties :base-id="base.id" :properties="fillable" :row="asRow" :references="references" :save="setValue" :press="noPress" />
      </fieldset>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="draft = null">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="busy">{{ busy ? t('saving') : t('save') }}</button>
      </div>
    </form>
  </ModalDialog>
</template>
