<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { normalizePath, spaceKeyOf } from '@kawaii-wiki/core'
import { Api, type CopyPreview, type MovePreview } from '@/lib/api'
import { friendlyError, isConflict } from '@/lib/friendlyErrors'
import { syncedImpactLine } from '@/lib/syncedImpact'
import { useI18n } from '@/lib/i18n'
import {
  isInsideItself,
  losesReaders,
  moveEffects,
  parentFolder,
  pathInFolder,
  pathInSpace,
  restrictionObstacle,
  type MoveEffect,
} from '@/lib/pageMove'
import { useToast } from '@/composables/useToast'
import { usePages } from '@/stores/pages'
import { useSpaces } from '@/stores/spaces'
import ModalDialog from '@/components/ModalDialog.vue'

const props = withDefaults(defineProps<{
  /** Page being moved or copied; the dialog is open while this is set. */
  path: string | null
  mode?: 'move' | 'copy'
  /** Where it goes to begin with, for a page that was dropped on a folder. */
  folder?: string | null
}>(), { mode: 'move', folder: null })
const emit = defineEmits<{ close: []; moved: [move: { from: string; to: string }]; copied: [copy: { from: string; to: string }] }>()

const PREVIEW_DELAY_MS = 250
const LISTED_PAGES = 5

const { t } = useI18n()
const toast = useToast()
const pagesStore = usePages()
const spaces = useSpaces()
const isCopy = computed(() => props.mode === 'copy')
/** A move asks for the folder and keeps the name. A copy needs a name of its own. */
const target = ref('')
const withSubpages = ref(true)
const busy = ref(false)
const error = ref<string | null>(null)
/** `unseen` says which other pages would lose blocks to some of their readers. */
const preview = ref<{ request: string; result: MovePreview | CopyPreview; unseen: string } | null>(null)
let timer: ReturnType<typeof setTimeout> | null = null

const destination = computed(() => {
  if (!props.path) return ''
  return isCopy.value ? normalizePath(target.value) : pathInFolder(props.path, target.value)
})
/** How many pages lie below. The preview corrects it, because the list has no rows of Bases. */
const subpages = ref(0)
const subtree = computed(() => subpages.value > 0 && withSubpages.value)
const request = computed(() => JSON.stringify([props.mode, props.path, destination.value, withSubpages.value]))
const isUnchanged = computed(() => !destination.value || destination.value === props.path)

const targetSpace = computed({
  get: () => {
    const key = spaceKeyOf(normalizePath(target.value))
    return spaces.editable.some((space) => space.key === key) ? key : ''
  },
  set: (key) => {
    target.value = isCopy.value ? pathInSpace(normalizePath(target.value), key) : key
  },
})

const current = computed(() => preview.value?.request === request.value ? preview.value.result : null)
const obstacles = computed(() => current.value ? [
  ...current.value.conflicts.map(({ path, inTrash }) => t(inTrash ? 'pathTakenByTrash' : 'pathTaken', { path })),
  ...current.value.refused.map(({ title, path }) => t(isCopy.value ? 'copyRefusedPage' : 'moveRefusedPage', { title, path })),
  ...(current.value.restrictionProblem ? [restrictionObstacle(current.value.restrictionProblem)] : []),
] : [])
const effects = computed<MoveEffect[]>(() => {
  const result = current.value
  if (!result) return []
  if ('links' in result) return moveEffects(result, spaces.nameOf, preview.value!.unseen)
  return result.publicAfter && spaceKeyOf(result.from) !== spaceKeyOf(result.to) ? [{ text: t('copyIsPublic') }] : []
})
const canSubmit = computed(() => Boolean(current.value) && !obstacles.value.length && !isUnchanged.value && !busy.value)

const clearTimer = (): void => {
  if (timer) clearTimeout(timer)
  timer = null
}

watch(() => props.path, (path) => {
  error.value = null
  preview.value = null
  withSubpages.value = true
  subpages.value = pagesStore.list.filter((page) => page.path.startsWith(`${path}/`)).length
  if (path) target.value = isCopy.value ? `${path}-copy` : props.folder ?? parentFolder(path)
}, { immediate: true })

watch(request, () => {
  clearTimer()
  error.value = null
  if (!props.path || isUnchanged.value) return
  if (isInsideItself(props.path, destination.value) && (!isCopy.value || subtree.value)) {
    error.value = t(isCopy.value ? 'copyOutsideSubtree' : 'moveOutsideSubtree')
    return
  }
  timer = setTimeout(() => void loadPreview(), PREVIEW_DELAY_MS)
}, { immediate: true })
onBeforeUnmount(clearTimer)

