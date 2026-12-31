<script lang="ts">
import { shallowRef } from 'vue'

/**
 * A question that is on its way. It stays when the view is left, so that coming back
 * finds it. Only for chats that are kept: the answer is then read again from the
 * server, with the rights of that moment.
 */
interface Pending {
  readonly userId: string | undefined
  readonly question: string
  readonly conversationId: string | null
  readonly controller: AbortController
  readonly answer: Promise<AiAnswer>
}
const pending = shallowRef<Pending | null>(null)
/** A question that failed while something else was on the screen. */
const unanswered = shallowRef<(Pick<Pending, 'userId' | 'question' | 'conversationId'> & { readonly message: string }) | null>(null)
let mounted = 0
/** The question whose answer has been announced while no view was there to show it. */
let announced: Pending | null = null
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AI_QUESTION_MAX_CHARS } from '@kawaii-wiki/core'
import { Api, type AiAnswer, type AiCitation, type AiConversationSummary, type AiStatus } from '@/lib/api'
import { sourceRoute } from '@/lib/aiSources'
import { friendlyError } from '@/lib/friendlyErrors'
import { useI18n } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useDialogs } from '@/composables/useDialogs'
import { useToast } from '@/composables/useToast'
import AiAnswerBody from '@/components/ai/AiAnswerBody.vue'
import AiProviderNotice from '@/components/ai/AiProviderNotice.vue'
import FormField from '@/components/FormField.vue'
import Skeleton from '@/components/Skeleton.vue'

interface Turn {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly citations: readonly AiCitation[]
  readonly withheld?: boolean
  readonly truncated?: boolean
  /** No page said anything, so no model was asked. Holds the question, to look for it otherwise. */
  readonly nothingAbout?: string
}

const route = useRoute()
const router = useRouter()
const auth = useAuth()
const dialogs = useDialogs()
const toast = useToast()
const { t, formatDateTime } = useI18n()

const text = (value: unknown): string => typeof value === 'string' ? value : ''

const status = ref<AiStatus | null>(null)
const loading = ref(true)
const conversations = ref<AiConversationSummary[]>([])
const conversationId = ref<string | null>(null)
const turns = ref<Turn[]>([])
const question = ref(text(route.query.q).slice(0, AI_QUESTION_MAX_CHARS))
const spaceKey = ref('')
/** The turn whose text was last copied. */
const copied = ref<string | null>(null)
/** The waiting question whose chat is on the screen. */
const showing = shallowRef<Pending | null>(null)
const busy = computed(() => showing.value !== null && showing.value === pending.value)
const error = ref<string | null>(null)
const field = ref<HTMLTextAreaElement | null>(null)
const thread = ref<HTMLElement | null>(null)
let turnNumber = 0
let gone = false
/** Moved on whenever another chat takes the screen, so that a late load is dropped. */
let loads = 0
/** The turn that shows the waiting question. */
let askedId = ''
/** The chat was not there when the question was asked, so it is read again with the answer. */
let readAgain = false

const unavailable = computed(() => status.value?.reason === 'sign_in' ? 'aiSignIn'
  : status.value?.reason === 'disabled' ? 'aiDisabled' : 'aiNotConfigured')
const excluded = computed(() => status.value?.excludedSpaces.map(({ name }) => name).join(t('listSeparator')) ?? '')
/** Kept chats can be read and deleted also while nothing can be asked. */
const signedIn = computed(() => Boolean(status.value) && status.value!.reason !== 'sign_in')
/** Nothing can be answered until a space lets its pages go to the provider. */
const noSpaces = computed(() => Boolean(status.value?.available && !status.value.spaces.length))
/** The search index may go elsewhere than the questions, and is then named too. */
const embeddingElsewhere = computed(() => {
  const { provider, embedding } = status.value ?? {}
  return Boolean(embedding && (embedding.locality !== provider?.locality || embedding.host !== provider?.host))
})

/** The address names the chat that is open, so that coming back finds it again. */
function keepInAddress(chat: string | null): void {
  void router.replace({ query: chat ? { chat } : {} })
}

async function loadConversations(): Promise<void> {
  conversations.value = await Api.aiConversations()
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    status.value = await Api.aiStatus()
    if (signedIn.value) await loadConversations()
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    loading.value = false
  }
  const space = text(route.query.space)
  if (status.value?.spaces.some(({ key }) => key === space)) spaceKey.value = space
  if ((pending.value ?? unanswered.value) && (pending.value ?? unanswered.value)!.userId !== auth.user?.id) abandon()
  const chat = text(route.query.chat)
  const about = pending.value ?? unanswered.value
  if (about && !question.value && (!chat || chat === about.conversationId)) {
    await (pending.value ? resume() : takeBack())
  } else {
    if (pending.value) attend(pending.value)
    if (signedIn.value && chat) await open(chat)
  }
  await nextTick()
  if (!turns.value.length) field.value?.focus()
}

