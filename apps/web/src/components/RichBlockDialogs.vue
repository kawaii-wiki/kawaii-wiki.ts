<script setup lang="ts">
/** The dialogs for what the editors cannot type in place: labels, dates, emoji, cards and diagrams. */
import { computed, defineAsyncComponent, nextTick, reactive, ref, watch } from 'vue'
import {
  dateMarkdown,
  embedMarkdown,
  readEmbedMarkdown,
  RICH_COLORS,
  searchEmoji,
  statusMarkdown,
  syncedReferenceMarkdown,
  updateEmbedMarkdown,
  type RichColor,
  type SyncedRef,
} from '@kawaii-wiki/core'
import ModalDialog from './ModalDialog.vue'
import SyncedInsertDialog from './SyncedInsertDialog.vue'
import { useSyncedEditing } from '@/composables/useSyncedEditing'
import type { RichRequest } from '@/composables/useRichBlocks'
import { Api } from '@/lib/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { linkPreviewToEmbedFence } from '@/lib/linkPreview'

const DiagramDialog = defineAsyncComponent(() => import('./DiagramDialog.vue'))
const synced = useSyncedEditing()

const props = defineProps<{ request: RichRequest | null; folder?: string; drawioUrl: string }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const COLOR_NAMES: Readonly<Record<RichColor, MessageKey>> = {
  gray: 'colorGray', blue: 'colorBlue', green: 'colorGreen', yellow: 'colorYellow', red: 'colorRed', purple: 'colorPurple',
}

const status = reactive({ text: '', color: 'gray' as RichColor })
const date = ref('')
const query = ref('')
const card = reactive({ url: '', title: '', description: '', frame: false })
const busy = ref(false)
const problem = ref('')

watch(() => props.request, (request) => {
  problem.value = ''
  busy.value = false
  if (request?.kind === 'status') Object.assign(status, { text: request.text, color: request.color })
  else if (request?.kind === 'date') date.value = request.date
  else if (request?.kind === 'emoji') query.value = ''
  else if (request?.kind === 'card') Object.assign(card, request.source ? readEmbedMarkdown(request.source) : { url: '', title: '', description: '', frame: false })
}, { immediate: true })

const emoji = computed(() => (props.request?.kind === 'emoji' ? searchEmoji(query.value) : []))

const title = computed(() => {
  const request = props.request
  if (request?.kind === 'status') return t(request.editing ? 'editStatusTitle' : 'insertStatusTitle')
  if (request?.kind === 'date') return t(request.editing ? 'editDateTitle' : 'insertDateTitle')
  if (request?.kind === 'emoji') return t('insertEmojiTitle')
  if (request?.kind === 'card') return t(request.source ? 'editCardTitle' : 'insertCardTitle')
  return ''
})

const editing = computed(() => {
  const request = props.request
  if (request?.kind === 'card') return Boolean(request.source)
  return (request?.kind === 'status' || request?.kind === 'date') && request.editing
})

/** The dialog closes first, so that the editor can take the focus back and put the cursor. */
async function finish(apply: (value: string) => void, value: string): Promise<void> {
  emit('close')
  await nextTick()
  apply(value)
}

function chooseSynced(block: SyncedRef): void {
  if (props.request?.kind === 'synced') void finish(props.request.apply, syncedReferenceMarkdown({ page: block.page, block: block.block }))
}

/** A card without a title takes what the other page says about itself. */
async function cardMarkdown(source: string): Promise<string> {
  const input = { ...card, url: card.url.trim() }
  if (source) return updateEmbedMarkdown(source, input)
  const typed = embedMarkdown(input)
  if (!typed || input.title) return typed
  const preview = await Api.unfurl(input.url).catch(() => null)
  if (!preview) return typed
  return updateEmbedMarkdown(linkPreviewToEmbedFence(preview).trimEnd(), {
    ...input,
    url: preview.url,
    title: preview.title || preview.url,
    description: input.description || preview.description || '',
  })
}

