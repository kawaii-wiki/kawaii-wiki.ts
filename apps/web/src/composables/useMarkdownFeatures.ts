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
  /** False until the site's settings are here. Until then text is drawn with the defaults. */
  const featuresReady = ref(known !== null)
  /** Whether the server could not be asked for them. */
  const featuresFailed = ref(false)

  const loadFeatures = async (): Promise<void> => {
    featuresFailed.value = false
    const loaded = await loadMarkdownFeatureSettings()
    if (loaded) {
      markdownFeatures.value = loaded
      featuresReady.value = true
    } else featuresFailed.value = true
  }

  onMounted(loadFeatures)

  const markdownRenderer = computed(() => rendererForMarkdownFeatures(markdownFeatures.value))

  return { markdownFeatures, markdownRenderer, featuresReady, featuresFailed, loadFeatures }
}
