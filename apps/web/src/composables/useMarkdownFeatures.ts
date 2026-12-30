import { computed, onMounted, ref } from 'vue'
import {
  cachedMarkdownFeatureSettings,
  defaultMarkdownFeatureSettings,
  loadMarkdownFeatureSettings,
  rendererForMarkdownFeatures,
  type MarkdownFeatureSettings,
} from '@/lib/markdownEnhance'

export function useMarkdownFeatures() {
  const known = cachedMarkdownFeatureSettings()
  const markdownFeatures = ref<MarkdownFeatureSettings>({ ...(known ?? defaultMarkdownFeatureSettings) })
  /** False until the site's settings are here, or are known not to come. */
  const featuresReady = ref(known !== null)

  onMounted(async () => {
    markdownFeatures.value = await loadMarkdownFeatureSettings()
    featuresReady.value = true
  })

  const markdownRenderer = computed(() => rendererForMarkdownFeatures(markdownFeatures.value))

  return { markdownFeatures, markdownRenderer, featuresReady }
}
