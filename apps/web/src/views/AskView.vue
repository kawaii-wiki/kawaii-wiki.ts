<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AI_QUESTION_MAX_CHARS } from '@kawaii-wiki/core'
import { Api, type AiCitation, type AiConversationSummary, type AiStatus } from '@/lib/api'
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
const busy = ref(false)
const error = ref<string | null>(null)
const field = ref<HTMLTextAreaElement | null>(null)
const thread = ref<HTMLElement | null>(null)
let request: AbortController | null = null
let turnNumber = 0
let gone = false

const unavailable = computed(() => status.value?.reason === 'sign_in' ? 'aiSignIn'
  : status.value?.reason === 'disabled' ? 'aiDisabled' : 'aiNotConfigured')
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
    if (status.value.available) await loadConversations()
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    loading.value = false
  }
  const chat = text(route.query.chat)
  if (status.value?.available && chat) await open(chat)
  await nextTick()
  if (question.value) field.value?.focus()
}

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

function reset(): void {
  stop()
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

async function open(id: string): Promise<void> {
  reset()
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

async function ask(): Promise<void> {
  const asked = question.value.trim()
  if (!asked || busy.value || noSpaces.value) return
  const mine = new AbortController()
  request = mine
  busy.value = true
  error.value = null
  const pending: Turn = { id: `asked-${++turnNumber}`, role: 'user', content: asked, citations: [] }
  turns.value.push(pending)
  question.value = ''
  try {
    const answered = await Api.aiAsk({
      question: asked,
      ...(conversationId.value ? { conversationId: conversationId.value } : {}),
      ...(spaceKey.value ? { spaceKey: spaceKey.value } : {}),
    }, mine.signal)
    if (gone || request !== mine) return
    turns.value.push({
      id: `answered-${turnNumber}`,
      role: 'assistant',
      content: answered.answer ?? '',
      citations: answered.citations,
      truncated: answered.truncated,
      ...(answered.answer === null ? { nothingAbout: asked } : {}),
    })
    if (answered.conversationId) {
      conversationId.value = answered.conversationId
      keepInAddress(answered.conversationId)
      await loadConversations()
    }
  } catch (cause) {
    if (gone || request !== mine) return
    error.value = friendlyError(cause)
    // By its id: what the list gives back is not the object that was put in.
    turns.value = turns.value.filter((turn) => turn.id !== pending.id)
    question.value = asked
  } finally {
    if (request === mine) busy.value = false
  }
}

function giveUp(): void {
  const last = turns.value.at(-1)
  stop()
  if (last?.role === 'user') {
    turns.value.pop()
    question.value = last.content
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
  if (!status.value?.retentionDays) stop()
  gone = true
})
</script>

<template>
  <div class="min-w-0 max-w-5xl">
    <h1 class="page-title mb-2">{{ t('aiAskWiki') }}</h1>
    <Skeleton v-if="loading" :label="t('loading')" :lines="4" />
    <div v-else-if="status && !status.available" class="text-[var(--c-text-muted)]">
      <p>{{ t(unavailable) }}</p>
      <RouterLink v-if="status.reason === 'sign_in'" class="quiet-link" :to="{ path: '/_login', query: { redirect: route.fullPath } }">{{ t('signIn') }}</RouterLink>
      <RouterLink v-else-if="auth.isAdmin" class="quiet-link" :to="{ path: '/_admin', hash: '#ai' }">{{ t('aiTurnOnLink') }}</RouterLink>
    </div>
    <template v-else-if="status">
      <div class="mb-5 max-w-3xl text-sm text-[var(--c-text-muted)]">
        <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiSendsTo" />
        <AiProviderNotice v-if="status.embedding && embeddingElsewhere" :provider="status.embedding" sentence="aiMeaningSendsTo" />
        <details class="mt-1">
          <summary class="cursor-pointer">{{ t('aiSentDetails') }}</summary>
          <div class="mt-1 space-y-1">
            <p>{{ t('aiAskWhatIsSent') }}</p>
            <p v-if="status.embedding">{{ t('aiMeaningWhatIsSent') }}</p>
            <p>{{ status.retentionDays ? t('aiChatKept', { count: status.retentionDays }) : t('aiChatNotKept') }}</p>
            <p>{{ t('aiAskIntro') }}</p>
          </div>
        </details>
      </div>

      <p v-if="noSpaces" class="mb-4 max-w-3xl" role="status">
        {{ t('aiNoSpaces') }}
        <RouterLink v-if="auth.isAdmin" class="quiet-link" :to="{ path: '/_admin', hash: '#ai' }">{{ t('aiAllowSpaces') }}</RouterLink>
      </p>

      <!-- The list moves below the chat when they do not fit side by side, also because the text is enlarged. -->
      <div class="flex flex-wrap items-start gap-6">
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
                <AiAnswerBody class="mt-1" :text="turn.content" :citations="turn.citations" />
                <p v-if="turn.truncated" class="mt-2 text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
                <template v-if="turn.citations.length">
                  <h3 class="mt-3 text-sm font-semibold">{{ t('aiSources') }}</h3>
                  <ul class="mt-1 space-y-3 text-sm">
                    <li v-for="citation in turn.citations" :key="citation.n">
                      <div class="flex flex-wrap gap-x-2">
                        <span>[{{ citation.n }}]</span>
                        <RouterLink class="quiet-link min-w-0 break-words font-semibold" :to="'/' + citation.path">{{ citation.title }}</RouterLink>
                        <span v-if="citation.draft" class="font-semibold text-amber-700 dark:text-amber-400">{{ t('aiDraft') }}</span>
                        <span class="min-w-0 break-all font-mono text-[var(--c-text-muted)]">/{{ citation.path }}</span>
                      </div>
                      <p v-if="citation.excerpt" class="mt-1 break-words text-[var(--c-text-muted)]">{{ citation.excerpt }}</p>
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

          <form v-if="!noSpaces" class="mt-5 grid gap-3" @submit.prevent="ask">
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
            <FormField :label="t('aiScope')" for-id="ai-scope">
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

        <aside class="min-w-0 grow basis-[15rem]" :aria-label="t('aiChats')">
          <button class="btn-ghost" type="button" @click="newChat">{{ t('aiNewChat') }}</button>
          <h2 class="mt-4 text-sm font-semibold">{{ t('aiChats') }}</h2>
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
