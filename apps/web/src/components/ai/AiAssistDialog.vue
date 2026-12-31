<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  AI_ASSIST_ACTIONS,
  AI_INSTRUCTION_MAX_CHARS,
  spaceKeyOf,
  type AiAssistAction,
} from '@kawaii-wiki/core'
import { Api, type AiAssistResult, type AiStatus } from '@/lib/api'
import { changesOf } from '@/lib/aiChanges'
import { addedWhereApplied, type AiSuggestionMode, type AiTarget } from '@/lib/aiSuggestion'
import { friendlyError } from '@/lib/friendlyErrors'
import { activeLocale, useI18n, type MessageKey } from '@/lib/i18n'
import { readMigratedStorage, writeStorage } from '@/lib/storage'
import { useSpaces } from '@/stores/spaces'
import { useToast } from '@/composables/useToast'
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
  /** The whole text of the page, as it is being edited. */
  content: string
  /** Something is selected, but where it is written could not be told. */
  selectionUnused?: boolean
  /** Why the last suggestion could not be put into the page. */
  problem?: string | null
}>()
const emit = defineEmits<{ close: []; apply: [suggestion: string, mode: AiSuggestionMode, made: AiTarget] }>()

const { t } = useI18n()
const spaces = useSpaces()
const toast = useToast()
const actions = {
  rewrite: 'aiActionRewrite',
  summarize: 'aiActionSummarize',
  translate: 'aiActionTranslate',
  continue: 'aiActionContinue',
  custom: 'aiActionCustom',
} as const satisfies Record<AiAssistAction, MessageKey>

const ACTION_KEY = 'kawaii-wiki.ts:ai-action'
const LANGUAGE_KEY = 'kawaii-wiki.ts:ai-language'
const PREVIEW_CHARS = 80
const LANGUAGES = ['en', 'ja', 'zh-Hans', 'zh-Hant', 'ko', 'fr', 'de', 'es']
const ADDED_SHOWN = 3

const nameOfLanguage = (code: string): string =>
  new Intl.DisplayNames([activeLocale()], { type: 'language' }).of(code)!

const action = ref<AiAssistAction>(AI_ASSIST_ACTIONS.find((one) => one === readMigratedStorage(ACTION_KEY)) ?? 'rewrite')
const instruction = ref('')
// Most often the other language of the two that the screens have.
const language = ref(LANGUAGES.find((code) => code === readMigratedStorage(LANGUAGE_KEY)) ?? (activeLocale() === 'ja' ? 'en' : 'ja'))
const busy = ref(false)
const error = ref<string | null>(null)
/** The suggestion, with what was asked, the text it was written for and whether a selection had to be left out. */
const result = ref<(AiAssistResult & {
  readonly action: AiAssistAction
  readonly instruction: string
  readonly target: AiTarget
  readonly unused: boolean
}) | null>(null)
/** The suggestion as it will be taken: it can be corrected first. */
const edited = ref('')
/** What the last attempt to take the suggestion would have added to the page. */
const added = ref<readonly string[]>([])
watch(edited, () => { added.value = [] })
/** The form is folded away once there is a suggestion, so that the suggestion has the room. */
const asking = ref(false)
const view = ref<'suggestion' | 'changes'>('suggestion')
const copied = ref<'aiCopied' | 'aiCopyManually' | null>(null)
const heading = ref<HTMLElement | null>(null)
const actionField = ref<HTMLSelectElement | null>(null)
let request: AbortController | null = null
/** The page and the text of the latest request. */
let sent: { readonly path: string; readonly target: AiTarget } | null = null
const allowed = computed(() => props.status.allowedHere !== false)
const manages = computed(() => spaces.list.find(({ key }) => key === spaceKeyOf(props.path))?.role === 'full')
const tooLong = computed(() => props.target.text.length > props.status.maxInputChars)
const ready = computed(() => !tooLong.value
  && (action.value !== 'custom' || Boolean(instruction.value.trim()))
  && (action.value === 'custom' || Boolean(props.target.text.trim())))
