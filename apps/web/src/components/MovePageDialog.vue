<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Api } from '@/lib/api'
import { friendlyError, isConflict } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { isInsideItself, parentFolder, pathInFolder } from '@/lib/pageMove'
import { useToast } from '@/composables/useToast'
import { usePages } from '@/stores/pages'
import ModalDialog from '@/components/ModalDialog.vue'

const props = defineProps<{
  /** Page being moved; the dialog is open while this is set. */
  path: string | null
}>()
const emit = defineEmits<{ close: []; moved: [move: { from: string; to: string }] }>()

const { t } = useI18n()
const toast = useToast()
const pagesStore = usePages()
const folder = ref('')
const inboundLinks = ref(0)
const moving = ref(false)
const error = ref<string | null>(null)
const destination = computed(() => (props.path ? pathInFolder(props.path, folder.value) : ''))

watch(() => props.path, async (path) => {
  error.value = null
  inboundLinks.value = 0
  if (!path) return
  folder.value = parentFolder(path)
  const inbound = await Api.backlinks(path).catch(() => [])
  if (props.path === path) inboundLinks.value = inbound.length
}, { immediate: true })

function close(): void {
  if (!moving.value) emit('close')
}

async function move(): Promise<void> {
  const from = props.path
  if (!from || moving.value || destination.value === from) return
  if (isInsideItself(from, destination.value)) {
    error.value = t('moveOutsideSubtree')
    return
  }
  moving.value = true
  error.value = null
  try {
    const moved = await Api.movePage(from, destination.value)
    await pagesStore.refresh()
    toast.success(t('movedTo', { path: moved.path }))
    emit('moved', { from, to: moved.path })
    emit('close')
  } catch (e) {
    error.value = isConflict(e) ? t('pathTaken', { path: destination.value }) : friendlyError(e)
  } finally {
    moving.value = false
  }
}
</script>

<template>
  <ModalDialog :open="path !== null" :title="t('movePage')" @close="close">
    <form v-if="path" class="grid gap-4" @submit.prevent="move">
      <div>
        <h2 class="text-lg font-semibold">{{ t('movePage') }}</h2>
        <p class="mt-1 break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ path }}</p>
      </div>
      <label class="grid gap-1 text-sm">
        <span>{{ t('destinationFolder') }}</span>
        <input v-model="folder" class="input font-mono" placeholder="docs/folder" />
      </label>
      <p class="break-all text-sm text-[var(--c-text-muted)]">{{ t('newPathPreview', { path: destination }) }}</p>
      <p v-if="inboundLinks" class="text-sm text-[var(--c-text-muted)]">{{ t('inboundLinksNotice', { count: inboundLinks, path }) }}</p>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="moving" @click="close">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="moving || destination === path">
          {{ moving ? t('moving') : t('move') }}
        </button>
      </div>
    </form>
  </ModalDialog>
</template>