/** Gives the question up: nothing more is waited for, and the server stops. */
function abandon(): void {
  pending.value?.controller.abort()
  pending.value = null
  unanswered.value = null
}

function reset(): void {
  // A chat that is kept gets its answer anyway; without one there would be nowhere to show it.
  if (busy.value && !status.value?.retentionDays) abandon()
  showing.value = null
  loads += 1
  conversationId.value = null
  turns.value = []
  question.value = ''
  error.value = null
}

async function newChat(): Promise<void> {
  reset()
  keepInAddress(null)
  await nextTick()
  field.value?.focus()
}

async function show(id: string): Promise<void> {
  const mine = ++loads
  try {
    const found = await Api.aiConversation(id)
    if (gone || mine !== loads) return
    conversationId.value = found.id
    turns.value = [...found.messages]
    keepInAddress(found.id)
    await nextTick()
    // The list may be far below the chat, so the last exchange is brought into view.
    const asked = thread.value?.querySelectorAll('[data-role="user"]')
    asked?.[asked.length - 1]?.scrollIntoView?.({ block: 'start' })
  } catch (cause) {
    if (mine !== loads) return
    error.value = friendlyError(cause)
    keepInAddress(null)
  }
}

async function open(id: string): Promise<void> {
  if (pending.value?.conversationId === id) return resume()
  reset()
  await show(id)
}

function addAsked(content: string): void {
  askedId = `asked-${++turnNumber}`
  turns.value.push({ id: askedId, role: 'user', content, citations: [] })
}

/** Goes back to the question that is waiting. */
async function resume(): Promise<void> {
  const current = pending.value
  if (!current) return
  reset()
  showing.value = current
  readAgain = true
  if (current.conversationId) await show(current.conversationId)
  else keepInAddress(null)
  // Another chat has taken the screen, or the answer has arrived and brought its own thread.
  if (showing.value !== current || pending.value !== current) return
  addAsked(current.question)
  attend(current)
}

/** Goes back to a question that could not be answered, to send it again. */
async function takeBack(): Promise<void> {
  const failed = unanswered.value
  if (!failed) return
  unanswered.value = null
  if (failed.conversationId) await open(failed.conversationId)
  else await newChat()
  question.value = failed.question
  error.value = failed.message
}

/** Waits for the answer. Asking for it twice does no harm: the first to hear of it settles it. */
function attend(current: Pending): void {
  void current.answer.then(
    (answered) => arrived(current, answered),
    (cause: unknown) => failed(current, cause),
  )
}

async function arrived(current: Pending, answered: AiAnswer): Promise<void> {
  // Left for the view that comes next when this one is gone.
  if (gone || pending.value !== current) return
  const here = showing.value === current
  pending.value = null
  showing.value = null
  if (!here) {
    if (announced !== current) toast.success(t('aiAnswerArrived'))
  } else if (readAgain && answered.conversationId) {
    await show(answered.conversationId)
  } else {
    turns.value.push({
      id: `answered-${turnNumber}`,
      role: 'assistant',
      content: answered.answer ?? '',
      citations: answered.citations,
      truncated: answered.truncated,
      ...(answered.answer === null ? { nothingAbout: current.question } : {}),
    })
    if (answered.conversationId) {
      conversationId.value = answered.conversationId
      keepInAddress(answered.conversationId)
    }
  }
  if (answered.conversationId) await loadConversations()
}

function failed(current: Pending, cause: unknown): void {
  if (gone || pending.value !== current) return
  const here = showing.value === current
  pending.value = null
  showing.value = null
  const message = friendlyError(cause)
  if (here) {
    // By its id: what the list gives back is not the object that was put in.
    turns.value = turns.value.filter(({ id }) => id !== askedId)
    question.value = current.question
    error.value = message
  } else {
    unanswered.value = { userId: current.userId, question: current.question, conversationId: current.conversationId, message }
    toast.error(t('aiNotAnswered'))
  }
}

