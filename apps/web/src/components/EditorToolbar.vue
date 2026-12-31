<script setup lang="ts">
import { useI18n } from '@/lib/i18n'
import type { EditorAction } from '@/lib/editorActions'

const props = defineProps<{
  actions: readonly EditorAction[]
  busyId?: string
  disabledIds?: readonly string[]
}>()

const { t } = useI18n()
const groups = ['text', 'insert', 'media'] as const
const inGroup = (group: EditorAction['group']): EditorAction[] => props.actions.filter((action) => action.group === group)
</script>

<template>
  <div class="editor-toolbar" :aria-label="t('toolbarInsert')">
    <div v-for="group in groups" :key="group" class="editor-toolbar-group">
      <span class="editor-toolbar-label">{{ group === 'text' ? t('toolbarText') : group === 'media' ? t('toolbarMedia') : t('toolbarInsert') }}</span>
      <button
        v-for="action in inGroup(group)"
        :key="action.id"
        class="btn-ghost editor-tool"
        type="button"
        :data-tooltip="t(action.detail)"
        :title="t(action.label)"
        :aria-label="t(action.label)"
        :disabled="disabledIds?.includes(action.id)"
        @mousedown.prevent
        @click="action.run"
      >
        <span v-if="action.icon" class="editor-tool-icon" aria-hidden="true">{{ action.icon }}</span>
        <span>{{ busyId === action.id ? t('uploading') : t(action.label) }}</span>
      </button>
    </div>
    <slot />
  </div>
</template>
