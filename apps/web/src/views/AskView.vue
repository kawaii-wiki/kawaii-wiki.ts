<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { AI_QUESTION_MAX_CHARS } from '@kawaii-wiki/core'
import { Api, type AiCitation, type AiConversationSummary, type AiStatus, type SpaceView } from '@/lib/api'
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
  /** No page said anything, so no model was asked. */
  readonly nothing?: boolean
}

const route = useRoute()
const auth = useAuth()
const dialogs = useDialogs()
const { t, formatDateTime } = useI18n()

const status = ref<AiStatus | null>(null)
const loading = ref(true)
const conversations = ref<AiConversationSummary[]>([])
const conversationId = ref<string | null>(null)
const turns = ref<Turn[]>([])
const question = ref(typeof route.query.q === 'string' ? route.query.q.slice(0, AI_QUESTION_MAX_CHARS) : '')
const spaces = ref<SpaceView[]>([])
const spaceKey = ref('')
const pathPrefix = ref('')
const busy = ref(false)
const error = ref<string | null>(null)
let request: AbortController | null = null
let turnNumber = 0

const unavailable = computed(() => status.value?.reason === 'sign_in' ? 'aiSignIn'
  : status.value?.reason === 'disabled' ? 'aiDisabled' : 'aiNotConfigured')

async function loadConversations(): Promise<void> {
  conversations.value = await Api.aiConversations()
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    status.value = await Api.aiStatus()
    if (status.value.available) {
      await loadConversations()
      spaces.value = await Api.spaces().catch(() => [])
    }
  } catch (cause) {
    error.value = friendlyError(cause)
  } finally {
    loading.value = false
  }
}

function stop(): void {
  request?.abort()
  request = null
  busy.value = false
}

function newChat(): void {
  stop()
  conversationId.value = null
  turns.value = []
  error.value = null
}

async function open(id: string): Promise<void> {
  stop()
  error.value = null
  try {
    const found = await Api.aiConversation(id)
    conversationId.value = found.id
    turns.value = [...found.messages]
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}

async function ask(): Promise<void> {
  const asked = question.value.trim()
  if (!asked || busy.value) return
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
      ...(pathPrefix.value.trim() ? { pathPrefix: pathPrefix.value.trim() } : {}),
    }, mine.signal)
    if (request !== mine) return
    turns.value.push({
      id: `answered-${turnNumber}`,
      role: 'assistant',
      content: answered.answer ?? '',
      citations: answered.citations,
      truncated: answered.truncated,
      nothing: answered.answer === null,
    })
    if (answered.conversationId) {
      conversationId.value = answered.conversationId
      await loadConversations()
    }
  } catch (cause) {
    if (request !== mine) return
    error.value = friendlyError(cause)
    turns.value = turns.value.filter((turn) => turn !== pending)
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
  if (!await dialogs.confirm({ message: t('aiDeleteChatConfirm'), confirmLabel: t('aiDeleteChatAction'), danger: true })) return
  try {
    await Api.aiDeleteConversation(conversation.id)
    if (conversationId.value === conversation.id) newChat()
    await loadConversations()
  } catch (cause) {
    error.value = friendlyError(cause)
  }
}

// Somebody else who signs in here must not find the chats of the one before on the screen.
watch(() => auth.user?.id, () => {
  newChat()
  conversations.value = []
  void load()
})
onMounted(load)
onBeforeUnmount(stop)
</script>