async function ask(): Promise<void> {
  const asked = question.value.trim()
  if (!asked || pending.value || noSpaces.value) return
  const controller = new AbortController()
  const current: Pending = {
    userId: auth.user?.id,
    question: asked,
    conversationId: conversationId.value,
    controller,
    answer: Api.aiAsk({
      question: asked,
      ...(conversationId.value ? { conversationId: conversationId.value } : {}),
      ...(spaceKey.value ? { spaceKey: spaceKey.value } : {}),
    }, controller.signal),
  }
  // Said wherever the person is by then. A failure is kept for whoever comes back.
  current.answer.then(() => {
    if (mounted || pending.value !== current) return
    announced = current
    toast.success(t('aiAnswerArrived'))
  }, () => {})
  pending.value = current
  unanswered.value = null
  showing.value = current
  readAgain = false
  error.value = null
  question.value = ''
  addAsked(asked)
  attend(current)
}

function giveUp(): void {
  const waiting = showing.value
  abandon()
  if (!waiting) return
  turns.value = turns.value.filter(({ id }) => id !== askedId)
  question.value = waiting.question
}

/** The question that a turn answered. */
const questionOf = (turn: Turn): string =>
  turns.value.slice(0, turns.value.indexOf(turn)).findLast(({ role }) => role === 'user')?.content ?? ''

async function askAgain(turn: Turn): Promise<void> {
  question.value = questionOf(turn)
  await ask()
}

/** The answer with where it came from, to hand on. */
async function copy(turn: Turn): Promise<void> {
  // What is not published says so also where it is pasted.
  const warning = turn.citations.some(({ draft }) => draft) ? [t('aiFromDraft')] : []
  const sources = turn.citations.map((citation) => [
    `[${citation.n}] ${citation.title}`,
    ...(citation.draft ? [`(${t('aiDraft')})`] : []),
    new URL(router.resolve(sourceRoute(citation)).href, window.location.origin).href,
  ].join(' '))
  try {
    await navigator.clipboard.writeText([...warning, turn.content, ...sources].join('\n'))
    copied.value = turn.id
  } catch {
    copied.value = null
  }
}