/** Enough of what would be sent to tell which text it is: where it begins and where it ends. */
const preview = computed(() => {
  const text = props.target.text.replace(/\s+/g, ' ').trim()
  return text.length > PREVIEW_CHARS * 2 ? `${text.slice(0, PREVIEW_CHARS)} … ${text.slice(-PREVIEW_CHARS)}` : text
})
/** A rewrite is judged by what it changes, so that can be looked at. */
const comparable = computed(() => result.value?.action === 'rewrite' || result.value?.action === 'custom')
const changes = computed(() => (result.value && comparable.value
  ? changesOf(result.value.target.text, edited.value, activeLocale())
  : []))
/** The page was written on after the suggestion: what it was made for is not what is there now. */
const stale = computed(() => {
  const made = result.value
  return Boolean(made) && (made!.target.whole !== props.target.whole || made!.target.text !== props.target.text)
})

/** The ways to take the suggestion into the page. */
const choices = computed(() => {
  const made = result.value
  if (!made) return []
  const { whole } = made.target
  // The part it was written for is no longer there: nothing says where it would go.
  if (stale.value && !whole) return []
  const replace = { mode: 'replace' as const, label: whole ? 'aiReplacePage' as const : 'aiReplaceSelection' as const }
  const insert = { mode: 'insert' as const, label: whole ? 'aiAppend' as const : 'aiInsertBelow' as const }
  // A continuation is only the new text: in place of the old one it would lose the old one.
  // And replacing a page that was written on since would lose what was written.
  if (made.action === 'continue' || stale.value) return [insert]
  // A rewritten page after the page itself would only say everything twice.
  if (made.action === 'rewrite' && whole) return [replace]
  // What would overwrite more than was meant is not offered first: a summary, a cut-off
  // text, or a translation of the whole page.
  const careful = made.action === 'summarize' || made.truncated || (made.action === 'translate' && whole)
  return careful ? [insert, replace] : [replace, insert]
})
/** Copying is offered first where every way into the page may do harm. */
const copyFirst = computed(() => {
  const made = result.value
  if (!made) return false
  if (made.unused || !choices.value.length) return true
  if (made.action === 'continue') return false
  return stale.value || (made.truncated && made.action === 'rewrite' && made.target.whole)
})

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

function discard(): void {
  result.value = null
  asking.value = false
}

async function write(): Promise<void> {
  if (!ready.value) return
  stop()
  const mine = new AbortController()
  request = mine
  busy.value = true
  error.value = null
  const asked = action.value
  const target = { ...props.target }
  const unused = Boolean(props.selectionUnused)
  const wanted = instruction.value
  sent = { path: props.path, target }
  writeStorage(ACTION_KEY, asked)
  if (asked === 'translate') writeStorage(LANGUAGE_KEY, language.value)
  try {
    const written = await Api.aiAssist({
      action: asked,
      path: props.path,
      text: target.text,
      ...(wanted.trim() ? { instruction: wanted } : {}),
      ...(asked === 'translate' ? { language: nameOfLanguage(language.value) } : {}),
    }, mine.signal)
    if (request !== mine) return
    // The one before stays until here, so that a failure or a stop loses nothing.
    result.value = { ...written, action: asked, instruction: wanted, target, unused }
    edited.value = written.text
    added.value = []
    asking.value = false
    if (!props.open) toast.success(t('aiSuggestionArrived'))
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

/** Takes the suggestion, unless the page would get something from it that loads or leads away. */
function take(mode: AiSuggestionMode): void {
  const made = result.value!
  added.value = addedWhereApplied(props.content, made.target, mode, { edited: edited.value, written: made.text, asked: made.instruction })
  if (!added.value.length) emit('apply', edited.value, mode, made.target)
}

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(edited.value)
    copied.value = 'aiCopied'
  } catch {
    view.value = 'suggestion'
    copied.value = 'aiCopyManually'
  }
}

async function changeRequest(): Promise<void> {
  asking.value = true
  await nextTick()
  actionField.value?.focus()
}

