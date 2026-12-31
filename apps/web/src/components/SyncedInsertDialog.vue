<script setup lang="ts">
/** Finds a block that another page offers, so that it can be shown here without copying anything. */
import { onBeforeUnmount, ref, watch } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Api, type FoundSyncedBlock, type FoundSyncedBlocks } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

/** `pageId` is the page being written, whose own blocks are not offered to it. */
const props = defineProps<{ open: boolean; pageId?: string }>()
const emit = defineEmits<{ close: []; choose: [block: FoundSyncedBlock] }>()

const { t } = useI18n()
const words = ref('')
const found = ref<FoundSyncedBlocks | null>(null)
const failed = ref(false)
/** Typing asks again only after a short rest, and only the last answer is shown. */
const REST_MS = 200
let timer: ReturnType<typeof setTimeout> | undefined
let run = 0
/** The words that the list is for. */
let listed: string | null = null

/** Asks for what matches the words. False when that failed, or a later question has taken its place. */
async function search(): Promise<boolean> {
  const current = run += 1
  const wanted = words.value
  try {
    const answer = await Api.syncedBlocks.search(wanted, props.pageId)
    if (current !== run) return false
    found.value = answer
    listed = wanted
    failed.value = false
    return true
  } catch {
    if (current === run) failed.value = true
    return false
  }
}

/** Enter takes the first block of those that match what has been typed. */
async function takeFirst(event: KeyboardEvent): Promise<void> {
  // While an input method is putting a word together, Enter is its own.
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (listed !== words.value) {
    clearTimeout(timer)
    // Closed and opened again, or typed on, while it was asked: this Enter is not for what is listed then.
    if (!await search()) return
  }
  const first = !failed.value && listed === words.value ? found.value?.blocks[0] : undefined
  if (first && props.open) emit('choose', first)
}

watch(() => props.open, (open) => {
  clearTimeout(timer)
  if (!open) return
  words.value = ''
  found.value = null
  listed = null
  failed.value = false
  void search()
}, { immediate: true })

watch(words, () => {
  clearTimeout(timer)
  timer = setTimeout(() => void search(), REST_MS)
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <!-- Held by its top, so that the field stays where it is while the list under it grows and shrinks. -->
  <ModalDialog :open="open" :title="t('toolbarSyncedInsert')" container-class="items-start justify-center p-4 pt-[10vh]" panel-class="card flex max-h-[80vh] w-full max-w-lg flex-col gap-3 p-4" @close="emit('close')">
    <div class="flex items-center justify-between gap-3">
      <h2 class="min-w-0 font-semibold">{{ t('toolbarSyncedInsert') }}</h2>
      <button class="btn-ghost shrink-0" type="button" @click="emit('close')">{{ t('close') }}</button>
    </div>
    <input v-model="words" class="input" type="search" data-autofocus :placeholder="t('syncedSearch')" :aria-label="t('syncedSearch')" @keydown.enter="takeFirst" />
    <p v-if="failed" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ t('syncedSearchFailed') }}</p>
    <template v-else-if="found?.blocks.length">
      <p v-if="found.total > found.blocks.length" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('syncedSearchMore', { total: found.total, count: found.blocks.length }) }}</p>
      <ul class="grid min-h-0 gap-1 overflow-auto">
        <li v-for="block in found.blocks" :key="`${block.page}#${block.block}`">
          <button class="btn-ghost w-full !flex-col !items-start gap-1 text-left" type="button" @click="emit('choose', block)">
            <span class="break-all font-medium">{{ block.title }} <span class="font-normal text-[var(--c-text-muted)]">/{{ block.path }}</span></span>
            <span class="line-clamp-2 break-all text-sm font-normal text-[var(--c-text-muted)]">{{ block.excerpt }}</span>
            <span class="text-sm font-normal text-[var(--c-text-muted)]">{{ block.shownOn ? t('syncedShownOn', { count: block.shownOn }) : t('syncedNotShown') }}</span>
            <span v-if="block.limited" class="text-sm font-normal text-amber-700 dark:text-amber-400">{{ t(block.limited === 'unpublished' ? 'syncedMarkDraft' : 'syncedMarkRestricted') }}</span>
          </button>
        </li>
      </ul>
    </template>
    <p v-else-if="found" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t(found.offered ? 'syncedSearchNoMatch' : 'syncedSearchNone') }}</p>
    <p v-else class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('loading') }}</p>
  </ModalDialog>
</template>
