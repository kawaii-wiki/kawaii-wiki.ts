import { nextTick, ref, watch } from 'vue'
import { hasText } from '@/lib/commentDrafts'
import { bodyOf, type MentionDraft } from '@/lib/mentionDraft'

/** A field for a comment behind a button. Where an unsent text waits, it is open from the start, and leaves the focus where it is. */
export const useComposerButton = (drafts: () => ReadonlyMap<string, MentionDraft>, key: string, initial = '') => {
  const waiting = drafts().get(key)
  const isOpen = ref(hasText(waiting) && bodyOf(waiting) !== initial)
  const takesFocus = ref(false)
  const button = ref<HTMLButtonElement | null>(null)

  const open = (): void => {
    takesFocus.value = true
    isOpen.value = true
  }
  const close = async (): Promise<void> => {
    isOpen.value = false
    await nextTick()
    button.value?.focus()
  }
  // The same thread may be on the screen twice, and the text was sent from the other one.
  watch(() => drafts().has(key), (has) => { if (!has) isOpen.value = false })

  return { isOpen, takesFocus, button, open, close }
}
