<script setup lang="ts">
/** Finds a block that another page offers, so that it can be shown here without copying anything. */
import { onBeforeUnmount, ref, watch } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { Api, type FoundSyncedBlock } from '@/lib/api'
import { useI18n } from '@/lib/i18n'

/** `pageId` is the page being written, whose own blocks are not offered to it. */
const props = defineProps<{ open: boolean; pageId?: string }>()
const emit = defineEmits<{ close: []; choose: [block: FoundSyncedBlock] }>()

const { t } = useI18n()
const words = ref('')
const found = ref<readonly FoundSyncedBlock[] | null>(null)
const failed = ref(false)
/** Typing asks again only after a short rest, and only the last answer is shown. */
const REST_MS = 200
let timer: ReturnType<typeof setTimeout> | undefined
let run = 0

async function search(): Promise<void> {
  const current = run += 1
  try {
    const answer = await Api.syncedBlocks.search(words.value)
    if (current !== run) return
    found.value = answer.filter(({ page }) => page !== props.pageId)
    failed.value = false
  } catch {
    if (current === run) failed.value = true
  }
}

watch(() => props.open, (open) => {
  clearTimeout(timer)
  if (!open) return
  words.value = ''
  found.value = null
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
  <ModalDialog :open="open" :title="t('toolbarSyncedInsert')" panel-class="card flex max-h-[80vh] w-full max-w-lg flex-col gap-3 p-4" @close="emit('close')">
    <div class="flex items-center justify-between gap-3">
      <h2 class="min-w-0 font-semibold">{{ t('toolbarSyncedInsert') }}</h2>
      <button class="btn-ghost shrink-0" type="button" @click="emit('close')">{{ t('close') }}</button>
    </div>
    <input v-model="words" class="input" type="search" :placeholder="t('syncedSearch')" :aria-label="t('syncedSearch')" />
    <p v-if="failed" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ t('syncedSearchFailed') }}</p>
    <ul v-else-if="found?.length" class="grid min-h-0 gap-1 overflow-auto">
      <li v-for="block in found" :key="`${block.page}#${block.block}`">
        <button class="btn-ghost w-full !flex-col !items-start gap-1 text-left" type="button" @click="emit('choose', block)">
          <span class="break-all font-medium">{{ block.title }} <span class="font-normal text-[var(--c-text-muted)]">/{{ block.path }}</span></span>
          <span class="line-clamp-2 break-all text-sm font-normal text-[var(--c-text-muted)]">{{ block.excerpt }}</span>
        </button>
      </li>
    </ul>
    <p v-else-if="found" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('syncedSearchNone') }}</p>
    <p v-else class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('loading') }}</p>
  </ModalDialog>
</template>