async function loadPreview(): Promise<void> {
  const from = props.path
  const wanted = request.value
  if (!from) return
  try {
    const result = isCopy.value
      ? await Api.previewCopy(from, destination.value, withSubpages.value)
      : await Api.previewMove(from, destination.value, withSubpages.value)
    const unseen = 'access' in result && losesReaders(result)
      ? await syncedImpactLine([from], 'syncedImpactRestrict', { subtree: withSubpages.value && result.subpages > 0 })
      : ''
    if (request.value !== wanted) return
    subpages.value = result.subpages
    preview.value = { request: wanted, result, unseen }
  } catch (e) {
    if (request.value === wanted) error.value = friendlyError(e)
  }
}

function close(): void {
  if (!busy.value) emit('close')
}

async function submit(): Promise<void> {
  const from = props.path
  if (!from || !canSubmit.value) return
  const to = destination.value
  const all = subtree.value
  busy.value = true
  error.value = null
  try {
    if (isCopy.value) await (all ? Api.copyPageTree(from, to) : Api.copyPage(from, to))
    else await (all ? Api.movePageTree(from, to) : Api.movePage(from, to))
    await pagesStore.refresh()
    toast.success(t(isCopy.value ? 'copiedTo' : 'movedTo', { path: to }))
    if (isCopy.value) emit('copied', { from, to })
    else emit('moved', { from, to })
    emit('close')
  } catch (e) {
    error.value = isConflict(e) ? t('pathTaken', { path: to }) : friendlyError(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ModalDialog
    :open="path !== null"
    :title="t(isCopy ? 'duplicatePage' : 'movePage')"
    panel-class="card max-h-full w-full max-w-lg overflow-y-auto p-4"
    @close="close"
  >
    <form v-if="path" class="grid gap-4" @submit.prevent="submit">
      <div>
        <h2 class="text-lg font-semibold">{{ t(isCopy ? 'duplicatePage' : 'movePage') }}</h2>
        <p class="mt-1 break-all font-mono text-sm text-[var(--c-text-muted)]">/{{ path }}</p>
      </div>
      <label v-if="spaces.editable.length" class="grid gap-1 text-sm">
        <span>{{ t('space') }}</span>
        <select v-model="targetSpace" class="input">
          <option value="">{{ t('noSpaceChosen') }}</option>
          <option v-for="space in spaces.editable" :key="space.key" :value="space.key">{{ space.name }}</option>
        </select>
      </label>
      <label class="grid gap-1 text-sm">
        <span>{{ t(isCopy ? 'newPath' : 'destinationFolder') }}</span>
        <input v-model="target" class="input font-mono" :placeholder="isCopy ? 'docs/page' : 'docs/folder'" />
      </label>
      <label v-if="subpages" class="flex items-start gap-2 text-sm">
        <input v-model="withSubpages" class="mt-1 shrink-0" type="checkbox" />
        <span>{{ t(isCopy ? 'copyWithSubpages' : 'moveWithSubpages', { count: subpages }) }}</span>
      </label>
      <p v-if="!isCopy" class="break-all text-sm text-[var(--c-text-muted)]">{{ t('newPathPreview', { path: destination }) }}</p>

      <section v-if="!isUnchanged && !error" class="grid gap-2 border-t border-[var(--c-border)] pt-4 text-sm" aria-live="polite">
        <h3 class="font-semibold">{{ t(isCopy ? 'whatCopyDoes' : 'whatMoveDoes') }}</h3>
        <p v-if="!current" class="text-[var(--c-text-muted)]">{{ t('checkingMove') }}</p>
        <template v-else>
          <ul v-if="obstacles.length" class="grid list-disc gap-1 pl-5 text-red-700 dark:text-red-400">
            <li v-for="obstacle in obstacles" :key="obstacle" class="break-words">{{ obstacle }}</li>
          </ul>
          <template v-else>
            <p v-if="current.pages.length > 1">{{ t(isCopy ? 'pagesAreCopied' : 'pagesMove', { count: current.pages.length }) }}</p>
            <ul class="grid list-disc gap-1 pl-5">
              <li v-for="effect in effects" :key="effect.text" class="break-words">
                {{ effect.text }}
                <span v-if="effect.pages" class="block text-[var(--c-text-muted)]">
                  {{ effect.pages.slice(0, LISTED_PAGES).map(({ title }) => title).join(', ') }}<template v-if="effect.pages.length > LISTED_PAGES">
                    {{ t('andMore', { count: effect.pages.length - LISTED_PAGES }) }}</template>
                </span>
              </li>
            </ul>
          </template>
        </template>
      </section>
      <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <div class="flex justify-end gap-2">
        <button class="btn-ghost" type="button" :disabled="busy" @click="close">{{ t('cancel') }}</button>
        <button class="btn-primary" type="submit" :disabled="!canSubmit">
          {{ busy ? t(isCopy ? 'copying' : 'moving') : t(isCopy ? 'duplicate' : 'move') }}
        </button>
      </div>
    </form>
  </ModalDialog>
</template>