watch(() => props.open, (open) => {
  if (!open) return
  copied.value = null
  // Closing stops nothing and loses nothing, and neither does writing on the page. Selecting
  // other text, or going to another page, is a new request.
  if (!sent || (sent.path === props.path && (props.target.whole || props.target.text === sent.target.text))) return
  sent = null
  stop()
  discard()
  error.value = null
  instruction.value = ''
}, { immediate: true })
onBeforeUnmount(stop)

/** Whether there is something that opening again should show. */
defineExpose({ holding: computed(() => busy.value || Boolean(result.value)) })
</script>

<template>
  <ModalDialog :open="open" :title="t('aiAssist')" panel-class="card flex max-h-[90vh] w-full max-w-2xl flex-col overflow-y-auto p-4" @close="emit('close')">
    <h2 class="text-lg font-semibold">{{ t('aiAssist') }}</h2>
    <template v-if="!allowed">
      <p class="mt-3">{{ t('aiNotAllowedHere') }}</p>
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <RouterLink v-if="manages" class="quiet-link" :to="{ path: '/_spaces/' + spaceKeyOf(path), query: { section: 'settings' } }">
          {{ t('aiSpaceLink') }}
        </RouterLink>
        <span v-else class="text-sm text-[var(--c-text-muted)]">{{ t('aiAskSpaceManager') }}</span>
        <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
      </div>
    </template>
    <template v-else>
      <form v-if="asking || !result" class="mt-3 grid gap-3" @submit.prevent="write">
        <FormField :label="t('aiTask')" for-id="ai-action">
          <select id="ai-action" ref="actionField" v-model="action" class="input" :disabled="busy">
            <option v-for="value in AI_ASSIST_ACTIONS" :key="value" :value="value">{{ t(actions[value]) }}</option>
          </select>
        </FormField>
        <FormField v-if="action === 'translate'" :label="t('aiTargetLanguage')" for-id="ai-language">
          <select id="ai-language" v-model="language" class="input" :disabled="busy">
            <option v-for="code in LANGUAGES" :key="code" :value="code">{{ nameOfLanguage(code) }}</option>
          </select>
        </FormField>
        <FormField :label="t(action === 'custom' ? 'aiInstruction' : 'aiInstructionOptional')" for-id="ai-instruction">
          <textarea id="ai-instruction" v-model="instruction" class="input" rows="2" :maxlength="AI_INSTRUCTION_MAX_CHARS" :disabled="busy"></textarea>
        </FormField>
        <div class="text-sm text-[var(--c-text-muted)]">
          <p class="font-medium text-[var(--c-text)]">
            {{ t(target.whole ? 'aiTargetPage' : 'aiTargetSelection', { count: target.text.length, n: target.text.length.toLocaleString(activeLocale()) }) }}
          </p>
          <p v-if="selectionUnused" class="text-amber-700 dark:text-amber-400" role="alert">{{ t('aiSelectionUnused') }}</p>
          <p v-if="preview" class="my-1 line-clamp-3 break-words border-l-2 border-[var(--c-border)] pl-3">{{ preview }}</p>
          <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiSendsTo" />
          <p>{{ t('aiAssistSends') }}</p>
        </div>
        <p v-if="tooLong" class="text-sm text-amber-700 dark:text-amber-400" role="alert">
          {{ t('aiTooLong', { count: status.maxInputChars.toLocaleString(activeLocale()) }) }}
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <button :class="result ? 'btn-ghost' : 'btn-primary'" type="submit" :disabled="busy || !ready">
            {{ t(selectionUnused ? 'aiWriteWholePage' : result ? 'aiWriteAgain' : 'aiWrite') }}
          </button>
          <button v-if="busy" class="btn-ghost" type="button" @click="stop">{{ t('aiStop') }}</button>
          <button class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
        </div>
      </form>
      <p v-if="busy" class="mt-3 text-sm text-[var(--c-text-muted)]" role="status">{{ t('aiWaiting') }}</p>
      <p v-if="error" class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <section v-if="result" class="mt-3 grid gap-3" aria-live="polite">
        <h3 ref="heading" class="font-semibold" tabindex="-1">{{ t('aiSuggestionOf', { action: t(actions[result.action]) }) }}</h3>
        <SegmentedControl
          v-if="comparable"
          v-model="view"
          class="justify-self-start"
          :options="[{ value: 'changes', label: t('aiViewChanges') }, { value: 'suggestion', label: t('aiSuggestion') }]"
          :label="t('aiViewLabel')"
        />
        <!-- Plain text either way: nothing that a model wrote is rendered before it is taken into the page. -->
        <div
          v-if="comparable && view === 'changes'"
          class="whitespace-pre-wrap break-words rounded-md border border-[var(--c-border)] p-3 leading-7"
          role="region"
          :aria-label="t('aiViewChanges')"
        ><template v-for="(change, index) in changes" :key="index"><del
          v-if="change.kind === 'removed'"
          class="bg-red-100 text-red-800 line-through dark:bg-red-950 dark:text-red-200"
        >{{ change.text }}</del><ins
          v-else-if="change.kind === 'added'"
          class="bg-green-100 text-green-800 underline dark:bg-green-950 dark:text-green-200"
        >{{ change.text }}</ins><span v-else>{{ change.text }}</span></template></div>
        <textarea v-else v-model="edited" class="input min-h-48 text-sm" :aria-label="t('aiSuggestion')"></textarea>
        <p v-if="result.truncated" class="text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
        <div v-if="result.removed.length" class="text-sm text-amber-700 dark:text-amber-400">
          <p>{{ t('aiRemoved') }}</p>
          <ul class="list-disc break-all pl-5">
            <li v-for="address in result.removed" :key="address">{{ address }}</li>
          </ul>
        </div>
        <p v-if="result.unused && !asking" class="text-sm text-amber-700 dark:text-amber-400">{{ t('aiSelectionUnused') }}</p>
        <!-- Stays in sight while a long suggestion is read, where the window has room to spare for it,
             counted in the size of the text that the person has set. -->
        <div class="-mx-4 -mb-4 grid gap-2 border-t border-[var(--c-border)] bg-[var(--c-surface)] px-4 py-3 [@media(min-height:40em)_and_(min-width:30em)]:sticky [@media(min-height:40em)_and_(min-width:30em)]:-bottom-4">
          <p v-if="stale" class="text-sm text-amber-700 dark:text-amber-400" role="alert">{{ t(result.target.whole ? 'aiPageChanged' : 'aiPartChanged') }}</p>
          <p v-if="problem" class="text-sm text-red-700 dark:text-red-400" role="alert">{{ problem }}</p>
          <div v-if="added.length" class="text-sm text-red-700 dark:text-red-400" role="alert">
            <p>{{ t('aiWouldAdd') }}</p>
            <ul class="list-disc break-all pl-5">
              <li v-for="one in added.slice(0, ADDED_SHOWN)" :key="one">{{ one }}</li>
            </ul>
          </div>
          <div class="flex flex-wrap gap-2">
            <button v-if="copyFirst" class="btn-primary" type="button" @click="copy">{{ t('aiCopy') }}</button>
            <button
              v-for="(choice, index) in choices"
              :key="choice.mode"
              :class="index === 0 && !copyFirst ? 'btn-primary' : 'btn-ghost'"
              type="button"
              :disabled="Boolean(problem) && choice.mode === 'replace'"
              @click="take(choice.mode)"
            >
              {{ t(choice.label) }}
            </button>
            <button v-if="!copyFirst" class="btn-ghost" type="button" @click="copy">{{ t('aiCopy') }}</button>
            <button v-if="!asking" class="btn-ghost" type="button" @click="changeRequest">{{ t('aiChangeRequest') }}</button>
            <button class="btn-ghost" type="button" @click="discard">{{ t('aiDiscard') }}</button>
            <button v-if="!asking" class="btn-ghost" type="button" @click="emit('close')">{{ t('close') }}</button>
          </div>
          <p v-if="copied" class="text-sm" role="status">{{ t(copied) }}</p>
        </div>
      </section>
    </template>
  </ModalDialog>
</template>
