<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { renderAiAnswer } from '@kawaii-wiki/core'
import type { AiCitation } from '@/lib/api'
import { sourceRoute } from '@/lib/aiSources'

const props = defineProps<{ text: string; citations: readonly AiCitation[] }>()
const router = useRouter()

const hrefOf = (citation: AiCitation): string => router.resolve(sourceRoute(citation)).href

/** Renders the answer without any link or image of its own; only `[n]` leads to a cited page. */
const html = computed(() => renderAiAnswer(props.text, new Map(props.citations.map((citation) =>
  [citation.n, { href: hrefOf(citation), title: citation.title }]))))

function onClick(event: MouseEvent): void {
  const link = (event.target as Element).closest('a.ai-citation')
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const cited = props.citations.find((citation) => hrefOf(citation) === link.getAttribute('href'))
  if (!cited) return
  event.preventDefault()
  void router.push(sourceRoute(cited))
}
</script>

<template>
  <div class="prose max-w-none break-words dark:prose-invert" @click="onClick" v-html="html"></div>
</template>
