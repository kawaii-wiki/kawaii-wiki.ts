<script setup lang="ts">
/** A row beside its table: its title, all of its properties, and the text of its page. */
import { computed, ref, watch } from 'vue'
import type { BaseProperty, Json } from '@kawaii-wiki/core'
import { Api, type BaseReferences, type Page } from '@/lib/api'
import type { BaseState } from '@/composables/useBase'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'
import { textWithoutTitle } from '@/lib/pageText'
import ModalDialog from '@/components/ModalDialog.vue'
import Skeleton from '@/components/Skeleton.vue'
import BaseRowProperties from './BaseRowProperties.vue'

const props = defineProps<{ state: BaseState; rowId: string | null }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { markdownFeatures } = useMarkdownFeatures()

const row = computed(() => props.rowId ? props.state.findRow(props.rowId) : undefined)
const saverFor = (rowId: string) => (property: BaseProperty, value: Json, expected: Json, names?: BaseReferences): Promise<string | null> =>
  props.state.saveValue(rowId, property.id, value, expected, names)
const page = ref<Page | null>(null)
const text = computed(() => page.value ? textWithoutTitle(page.value).trim() : '')
const error = ref<string | null>(null)
// The row can leave the view while it is open, for example when its status no longer passes the filter.
watch(row, (now) => { if (props.rowId && !now && !props.state.loading.value) emit('close') })
watch(() => row.value?.path, async (path) => {
  page.value = null
  error.value = null
  if (!path) return
  try {
    const found = await Api.getPage(path)
    if (row.value?.path === path) page.value = found
  } catch (cause) {
    if (row.value?.path === path) error.value = friendlyError(cause)
  }
}, { immediate: true })

/** The title as it was when its field was entered. */
const titleSeen = ref<string>()
</script>

<template>
  <ModalDialog
    :open="Boolean(row)" :title="row?.title ?? ''" container-class="justify-end"
    panel-class="h-full w-full max-w-xl overflow-y-auto border-l border-[var(--c-border)] bg-[var(--c-surface)] p-4" @close="emit('close')"
  >
    <div v-if="row" class="grid gap-4">
      <div class="flex flex-wrap items-center justify-end gap-2">
        <RouterLink class="btn-ghost" :to="`/${row.path}`">{{ t('baseOpenPage') }}</RouterLink>
        <RouterLink v-if="row.canEdit" class="btn-ghost" :to="`/_edit/${row.path}`">{{ t('editPage') }}</RouterLink>
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
      </div>
      <input
        v-if="row.canEdit" class="input text-xl font-semibold" :value="row.title" :aria-label="t('baseTitle')" maxlength="200"
        @focus="titleSeen = row.title" @change="state.setTitle(row.id, ($event.target as HTMLInputElement).value, titleSeen)"
        @keydown.enter="($event.target as HTMLInputElement).blur()"
      />
      <h2 v-else class="text-xl font-semibold">{{ row.title }}</h2>
      <BaseRowProperties
        :key="row.id" :base-id="state.base.value!.id" :properties="state.base.value!.properties" :row="row" :references="state.references.value"
        :save="saverFor(row.id)" :press="(property) => state.pressButton(row!.id, property)" :layout="state.base.value!.rowLayout"
        :arrange="state.base.value!.canEdit && !state.base.value!.locked ? state.arrangeRows : undefined"
      />
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <Skeleton v-else-if="!page" :label="t('loading')" :lines="3" />
      <div v-else-if="text" v-markdown-enhance="markdownFeatures" class="prose max-w-none border-t border-[var(--c-border)] pt-4 dark:prose-invert" v-html="text"></div>
      <p v-else class="text-sm text-[var(--c-text-muted)]">{{ t('baseEmptyPage') }}</p>
    </div>
  </ModalDialog>
</template>
