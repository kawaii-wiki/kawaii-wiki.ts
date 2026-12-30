/** What the AI routes answer. The browser takes its types from here. */
import type { AiLocality, AiProviderKind } from '@kawaii-wiki/core'
import type { AiUsageTotal } from '../repositories/ai.ts'
import type { AiIndexStatus } from './indexer.ts'

export interface AiProviderDescription {
  readonly kind: AiProviderKind
  readonly model: string
  /** `cloud` also when the provider cannot be reached to be judged. */
  readonly locality: AiLocality
  /** The name of the service outside. Null for a server on this network. */
  readonly host: string | null
}

export interface AiStatus {
  readonly available: boolean
  readonly reason: 'not_configured' | 'disabled' | 'sign_in' | null
  readonly provider: AiProviderDescription | null
  /** The provider of search by meaning, when there is one. */
  readonly embedding: AiProviderDescription | null
  readonly retentionDays: number
  readonly maxInputChars: number
  /** Whether the space of the path that was asked about allows the provider. */
  readonly allowedHere: boolean | null
  /** The spaces that the person sees and whose text the provider may receive. */
  readonly spaces: ReadonlyArray<{ readonly key: string; readonly name: string }>
  /** Spaces that the person sees and that nothing is taken from, so that no answer passes for "not written". */
  readonly excludedSpaces: ReadonlyArray<{ readonly key: string; readonly name: string }>
}

export interface AiAssistResult {
  readonly text: string
  /** Addresses the model added, which were made inert. */
  readonly removed: readonly string[]
  readonly truncated: boolean
}

export interface AiCitation {
  readonly n: number
  readonly pageId: string
  readonly path: string
  readonly title: string
  /** The version of the page that the answer was made from. */
  readonly revisionId: string | null
  /** A few words of the page around what was asked for, as the page reads now. */
  readonly excerpt: string
  /** The heading above those words, or empty. */
  readonly anchor: string
  /** The page is not published yet. */
  readonly draft: boolean
  /** The page was changed after the answer was written. */
  readonly changed: boolean
}

export interface AiAnswer {
  /** Null when the conversation is not kept. */
  readonly conversationId: string | null
  /** Null when no page that may be used says anything about the question; then no model was asked. */
  readonly answer: string | null
  readonly citations: readonly AiCitation[]
  readonly truncated: boolean
}

export interface AiSearchHit {
  readonly path: string
  readonly title: string
  readonly snippet: string
  /** The heading above the quoted words, or empty. */
  readonly anchor: string
  readonly match: 'words' | 'meaning' | 'both'
  /** The page is not published yet. */
  readonly draft: boolean
}

export interface AiSearchResult {
  /** Whether meaning was compared, or only words. */
  readonly byMeaning: boolean
  readonly hits: readonly AiSearchHit[]
}

export interface AiConversationSummary {
  readonly id: string
  readonly title: string
  readonly updatedAt: number
}

export interface AiConversationMessage {
  readonly id: string
  readonly role: 'user' | 'assistant'
  readonly content: string
  readonly citations: readonly AiCitation[]
  /** The answer is withheld, because a page it was made from can no longer be read. */
  readonly withheld: boolean
}

export interface AiConversation extends AiConversationSummary {
  readonly messages: readonly AiConversationMessage[]
}

export interface AiEndpointView extends AiProviderDescription {
  /** The configured address. It never holds a credential. */
  readonly baseUrl: string
  readonly reachable: boolean
}

export interface AiAdminView {
  readonly configured: boolean
  readonly enabled: boolean
  readonly provider: AiEndpointView | null
  readonly embedding: AiEndpointView | null
  readonly localOnly: boolean
  readonly retentionDays: number
  readonly limits: {
    readonly userDailyRequests: number
    readonly dailyRequests: number
    readonly dailyIndexRequests: number
    readonly requestsPerMinute: number
    readonly concurrency: number
    readonly maxInputChars: number
    readonly maxOutputTokens: number
    readonly timeoutSeconds: number
  } | null
  readonly index: AiIndexStatus | null
  /** Requests of people in the last 24 hours that count against the limit of the site. */
  readonly requestsToday: number
  /** The last 30 days. */
  readonly usage: readonly AiUsageTotal[]
}