async function remove(conversation: AiConversationSummary): Promise<void> {
  const message = t('aiDeleteChatConfirm', { title: conversation.title })
  const title = t('aiDeleteChatAction')
  if (!await dialogs.confirm({ title, message, confirmLabel: title, danger: true })) return
  try {
    if ((pending.value ?? unanswered.value)?.conversationId === conversation.id) abandon()
    await Api.aiDeleteConversation(conversation.id)
    if (conversationId.value === conversation.id) await newChat()
    await loadConversations()
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}

// Somebody else who signs in here must not find the chats of the one before on the screen.
watch(() => auth.user?.id, () => {
  abandon()
  reset()
  conversations.value = []
  void load()
})
// Asked for from elsewhere while this view is open already.
watch(() => text(route.query.q), async (asked) => {
  if (!asked) return
  reset()
  question.value = asked.slice(0, AI_QUESTION_MAX_CHARS)
  await nextTick()
  field.value?.focus()
})
onMounted(() => {
  mounted += 1
  void load()
})
onBeforeUnmount(() => {
  // A chat that is kept gets its answer also when the view is left; otherwise nobody would see it.
  if (!status.value?.retentionDays) abandon()
  gone = true
  mounted -= 1
})
</script>

<template>
  <div class="min-w-0 max-w-5xl">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h1 class="page-title">{{ t('aiAskWiki') }}</h1>
      <button v-if="turns.length || conversationId" class="btn-ghost" type="button" @click="newChat">{{ t('aiNewChat') }}</button>
    </div>
    <Skeleton v-if="loading" :label="t('loading')" :lines="4" />
    <template v-else-if="status">
      <div v-if="!status.available" class="mb-4 text-[var(--c-text-muted)]">
        <p>{{ t(unavailable) }}</p>
        <RouterLink v-if="status.reason === 'sign_in'" class="quiet-link" :to="{ path: '/_login', query: { redirect: route.fullPath } }">{{ t('signIn') }}</RouterLink>
        <RouterLink v-else-if="auth.isAdmin" class="quiet-link" :to="{ path: '/_admin', hash: '#ai' }">{{ t('aiTurnOnLink') }}</RouterLink>
      </div>
      <p v-else-if="noSpaces" class="mb-4 max-w-3xl" role="status">
        {{ t('aiNoSpaces') }}
        <RouterLink v-if="auth.isAdmin" class="quiet-link" :to="{ path: '/_admin', hash: '#ai' }">{{ t('aiAllowSpaces') }}</RouterLink>
      </p>
      <div v-else class="mb-5 max-w-3xl text-sm text-[var(--c-text-muted)]">
        <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiAskSendsTo" />
        <AiProviderNotice v-if="status.embedding && embeddingElsewhere" :provider="status.embedding" sentence="aiMeaningSendsTo" />
        <details class="mt-1">
          <summary class="cursor-pointer">{{ t('aiSentDetails') }}</summary>
          <div class="mt-1 space-y-1">
            <p>{{ t('aiAskIntro') }}</p>
            <p>{{ t('aiAskWhatIsSent') }}</p>
            <p v-if="status.embedding">{{ t('aiMeaningWhatIsSent') }}</p>
            <p>{{ status.retentionDays ? t('aiChatKept', { count: status.retentionDays }) : t('aiChatNotKept') }}</p>
          </div>
        </details>
      </div>

      <!-- The list moves below the chat when they do not fit side by side, also because the text is enlarged. -->
      <div v-if="signedIn" class="flex flex-wrap items-start gap-6">
        <section ref="thread" class="min-w-0 grow-999 basis-[28rem]">
          <div class="space-y-6">
            <article
              v-for="turn in turns"
              :key="turn.id"
              :data-role="turn.role"
              :class="turn.role === 'user' ? 'scroll-mt-24 border-t border-[var(--c-border)] pt-4' : ''"
            >
              <h2 class="text-sm font-semibold text-[var(--c-text-muted)]">{{ t(turn.role === 'user' ? 'aiYou' : 'aiAnswerBy') }}</h2>
              <p v-if="turn.role === 'user'" class="mt-1 whitespace-pre-wrap break-words font-medium">{{ turn.content }}</p>
              <p v-else-if="turn.withheld" class="mt-1 text-[var(--c-text-muted)]">{{ t('aiWithheld') }}</p>
              <div v-else-if="turn.nothingAbout" class="mt-1">
                <p class="text-[var(--c-text-muted)]">{{ t('aiNoAnswer') }}</p>
                <p v-if="excluded" class="text-[var(--c-text-muted)]">{{ t('aiExcludedSpaces', { names: excluded }) }}</p>
                <RouterLink class="quiet-link text-sm" :to="{ path: '/_search', query: { q: turn.nothingAbout } }">{{ t('aiSearchInstead') }}</RouterLink>
              </div>
              <template v-else>
                <p v-if="turn.citations.some(({ draft }) => draft)" class="mt-1 font-semibold text-amber-700 dark:text-amber-400">
                  {{ t('aiFromDraft') }}
                </p>
                <div v-if="turn.citations.some(({ changed }) => changed)" class="mt-1 flex flex-wrap items-center gap-2">
                  <p class="font-semibold text-amber-700 dark:text-amber-400">{{ t('aiSourcesChanged') }}</p>
                  <button v-if="status.available && !noSpaces" class="btn-ghost text-sm" type="button" :disabled="Boolean(pending)" @click="askAgain(turn)">
                    {{ t('aiAskAgain') }}
                  </button>
                </div>
                <AiAnswerBody class="mt-1" :text="turn.content" :citations="turn.citations" />
                <p v-if="turn.truncated" class="mt-2 text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
                <div class="mt-2 text-sm">
                  <button v-if="turn.citations.length" class="btn-ghost" type="button" @click="copy(turn)">
                    {{ t(copied === turn.id ? 'aiCopied' : 'aiCopyAnswer') }}
                  </button>
                  <!-- An answer that names no page may only say that there is none. -->
                  <template v-else>
                    <p v-if="excluded" class="text-[var(--c-text-muted)]">{{ t('aiExcludedSpaces', { names: excluded }) }}</p>
                    <RouterLink class="quiet-link" :to="{ path: '/_search', query: { q: questionOf(turn) } }">{{ t('aiSearchInstead') }}</RouterLink>
                  </template>
                </div>
                <template v-if="turn.citations.length">
                  <h3 class="mt-3 text-sm font-semibold">{{ t('aiSources') }}</h3>
                  <ul class="mt-1 space-y-3 text-sm">
                    <li v-for="citation in turn.citations" :key="citation.n">
                      <div class="flex flex-wrap gap-x-2">
                        <span>[{{ citation.n }}]</span>
                        <RouterLink class="quiet-link min-w-0 break-words font-semibold" :to="sourceRoute(citation)">{{ citation.title }}</RouterLink>
                        <span v-if="citation.draft" class="font-semibold text-amber-700 dark:text-amber-400">{{ t('aiDraft') }}</span>
                        <span class="min-w-0 break-all font-mono text-[var(--c-text-muted)]">/{{ citation.path }}</span>
                      </div>
                      <p v-if="citation.excerpt" class="mt-1 line-clamp-3 break-words text-[var(--c-text-muted)]">{{ citation.excerpt }}</p>
                      <p v-if="citation.changed && citation.revisionId" class="mt-1">
                        {{ t('aiSourceChanged') }}
                        <RouterLink class="quiet-link" :to="{ path: '/_history/' + citation.path, query: { revision: citation.revisionId } }">
                          {{ t('aiSourceVersion') }}
                        </RouterLink>
                      </p>
                    </li>
                  </ul>
                </template>
              </template>
            </article>
          </div>
          <div v-if="busy" class="mt-4 text-sm text-[var(--c-text-muted)]">
            <div role="status">
              <p>{{ t('aiWaiting') }}</p>
              <p v-if="status.retentionDays">{{ t('aiKeptInList') }}</p>
            </div>
            <button class="btn-ghost mt-2" type="button" @click="giveUp">{{ t('aiStop') }}</button>
          </div>
          <p v-if="error" class="mt-4 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

          <form v-if="status.available && !noSpaces" class="mt-5 grid gap-3" @submit.prevent="ask">
            <FormField :label="t(turns.length ? 'aiFollowUp' : 'aiQuestion')" for-id="ai-question" :hint="t('aiSendHint')">
              <textarea
                id="ai-question"
                ref="field"
                v-model="question"
                class="input"
                rows="3"
                :maxlength="AI_QUESTION_MAX_CHARS"
                @keydown.ctrl.enter.prevent="ask"
                @keydown.meta.enter.prevent="ask"
              ></textarea>
            </FormField>
            <FormField :label="t('aiScope')" for-id="ai-scope" :hint="excluded ? t('aiExcludedSpaces', { names: excluded }) : undefined">
              <select id="ai-scope" v-model="spaceKey" class="input">
                <option value="">{{ t('aiScopeAll') }}</option>
                <option v-for="space in status.spaces" :key="space.key" :value="space.key">{{ space.name }}</option>
              </select>
            </FormField>
            <div class="flex flex-wrap items-center gap-2">
              <button class="btn-primary" type="submit" :disabled="Boolean(pending) || !question.trim()">{{ t('aiAskAction') }}</button>
              <span v-if="pending && !busy" class="text-sm text-[var(--c-text-muted)]" role="status">{{ t('aiOneAtATime') }}</span>
            </div>
          </form>
        </section>

        <aside v-if="conversations.length || status.available" class="min-w-0 grow basis-[15rem]" :aria-label="t('aiChats')">
          <h2 class="text-sm font-semibold">{{ t('aiChats') }}</h2>
          <p v-if="!conversations.length && !pending && !unanswered" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiNoChats') }}</p>
          <ul class="mt-1 divide-y divide-[var(--c-border)]">
            <li v-if="pending && !busy" class="py-2">
              <button class="quiet-link block w-full break-words text-left text-sm" type="button" @click="resume">
                <span class="line-clamp-2">{{ pending.question }}</span>
                <span class="block text-xs text-[var(--c-text-muted)]">{{ t('aiAnswering') }}</span>
              </button>
            </li>
            <li v-if="unanswered" class="py-2">
              <button class="quiet-link block w-full break-words text-left text-sm" type="button" @click="takeBack">
                <span class="line-clamp-2">{{ unanswered.question }}</span>
                <span class="block text-xs text-red-700 dark:text-red-400">{{ t('aiNotAnswered') }}</span>
              </button>
            </li>
            <li v-for="conversation in conversations" :key="conversation.id" class="flex flex-wrap items-center gap-2 py-2">
              <button
                class="min-w-0 flex-1 break-words text-left text-sm"
                :class="conversation.id === conversationId ? 'accent-text font-semibold' : 'quiet-link'"
                type="button"
                :aria-current="conversation.id === conversationId ? 'true' : undefined"
                @click="open(conversation.id)"
              >
                <span class="line-clamp-2">{{ conversation.title }}</span>
                <span class="block text-xs text-[var(--c-text-muted)]">{{ formatDateTime(conversation.updatedAt) }}</span>
              </button>
              <button class="btn-ghost text-xs" type="button" :aria-label="t('aiDeleteChat', { title: conversation.title })" @click="remove(conversation)">
                {{ t('delete') }}
              </button>
            </li>
          </ul>
        </aside>
      </div>
    </template>
    <div v-else-if="error">
      <p class="text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>
      <button class="btn-ghost mt-2" type="button" @click="load">{{ t('refresh') }}</button>
    </div>
  </div>
</template>
