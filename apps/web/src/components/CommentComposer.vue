<script setup lang="ts">
/** A text field for a comment. `@` offers people and pages; the text is kept until it is sent. */
import { computed, nextTick, onMounted, ref, useId } from 'vue'
import MentionList from '@/components/MentionList.vue'
import { useMentionSuggestions, type MentionOption } from '@/composables/useMentionSuggestions'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { bodyOf, draftOf, mentionQueryAt, type MentionDraft } from '@/lib/mentionDraft'

const props = withDefaults(defineProps<{
  path: string
  label: string
  submitLabel: string
  /** Resolves when the comment is stored. */
  send: (body: string) => Promise<unknown>
  drafts: Map<string, MentionDraft>
  draftKey: string
  initial?: string
  cancellable?: boolean
  autofocus?: boolean
}>(), { initial: '', cancellable: false, autofocus: false })
const emit = defineEmits<{ sent: []; cancel: [] }>()

const { t } = useI18n()
const field = ref<HTMLTextAreaElement | null>(null)
const start = props.drafts.get(props.draftKey) ?? draftOf(props.initial)
const text = ref(start.text)
const people = new Map(start.people)
const sending = ref(false)
const error = ref<string | null>(null)
const listId = useId()
const { options, active, look, close, step } = useMentionSuggestions(() => props.path, 'comment')
const listed = computed(() => options.value.length > 0)

const keep = (): void => {
  props.drafts.set(props.draftKey, { text: text.value, people })
}
const lookForMention = (): void => {
  const element = field.value
  const typed = element && element.selectionStart === element.selectionEnd ? mentionQueryAt(text.value, element.selectionStart) : null
  if (typed) look(typed.query)
  else close()
}
const onInput = (): void => {
  keep()
  lookForMention()
}

const choose = async (option: MentionOption): Promise<void> => {
  const caret = field.value?.selectionStart ?? text.value.length
  const typed = mentionQueryAt(text.value, caret)
  close()
  if (!typed) return
  let inserted = option.kind === 'page' ? option.insert : `@${option.user.name}`
  if (option.kind === 'user') {
    const { id, name } = option.user
    const other = people.get(name)
    // Two people with one name: the second is written out, so that the text still tells them apart.
    if (other !== undefined && other !== id) inserted = bodyOf({ text: inserted, people: new Map([[name, id]]) })
    else people.set(name, id)
  }
  text.value = `${text.value.slice(0, typed.start)}${inserted} ${text.value.slice(caret).replace(/^ /, '')}`
  keep()
  await nextTick()
  const position = typed.start + inserted.length + 1
  field.value?.focus()
  field.value?.setSelectionRange(position, position)
}

const submit = async (): Promise<void> => {
  if (!text.value.trim() || sending.value) return
  sending.value = true
  error.value = null
  try {
    await props.send(bodyOf({ text: text.value, people }))
    text.value = ''
    people.clear()
    props.drafts.delete(props.draftKey)
    close()
    emit('sent')
  } catch (reason) {
    error.value = friendlyError(reason)
  } finally {
    sending.value = false
  }
}

const cancel = (): void => {
  props.drafts.delete(props.draftKey)
  emit('cancel')
}

const onKeydown = (event: KeyboardEvent): void => {
  if (event.isComposing) return
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    void submit()
    return
  }
  if (!listed.value) return
  if (event.key === 'ArrowDown') step(1)
  else if (event.key === 'ArrowUp') step(-1)
  else if (event.key === 'Enter' || event.key === 'Tab') void choose(options.value[active.value]!)
  else if (event.key === 'Escape') close()
  else return
  event.preventDefault()
  // Escape closes the list, not the panel around it.
  event.stopPropagation()
}

onMounted(() => {
  if (!props.autofocus) return
  field.value?.focus()
  // A panel is hidden until it has its place, and what is hidden cannot take the focus.
  if (document.activeElement !== field.value) requestAnimationFrame(() => field.value?.focus())
})
defineExpose({ focus: () => field.value?.focus() })
</script>

<template>
  <form class="grid gap-2" @submit.prevent="submit">
    <textarea
      ref="field"
      v-model="text"
      class="input min-h-20"
      rows="3"
      maxlength="5000"
      :aria-label="label"
      :placeholder="t('addCommentPlaceholder')"
      aria-autocomplete="list"
      :aria-controls="listed ? listId : undefined"
      :aria-activedescendant="listed ? `${listId}-${active}` : undefined"
      @input="onInput"
      @click="lookForMention"
      @blur="close"
      @keydown="onKeydown"
    ></textarea>
    <MentionList v-if="listed" :id="listId" :options="options" :active="active" @choose="choose" />
    <p v-if="error" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <div class="flex flex-wrap gap-2">
      <button class="btn-primary" type="submit" :disabled="sending || !text.trim()">{{ sending ? t('posting') : submitLabel }}</button>
      <button v-if="cancellable" class="btn-ghost" type="button" @click="cancel">{{ t('cancel') }}</button>
    </div>
  </form>
</template>
