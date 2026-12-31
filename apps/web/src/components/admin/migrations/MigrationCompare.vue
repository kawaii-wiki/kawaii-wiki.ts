<script setup lang="ts">
/**
 * What the wiki has beside what the source has, line by line, before one of them
 * is chosen. A page that is not there yet is shown as it will be read.
 */
import { diffLines } from 'diff'
import { computed, ref, watch } from 'vue'
import { Api, type MigrationComparison } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { vMarkdownEnhance } from '@/lib/markdownEnhance'
import { useMarkdownFeatures } from '@/composables/useMarkdownFeatures'
import AdminAsyncState from '../AdminAsyncState.vue'

const props = defineProps<{ jobId: string; itemId: string }>()
const { t } = useI18n()

/** Unchanged lines that stay around a change, to say where it is. */
const CONTEXT = 3
type Line = { readonly kind: 'added' | 'removed' | 'same'; readonly text: string }

const comparison = ref<MigrationComparison | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)
let generation = 0

async function load(): Promise<void> {
  const current = ++generation
  loading.value = true
  error.value = null
  comparison.value = null
  try {
    const found = await Api.adminCompareMigrationItem(props.jobId, props.itemId)
    if (current === generation) comparison.value = found
  } catch (e) {
    if (current === generation) error.value = friendlyError(e)
  } finally {
    if (current === generation) loading.value = false
  }
}
watch(() => props.itemId, () => void load(), { immediate: true })

const ended = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`)

/** Null when the two are the same. A null line stands for unchanged lines that are not shown. */
const lines = computed<Array<Line | { readonly skipped: number }> | null>(() => {
  if (!comparison.value) return null
  const parts = diffLines(ended(comparison.value.wiki?.content ?? ''), ended(comparison.value.source.content))
  if (!parts.some(({ added, removed }) => added || removed)) return null
  return parts.flatMap(({ value, added, removed }, index) => {
    const kind = added ? 'added' : removed ? 'removed' : 'same'
    const own = value.replace(/\n$/, '').split('\n').map((text): Line => ({ kind, text }))
    if (kind !== 'same') return own
    const before = index === 0 ? 0 : CONTEXT
    const after = index === parts.length - 1 ? 0 : CONTEXT
    const skipped = own.length - before - after
    return skipped > 1 ? [...own.slice(0, before), { skipped }, ...own.slice(own.length - after)] : own
  })
})
const { markdownFeatures, markdownRenderer } = useMarkdownFeatures()
const preview = computed(() => (comparison.value && !comparison.value.wiki
  ? markdownRenderer.value.renderMarkdown(comparison.value.source.content).html : ''))

/** A picture that is not written yet has nothing to show, so words stand where it will be. */
function imageFailed(event: Event): void {
  const image = event.target
  if (!(image instanceof HTMLImageElement)) return
  const words = document.createElement('span')
  words.className = 'text-[var(--c-text-muted)]'
  words.textContent = image.alt ? t('migrationPreviewImage', { name: image.alt }) : t('migrationPreviewImagePlain')
  image.replaceWith(words)
}

/** Following a link here would leave the import. One that leads out of the wiki opens beside it. */
function followed(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest('a') : null
  if (!link) return
  event.preventDefault()
  if (/^https?:$/.test(link.protocol) && link.origin !== window.location.origin) window.open(link.href, '_blank', 'noopener,noreferrer')
}

const titles = computed(() => {
  const { wiki, source } = comparison.value ?? {}
  return wiki && source && wiki.title !== source.title ? { wiki: wiki.title, source: source.title } : null
})
</script>

<template>
  <div class="grid grid-cols-1 gap-2 text-sm">
    <AdminAsyncState :error="error" :loading="loading" @retry="load" />
    <template v-if="comparison">
      <template v-if="!comparison.wiki">
        <p>{{ t('migrationCompareNoPage') }}</p>
        <div
          v-markdown-enhance="markdownFeatures"
          class="prose dark:prose-invert max-h-[60vh] max-w-none overflow-auto break-words rounded-md border border-[var(--c-border)] p-4"
          role="region" tabindex="0" :aria-label="comparison.source.title" v-html="preview" @error.capture="imageFailed" @click="followed"
        ></div>
      </template>
      <p v-if="titles" class="break-words">{{ t('migrationCompareTitles', titles) }}</p>
      <template v-if="!comparison.wiki" />
      <p v-else-if="!lines">{{ t('migrationCompareSameText') }}</p>
      <template v-else>
        <p class="text-[var(--c-text-muted)]">{{ t('migrationCompareLegend') }}</p>
        <div class="max-h-[40vh] overflow-auto rounded-md border border-[var(--c-border)] py-1 font-mono" role="region" tabindex="0" :aria-label="t('changes')">
          <template v-for="(line, index) in lines" :key="index">
            <p v-if="'skipped' in line" class="px-6 py-1 font-sans text-[var(--c-text-muted)]">{{ t('migrationCompareSkipped', { count: line.skipped }) }}</p>
            <component :is="line.kind === 'added' ? 'ins' : line.kind === 'removed' ? 'del' : 'span'" v-else :class="`history-${line.kind}`">{{ line.text }}</component>
          </template>
        </div>
      </template>
      <p v-if="comparison.cells.length" class="break-words font-semibold">{{ t('migrationCompareCells', { names: comparison.cells.join(t('listSeparator')) }) }}</p>
    </template>
  </div>
</template>
