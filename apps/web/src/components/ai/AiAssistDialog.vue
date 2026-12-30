<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { diffWordsWithSpace } from 'diff'
import {
  AI_ASSIST_ACTIONS,
  AI_INSTRUCTION_MAX_CHARS,
  AI_LANGUAGE_MAX_CHARS,
  spaceKeyOf,
  type AiAssistAction,
} from '@kawaii-wiki/core'
import { Api, type AiAssistResult, type AiStatus } from '@/lib/api'
import type { AiSuggestionMode, AiTarget } from '@/lib/aiSuggestion'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n, type MessageKey } from '@/lib/i18n'
import { readMigratedStorage, writeStorage } from '@/lib/storage'
import ModalDialog from '@/components/ModalDialog.vue'
import FormField from '@/components/FormField.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import AiProviderNotice from './AiProviderNotice.vue'

const props = defineProps<{
  open: boolean
  status: AiStatus
  /** The page being edited. */
  path: string
  /** What would be sent. */
  target: AiTarget
  /** Something is selected, but where it is written could not be told. */
  selectionUnused?: boolean
  /** Why the last suggestion could not be put into the page. */
  problem?: string | null
}>()
const emit = defineEmits<{ close: []; apply: [suggestion: string, mode: AiSuggestionMode] }>()

const { t } = useI18n()
const actions = {
  rewrite: 'aiActionRewrite',
  summarize: 'aiActionSummarize',
  translate: 'aiActionTranslate',
  continue: 'aiActionContinue',
  custom: 'aiActionCustom',
} as const satisfies Record<AiAssistAction, MessageKey>

const LANGUAGE_KEY = 'kawaii-wiki.ts:ai-language'
const PREVIEW_CHARS = 80

const action = ref<AiAssistAction>('rewrite')
const instruction = ref('')
const language = ref(readMigratedStorage(LANGUAGE_KEY) ?? '')
const busy = ref(false)
const error = ref<string | null>(null)
const result = ref<(AiAssistResult & { readonly action: AiAssistAction }) | null>(null)
const view = ref<'suggestion' | 'changes'>('suggestion')
const copied = ref<'aiCopied' | 'aiCopyManually' | null>(null)
const heading = ref<HTMLElement | null>(null)
let request: AbortController | null = null
/** The text that the suggestion was written for. */
let madeFor = ''

const forTarget = computed(() => JSON.stringify([props.path, props.target.whole, props.target.text]))
const allowed = computed(() => props.status.allowedHere !== false)
const tooLong = computed(() => props.target.text.length > props.status.maxInputChars)
const ready = computed(() => !tooLong.value
  && (action.value !== 'custom' || Boolean(instruction.value.trim()))
  && (action.value !== 'translate' || Boolean(language.value.trim()))
  && (action.value === 'custom' || Boolean(props.target.text.trim())))
/** Enough of what would be sent to tell which text it is. */
const preview = computed(() => {
  const text = props.target.text.trim()
  return text.length > PREVIEW_CHARS * 2 ? `${text.slice(0, PREVIEW_CHARS)} … ${text.slice(-PREVIEW_CHARS)}` : text
})
const languages = computed(() => {
  const names = new Intl.DisplayNames([activeLocale()], { type: 'language' })
  return ['en', 'ja', 'zh-Hans', 'zh-Hant', 'ko', 'fr', 'de', 'es'].map((code) => names.of(code)!)
})
/** A rewrite is judged by what it changes, so that can be looked at. */
const comparable = computed(() => result.value?.action === 'rewrite' || result.value?.action === 'custom')
const changes = computed(() => (result.value && comparable.value ? diffWordsWithSpace(props.target.text, result.value.text) : []))

/** The ways to take the suggestion into the page; the first is the one offered. */
const choices = computed(() => {
  const made = result.value
  if (!made) return []
  const replace = { mode: 'replace' as const, label: props.target.whole ? 'aiReplacePage' as const : 'aiReplaceSelection' as const }
  const insert = { mode: 'insert' as const, label: props.target.whole ? 'aiAppend' as const : 'aiInsertBelow' as const }
  // A continuation is only the new text: in place of the old one it would lose the old one.
  if (made.action === 'continue') return [insert]
  // A summary, a cut-off text, or a whole page sent in place of a selection does not overwrite unasked.
  return made.action === 'summarize' || made.truncated || props.selectionUnused ? [insert, replace] : [replace, insert]
})

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

function discard(): void {
  result.value = null
  madeFor = ''
}

async function write(): Promise<void> {
  if (!ready.value) return
  stop()
  const mine = new AbortController()
  request = mine
  busy.value = true
  error.value = null
  discard()
  const asked = action.value
  const sentFor = forTarget.value
  if (asked === 'translate') writeStorage(LANGUAGE_KEY, language.value)
  try {
    const written = await Api.aiAssist({
      action: asked,
      path: props.path,
      text: props.target.text,
      ...(instruction.value.trim() ? { instruction: instruction.value } : {}),
      ...(asked === 'translate' ? { language: language.value } : {}),
    }, mine.signal)
    if (request !== mine) return
    result.value = { ...written, action: asked }
    madeFor = sentFor
    copied.value = null
    view.value = asked === 'rewrite' ? 'changes' : 'suggestion'
    await nextTick()
    heading.value?.focus()
  } catch (cause) {
    if (request === mine) error.value = friendlyError(cause)
  } finally {
    if (request === mine) busy.value = false
  }
}

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(result.value!.text)
    copied.value = 'aiCopied'
  } catch {
    view.value = 'suggestion'
    copied.value = 'aiCopyManually'
  }
}

function close(): void {
  stop()
  emit('close')
}