<template>
  <div class="min-w-0 max-w-5xl">
    <h1 class="page-title mb-2">{{ t('aiAskWiki') }}</h1>
    <Skeleton v-if="loading" :label="t('loading')" :lines="4" />
    <p v-else-if="status && !status.available" class="text-[var(--c-text-muted)]">
      {{ t(unavailable) }}
      <RouterLink v-if="status.reason === 'sign_in'" class="quiet-link" :to="{ path: '/_login', query: { redirect: route.fullPath } }">{{ t('signIn') }}</RouterLink>
    </p>
    <template v-else-if="status">
      <div class="mb-5 max-w-3xl text-sm text-[var(--c-text-muted)]">
        <p>{{ t('aiAskIntro') }}</p>
        <p>{{ t('aiAskWhatIsSent') }}</p>
        <AiProviderNotice v-if="status.provider" :provider="status.provider" sentence="aiSendsTo" />
        <AiProviderNotice v-if="status.embedding" :provider="status.embedding" sentence="aiMeaningSendsTo" />
        <p>{{ status.retentionDays ? t('aiChatKept', { count: status.retentionDays }) : t('aiChatNotKept') }}</p>
      </div>

      <!-- The list moves below the chat when they do not fit side by side, also because the text is enlarged. -->
      <div class="flex flex-wrap items-start gap-6">
        <section class="min-w-0 grow-999 basis-[28rem]">
          <div class="space-y-6">
            <article v-for="turn in turns" :key="turn.id" :class="turn.role === 'user' ? 'border-t border-[var(--c-border)] pt-4' : ''">
              <h2 class="text-sm font-semibold text-[var(--c-text-muted)]">{{ t(turn.role === 'user' ? 'aiYou' : 'aiAnswerBy') }}</h2>
              <p v-if="turn.role === 'user'" class="mt-1 whitespace-pre-wrap break-words font-medium">{{ turn.content }}</p>
              <p v-else-if="turn.withheld" class="mt-1 text-[var(--c-text-muted)]">{{ t('aiWithheld') }}</p>
              <p v-else-if="turn.nothing" class="mt-1 text-[var(--c-text-muted)]">{{ t('aiNoAnswer') }}</p>
              <template v-else>
                <AiAnswerBody class="mt-1" :text="turn.content" :citations="turn.citations" />
                <p v-if="turn.truncated" class="mt-2 text-sm text-amber-700 dark:text-amber-400">{{ t('aiTruncated') }}</p>
                <template v-if="turn.citations.length">
                  <h3 class="mt-3 text-sm font-semibold">{{ t('aiSources') }}</h3>
                  <ul class="mt-1 space-y-1 text-sm">
                    <li v-for="citation in turn.citations" :key="citation.n" class="flex flex-wrap gap-x-2 break-all">
                      <span>[{{ citation.n }}]</span>
                      <RouterLink class="quiet-link" :to="'/' + citation.path">{{ citation.title }}</RouterLink>
                      <span class="font-mono text-[var(--c-text-muted)]">/{{ citation.path }}</span>
                      <RouterLink
                        v-if="citation.revisionId"
                        class="quiet-link"
                        :to="{ path: '/_history/' + citation.path, query: { revision: citation.revisionId } }"
                      >
                        {{ t('aiSourceVersion') }}
                      </RouterLink>
                    </li>
                  </ul>
                </template>
              </template>
            </article>
          </div>
          <p v-if="busy" class="mt-4 text-sm text-[var(--c-text-muted)]" role="status">{{ t('aiWaiting') }}</p>
          <p v-if="error" class="mt-4 text-sm text-red-700 dark:text-red-400" role="alert">{{ error }}</p>

          <form class="mt-5 grid gap-3" @submit.prevent="ask">
            <FormField :label="t('aiQuestion')" for-id="ai-question">
              <textarea
                id="ai-question"
                v-model="question"
                class="input"
                rows="3"
                :maxlength="AI_QUESTION_MAX_CHARS"
                @keydown.ctrl.enter.prevent="ask"
                @keydown.meta.enter.prevent="ask"
              ></textarea>
            </FormField>
            <div class="flex flex-wrap items-end gap-3">
              <FormField class="min-w-0 grow basis-[14rem]" :label="t('aiScope')" for-id="ai-scope">
                <select id="ai-scope" v-model="spaceKey" class="input">
                  <option value="">{{ t('aiScopeAll') }}</option>
                  <option v-for="space in spaces" :key="space.key" :value="space.key">{{ space.name }}</option>
                </select>
              </FormField>
              <FormField class="min-w-0 grow basis-[14rem]" :label="t('aiScopePath')" for-id="ai-path">
                <input id="ai-path" v-model="pathPrefix" class="input font-mono text-sm" maxlength="1000" />
              </FormField>
            </div>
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
                {{ conversation.title }}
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
