<script setup lang="ts">
/** Puts the Bases of a text at the places the text names. The text itself is plain HTML from the server. */
import { nextTick, onMounted, shallowRef, watch } from 'vue'
import type { ViewConfig } from '@kawaii-wiki/core'
import BaseBlock from './BaseBlock.vue'

const props = defineProps<{
  /** The element that holds the text. */
  container: HTMLElement | null
  html: string
  page: string
  linkedView?: string
  linkedSettings?: ViewConfig | null
}>()

const places = shallowRef<{ readonly key: string; readonly view: string; readonly element: HTMLElement }[]>([])
const collect = async (): Promise<void> => {
  await nextTick()
  const seen = new Map<string, number>()
  places.value = [...props.container?.querySelectorAll<HTMLElement>('[data-wiki-base]') ?? []].map((element) => {
    const view = element.dataset.wikiBase ?? ''
    const count = (seen.get(view) ?? 0) + 1
    seen.set(view, count)
    element.querySelector(':scope > .wiki-media-note')?.remove()
    return { key: `${view}:${count}`, view, element }
  })
}
onMounted(collect)
watch(() => [props.html, props.container], collect, { flush: 'post' })
</script>

<template>
  <Teleport v-for="{ key, view, element } in places" :key="key" :to="element">
    <BaseBlock :view="view" :settings="view === linkedView ? linkedSettings : null" :linked="view === linkedView" :page="page" />
  </Teleport>
</template>