watch(() => props.open, (open) => {
  if (!open) return stop()
  error.value = null
  // Closing by mistake loses nothing: the suggestion is still there for the same text.
  if (madeFor !== forTarget.value) discard()
}, { immediate: true })
onBeforeUnmount(stop)
</script>

<template>
  <ModalDialog :open="open" :title="t('aiAssist')" panel-class="card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto p-4" @close="close">
    <h2 class="text-lg font-semibold">{{ t('aiAssist') }}</h2>
    <template v-if="!allowed">
      <p class="mt-3">{{ t('aiNotAllowedHere') }}</p>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <RouterLink class="quiet-link" :to="'/_spaces/' + spaceKeyOf(path)">{{ t('aiSpaceLink') }}</RouterLink>
        <button class="btn-ghost" type="button" @click="close">{{ t('close') }}</button>
      </div>
    </template>
    <template v-else>
      <form class="mt-3 grid gap-3" @submit.prevent="write">
        <FormField :label="t('aiTask')" for-id="ai-action">
          <select id="ai-action" v-model="action" class="input" :disabled="busy">
            <option v-for="value in AI_ASSIST_ACTIONS" :key="value" :value="value">{{ t(actions[value]) }}</option>
          </select>
        </FormField>
        <FormField v-if="action === 'translate'" :label="t('aiTargetLanguage')" for-id="ai-language">
          <input id="ai-language" v-model="language" class="input" list="ai-languages" :maxlength="AI_LANGUAGE_MAX_CHARS" :disabled="busy" />
          <datalist id="ai-languages">
            <option v-for="name in languages" :key="name" :value="name"></option>
          </datalist>
        </FormField>
        <FormField :label="t(action === 'custom' ? 'aiInstruction' : 'aiInstructionOptional')" for-id="ai-instruction">
          <textarea id="ai-instruction" v-model="instruction" class="input" rows="2" :maxlength="AI_INSTRUCTION_MAX_CHARS" :disabled="busy"></textarea>
        </FormField>
        <div class="text-sm text-[var(--c-text-muted)]">
          <p class="font-medium text-[var(--c-text)]">{{ t(target.whole ? 'aiTargetPage' : 'aiTargetSelection', { count: target.text.length }) }}</p>
          <p v-if="selectionUnused" class="text-amber-700 dark:text-amber-400" role="alert">{{ t('aiSelectionUnused') }}</p>
          <p v-if="preview" class="my-1 line-clamp-3 whitespace-pre-line break-words border-l-2 border-[var(--c-border)] pl-3">{{ preview }}</p>
          <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiSendsTo" />
          <p>{{ t('aiAssistSends') }}</p>
        </div>
        <p v-if="tooLong" class="text-sm text-amber-700 dark:text-amber-400" role="alert">
          {{ t('aiTooLong', { count: status.maxInputChars.toLocaleString(activeLocale()) }) }}
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <button :class="result ? 'btn-ghost' : 'btn-primary'" type="submit" :disabled="busy || !ready">{{ t(result ? 'aiWriteAgain' : 'aiWrite') }}</button>
          <button v-if="busy" class="btn-ghost" type="button" @click="stop">{{ t('aiStop') }}</button>
          <button class="btn-ghost" type="button" @click="close">{{ t('close') }}</button>
        </div>
      </form>
      <p v-if="busy" class="mt-3 text-sm text-[var(--c-text-muted)]" role="status">{{ t('aiWaiting') }}</p>
      <p v-if="error" class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <section v-if="result" class="mt-4 grid gap-3 border-t border-[var(--c-border)] pt-3" aria-live="polite">
        <h3 ref="heading" class="font-semibold" tabindex="-1">{{ t('aiSuggestion') }}</h3>
        <SegmentedControl
          v-if="comparable"
          v-model="view"
          class="justify-self-start"
          :options="[{ value: 'changes', label: t('aiViewChanges') }, { value: 'suggestion', label: t('aiSuggestion') }]"
          :label="t('aiViewLabel')"
        />
        <!-- Plain text either way: nothing that a model wrote is rendered before it is taken into the page. -->
        <pre
          v-if="comparable && view === 'changes'"
          class="m-0 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--c-border)] p-3 text-sm leading-6"
          tabindex="0"
          role="region"
          :aria-label="t('aiViewChanges')"
        ><template v-for="(part, index) in changes" :key="index"><component
          :is="part.added ? 'ins' : part.removed ? 'del' : 'span'"
          :class="part.added ? 'history-added' : part.removed ? 'history-removed' : 'history-same'"
        >{{ part.value }}</component></template></pre>
        <textarea v-else class="input min-h-48 font-mono text-sm" :value="result.text" :aria-label="t('aiSuggestion')" readonly></textarea>
        <p v-if="result.truncated" class="text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
        <div v-if="result.removed.length" class="text-sm text-amber-700 dark:text-amber-400">
          <p>{{ t('aiRemoved') }}</p>
          <ul class="list-disc break-all pl-5">
            <li v-for="address in result.removed" :key="address">{{ address }}</li>
          </ul>
        </div>
        <p v-if="problem" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ problem }}</p>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="(choice, index) in choices"
            :key="choice.mode"
            :class="index === 0 ? 'btn-primary' : 'btn-ghost'"
            type="button"
            :disabled="Boolean(problem)"
            @click="emit('apply', result.text, choice.mode)"
          >
            {{ t(choice.label) }}
          </button>
          <button class="btn-ghost" type="button" @click="copy">{{ t('aiCopy') }}</button>
          <button class="btn-ghost" type="button" @click="discard">{{ t('aiDiscard') }}</button>
        </div>
        <p v-if="copied" class="text-sm" role="status">{{ t(copied) }}</p>
      </section>
    </template>
  </ModalDialog>
</template>
