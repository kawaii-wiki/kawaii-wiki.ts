import { ref, watch, type Ref } from 'vue'
import { Api, getToken, type AiStatus } from '@/lib/api'

/** Moved on when an administrator changes what AI may do, so that what is offered follows. */
const changes = ref(0)
export const aiSettingsChanged = (): void => {
  changes.value += 1
}

/**
 * Whether AI can be offered to who is signed in, or at a page. Nothing is asked without a
 * sign-in, and nothing is offered when the question fails.
 *
 * `key` says when to ask again: the person, or the path of the page. Null asks nothing.
 */
export function useAiStatus(key: () => string | null | undefined = getToken, path?: () => string): Ref<AiStatus | null> {
  const status = ref<AiStatus | null>(null)
  watch([key, changes], async ([value], [before]) => {
    // Cleared for another person or page; what only changed stays until the answer.
    if (value !== before) status.value = null
    if (!value || !getToken()) return
    try {
      const found = await Api.aiStatus(path?.())
      if (key() === value) status.value = found
    } catch {
      status.value = null
    }
  }, { immediate: true })
  return status
}
