<script lang="ts">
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
let pending: Pending | null = null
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
const busy = ref(false)
const error = ref<string | null>(null)
const field = ref<HTMLTextAreaElement | null>(null)
const thread = ref<HTMLElement | null>(null)
let turnNumber = 0
let gone = false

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
  if (pending && pending.userId !== auth.user?.id) abandon()
  const chat = text(route.query.chat)
  const waiting = pending
  if (waiting && !question.value && (!chat || chat === waiting.conversationId)) {
    if (waiting.conversationId) await show(waiting.conversationId)
    await follow(waiting, true)
    return
  }
  if (signedIn.value && chat) await open(chat)
  await nextTick()
  if (question.value) field.value?.focus()
}

/** Gives the question up: nothing more is waited for, and the server stops. */
function abandon(): void {
  pending?.controller.abort()
  pending = null
  busy.value = false
}

function reset(): void {
  // A question that is followed here is given up; one that only waits elsewhere is left alone.
  if (busy.value) abandon()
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
  try {
    const found = await Api.aiConversation(id)
    if (gone) return
    conversationId.value = found.id
    turns.value = [...found.messages]
    keepInAddress(found.id)
    await nextTick()
    // The list may be far below the chat, so the last exchange is brought into view.
    const asked = thread.value?.querySelectorAll('[data-role="user"]')
    asked?.[asked.length - 1]?.scrollIntoView?.({ block: 'start' })
  } catch (cause) {
    error.value = friendlyError(cause)
    keepInAddress(null)
  }
}

async function open(id: string): Promise<void> {
  reset()
  await show(id)
}

/** Waits for the answer. `again` when this is not the view that asked. */
async function follow(current: Pending, again = false): Promise<void> {
  busy.value = true
  const asked: Turn = { id: `asked-${++turnNumber}`, role: 'user', content: current.question, citations: [] }
  turns.value.push(asked)
  try {
    const answered = await current.answer
    // Left for the next view when this one is gone.
    if (gone || pending !== current) return
    pending = null
    busy.value = false
    if (again && answered.conversationId) {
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
  } catch (cause) {
    if (gone || pending !== current) return
    pending = null
    busy.value = false
    error.value = friendlyError(cause)
    // By its id: what the list gives back is not the object that was put in.
    turns.value = turns.value.filter((turn) => turn.id !== asked.id)
    question.value = current.question
  }
}

async function ask(): Promise<void> {
  const asked = question.value.trim()
  if (!asked || busy.value || noSpaces.value) return
  abandon()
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
  // Somebody may have to come back for it, so a failure is not left unheard.
  current.answer.catch(() => {})
  pending = current
  error.value = null
  question.value = ''
  await follow(current)
}

function giveUp(): void {
  const last = turns.value.at(-1)
  abandon()
  if (last?.role === 'user') {
    turns.value.pop()
    question.value = last.content
  }
}

/** The answer with where it came from, to hand on. */
async function copy(turn: Turn): Promise<void> {
  const sources = turn.citations.map((citation) =>
    `[${citation.n}] ${citation.title} ${new URL(router.resolve(sourceRoute(citation)).href, window.location.origin).href}`)
  try {
    await navigator.clipboard.writeText([turn.content, ...sources].join('\n'))
    copied.value = turn.id
  } catch {
    copied.value = null
  }
}

async function remove(conversation: AiConversationSummary): Promise<void> {
  const message = t('aiDeleteChatConfirm', { title: conversation.title })
  if (!await dialogs.confirm({ message, confirmLabel: t('aiDeleteChatAction'), danger: true })) return
  try {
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
onMounted(load)
onBeforeUnmount(() => {
  // A chat that is kept gets its answer also when the view is left; otherwise nobody would see it.
  if (!status.value?.retentionDays) abandon()
  gone = true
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
                <RouterLink class="quiet-link text-sm" :to="{ path: '/_search', query: { q: turn.nothingAbout } }">{{ t('aiSearchInstead') }}</RouterLink>
              </div>
              <template v-else>
                <p v-if="turn.citations.some(({ draft }) => draft)" class="mt-1 font-semibold text-amber-700 dark:text-amber-400">
                  {{ t('aiFromDraft') }}
                </p>
                <AiAnswerBody class="mt-1" :text="turn.content" :citations="turn.citations" />
                <p v-if="turn.truncated" class="mt-2 text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
                <div class="mt-2 flex flex-wrap items-center gap-3 text-sm">
                  <button class="btn-ghost" type="button" @click="copy(turn)">{{ t(copied === turn.id ? 'aiCopied' : 'aiCopyAnswer') }}</button>
                  <!-- An answer that names no page may only say that there is none. -->
                  <RouterLink v-if="!turn.citations.length" class="quiet-link" to="/_search">{{ t('search') }}</RouterLink>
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
                      <p v-if="citation.excerpt" class="mt-1 line-clamp-2 break-words text-[var(--c-text-muted)]">{{ citation.excerpt }}</p>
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
          <div v-if="busy" class="mt-4 text-sm text-[var(--c-text-muted)]" role="status">
            <p>{{ t('aiWaiting') }}</p>
            <p v-if="status.retentionDays">{{ t('aiKeptInList') }}</p>
          </div>
          <p v-if="error" class="mt-4 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

          <form v-if="status.available && !noSpaces" class="mt-5 grid gap-3" @submit.prevent="ask">
            <FormField :label="t('aiQuestion')" for-id="ai-question" :hint="t('aiSendHint')">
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
            <div class="flex flex-wrap gap-2">
              <button class="btn-primary" type="submit" :disabled="busy || !question.trim()">{{ t('aiAskAction') }}</button>
              <button v-if="busy" class="btn-ghost" type="button" @click="giveUp">{{ t('aiStop') }}</button>
            </div>
          </form>
        </section>

        <aside v-if="conversations.length || status.available" class="min-w-0 grow basis-[15rem]" :aria-label="t('aiChats')">
          <h2 class="text-sm font-semibold">{{ t('aiChats') }}</h2>
          <p v-if="!conversations.length" class="mt-1 text-sm text-[var(--c-text-muted)]">{{ t('aiNoChats') }}</p>
          <ul class="mt-1 divide-y divide-[var(--c-border)]">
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
