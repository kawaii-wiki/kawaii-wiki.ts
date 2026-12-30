<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AI_ASSIST_ACTIONS, AI_INSTRUCTION_MAX_CHARS, AI_LANGUAGE_MAX_CHARS, type AiAssistAction } from '@kawaii-wiki/core'
import { Api, type AiAssistResult, type AiStatus } from '@/lib/api'
import type { AiSuggestionMode, AiTarget } from '@/lib/aiSuggestion'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n, type MessageKey } from '@/lib/i18n'
import ModalDialog from '@/components/ModalDialog.vue'
import FormField from '@/components/FormField.vue'
import AiProviderNotice from './AiProviderNotice.vue'

const props = defineProps<{
  open: boolean
  status: AiStatus
  /** The page being edited. */
  path: string
  /** What would be sent. */
  target: AiTarget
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

const action = ref<AiAssistAction>('rewrite')
const instruction = ref('')
const language = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
const result = ref<AiAssistResult | null>(null)
let request: AbortController | null = null

const tooLong = computed(() => props.target.text.length > props.status.maxInputChars)
const ready = computed(() => !tooLong.value
  && (action.value !== 'custom' || Boolean(instruction.value.trim()))
  && (action.value !== 'translate' || Boolean(language.value.trim()))
  && (action.value === 'custom' || Boolean(props.target.text.trim())))

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

async function write(): Promise<void> {
  if (!ready.value) return
  stop()
  const mine = new AbortController()
  request = mine
  busy.value = true
  error.value = null
  result.value = null
  try {
    const written = await Api.aiAssist({
      action: action.value,
      path: props.path,
      text: props.target.text,
      ...(instruction.value.trim() ? { instruction: instruction.value } : {}),
      ...(action.value === 'translate' ? { language: language.value } : {}),
    }, mine.signal)
    if (request === mine) result.value = written
  } catch (cause) {
    if (request === mine) error.value = friendlyError(cause)
  } finally {
    if (request === mine) busy.value = false
  }
}

function close(): void {
  stop()
  emit('close')
}

watch(() => props.open, (open) => {
  if (!open) return stop()
  error.value = null
  result.value = null
}, { immediate: true })
onBeforeUnmount(stop)
</script>

<template>
  <ModalDialog :open="open" :title="t('aiAssist')" panel-class="card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto p-4" @close="close">
    <h2 class="text-lg font-semibold">{{ t('aiAssist') }}</h2>
    <form class="mt-3 grid gap-3" @submit.prevent="write">
      <FormField :label="t('aiTask')" for-id="ai-action">
        <select id="ai-action" v-model="action" class="input" :disabled="busy">
          <option v-for="value in AI_ASSIST_ACTIONS" :key="value" :value="value">{{ t(actions[value]) }}</option>
        </select>
      </FormField>
      <FormField v-if="action === 'translate'" :label="t('aiTargetLanguage')" for-id="ai-language">
        <input id="ai-language" v-model="language" class="input" :maxlength="AI_LANGUAGE_MAX_CHARS" :disabled="busy" />
      </FormField>
      <FormField :label="t(action === 'custom' ? 'aiInstruction' : 'aiInstructionOptional')" for-id="ai-instruction">
        <textarea id="ai-instruction" v-model="instruction" class="input" rows="2" :maxlength="AI_INSTRUCTION_MAX_CHARS" :disabled="busy"></textarea>
      </FormField>
      <div class="text-sm text-[var(--c-text-muted)]">
        <p class="font-medium text-[var(--c-text)]">{{ t(target.whole ? 'aiTargetPage' : 'aiTargetSelection', { count: target.text.length }) }}</p>
        <p>{{ t('aiAssistSends') }}</p>
        <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiSendsTo" />
      </div>
      <p v-if="tooLong" class="text-sm text-amber-700 dark:text-amber-400" role="alert">{{ t('aiTooLong', { count: status.maxInputChars }) }}</p>
      <div class="flex flex-wrap items-center gap-2">
        <button class="btn-primary" type="submit" :disabled="busy || !ready">{{ t('aiWrite') }}</button>
        <button v-if="busy" class="btn-ghost" type="button" @click="stop">{{ t('aiStop') }}</button>
        <button class="btn-ghost" type="button" @click="close">{{ t('close') }}</button>
      </div>
    </form>
    <p v-if="busy" class="mt-3 text-sm text-[var(--c-text-muted)]" role="status">{{ t('aiWaiting') }}</p>
    <p v-if="error" class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
    <section v-if="result" class="mt-4 grid gap-3 border-t border-[var(--c-border)] pt-3" aria-live="polite">
      <h3 class="font-semibold">{{ t('aiSuggestion') }}</h3>
      <!-- Plain text: nothing that a model wrote is rendered before it is taken into the page. -->
      <textarea class="input min-h-48 font-mono text-sm" :value="result.text" :aria-label="t('aiSuggestion')" readonly></textarea>
      <p v-if="result.truncated" class="text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
      <div v-if="result.removed.length" class="text-sm text-amber-700 dark:text-amber-400">
        <p>{{ t('aiRemoved') }}</p>
        <ul class="list-disc break-all pl-5">
          <li v-for="address in result.removed" :key="address">{{ address }}</li>
        </ul>
      </div>
      <p v-if="problem" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ problem }}</p>
      <div class="flex flex-wrap gap-2">
        <button class="btn-primary" type="button" @click="emit('apply', result.text, 'replace')">
          {{ t(target.whole ? 'aiReplacePage' : 'aiReplaceSelection') }}
        </button>
        <button class="btn-ghost" type="button" @click="emit('apply', result.text, 'insert')">{{ t(target.whole ? 'aiAppend' : 'aiInsertBelow') }}</button>
        <button class="btn-ghost" type="button" @click="result = null">{{ t('aiDiscard') }}</button>
      </div>
    </section>
  </ModalDialog>
</template>