async function submit(): Promise<void> {
  const request = props.request
  if (request?.kind === 'status') {
    const markdown = statusMarkdown(status)
    if (markdown) await finish(request.apply, markdown)
  } else if (request?.kind === 'date') {
    const markdown = dateMarkdown(date.value)
    if (markdown) await finish(request.apply, markdown)
  } else if (request?.kind === 'card') {
    busy.value = true
    const markdown = await cardMarkdown(request.source)
    busy.value = false
    if (props.request !== request) return
    if (markdown) await finish(request.apply, markdown)
    else problem.value = t('cardInvalidUrl')
  }
}
</script>

<template>
  <SyncedInsertDialog
    :open="request?.kind === 'synced'"
    :page-id="synced?.pageId()"
    @close="emit('close')"
    @choose="chooseSynced"
  />
  <DiagramDialog
    v-if="request?.kind === 'diagram'"
    :request="request"
    :folder="folder"
    :drawio-url="drawioUrl"
    @close="emit('close')"
  />
  <ModalDialog
    v-else
    :open="request !== null && request.kind !== 'synced'"
    :title="title"
    panel-class="card w-full max-w-lg max-h-full overflow-auto p-4"
    @close="emit('close')"
  >
    <form class="space-y-3" novalidate @submit.prevent="submit">
      <h2 class="text-lg font-semibold">{{ title }}</h2>

      <template v-if="request?.kind === 'status'">
        <label class="block space-y-1 text-sm">
          <span class="font-medium">{{ t('statusLabelText') }}</span>
          <input v-model="status.text" class="input" type="text" maxlength="80" required />
        </label>
        <label class="block space-y-1 text-sm">
          <span class="font-medium">{{ t('colorLabel') }}</span>
          <select v-model="status.color" class="input">
            <option v-for="color in RICH_COLORS" :key="color" :value="color">{{ t(COLOR_NAMES[color]) }}</option>
          </select>
        </label>
        <p v-if="status.text.trim()"><span class="kw-status" :class="`kw-status-${status.color}`">{{ status.text }}</span></p>
      </template>

      <label v-else-if="request?.kind === 'date'" class="block space-y-1 text-sm">
        <span class="font-medium">{{ t('toolbarDate') }}</span>
        <input v-model="date" class="input" type="date" required />
      </label>

      <template v-else-if="request?.kind === 'emoji'">
        <input v-model="query" class="input" type="search" :aria-label="t('emojiSearch')" :placeholder="t('emojiSearch')" @keydown.enter.prevent="emoji[0] && finish(request.apply, emoji[0].emoji)" />
        <div v-if="emoji.length" class="flex max-h-64 flex-wrap gap-1 overflow-auto">
          <button
            v-for="entry in emoji"
            :key="entry.name"
            class="btn-ghost h-10 w-10 justify-center p-0 text-xl"
            type="button"
            :aria-label="entry.name"
            :title="`:${entry.name}:`"
            @click="finish(request.apply, entry.emoji)"
          >{{ entry.emoji }}</button>
        </div>
        <p v-else class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('emojiNone') }}</p>
      </template>

      <template v-else-if="request?.kind === 'card'">
        <label class="block space-y-1 text-sm">
          <span class="font-medium">{{ t('cardUrl') }}</span>
          <input v-model="card.url" class="input" type="url" required placeholder="https://..." />
        </label>
        <label class="block space-y-1 text-sm">
          <span class="font-medium">{{ t('cardTitle') }}</span>
          <input v-model="card.title" class="input" type="text" maxlength="300" />
        </label>
        <label class="block space-y-1 text-sm">
          <span class="font-medium">{{ t('description') }}</span>
          <textarea v-model="card.description" class="input min-h-20" maxlength="600"></textarea>
        </label>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="card.frame" class="mt-1" type="checkbox" aria-describedby="card-frame-hint" />
          <span>{{ t('cardFrame') }}</span>
        </label>
        <p id="card-frame-hint" class="text-xs text-[var(--c-text-muted)]">{{ t('cardFrameHint') }}</p>
      </template>

      <p v-if="problem" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ problem }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('cancel') }}</button>
        <button v-if="request?.kind !== 'emoji'" class="btn-primary" type="submit" :disabled="busy">
          {{ editing ? t('save') : t('insert') }}
        </button>
      </div>
    </form>
  </ModalDialog>
</template>
