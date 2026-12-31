/**
 * What the AI features store. The index holds vectors and hashes, never the text
 * of a page. Usage holds counts, never what was asked or answered.
 */
import type { AI_MESSAGE_ROLES, AI_USAGE_KINDS, AI_USAGE_STATUSES } from '../db/schema-enums.ts'

export type AiUsageKind = (typeof AI_USAGE_KINDS)[number]
export type AiUsageStatus = (typeof AI_USAGE_STATUSES)[number]

export interface AiIndexState {
  readonly pageId: string
  /** The `updatedAt` of the page that was indexed; 0 before the first time. */
  readonly version: number
  readonly model: string
  readonly attempts: number
  readonly nextAttemptAt: number
}

export interface AiIndexEntry extends AiIndexState {
  /** JSON: the hash and the vector of each part of the page. */
  readonly chunks: string
}

export interface AiUsageRecord {
  readonly id: string
  /** Null for the work of indexing, which nobody asked for. */
  readonly userId: string | null
  readonly kind: AiUsageKind
  readonly provider: string
  readonly model: string
  readonly createdAt: number
  readonly durationMs: number | null
  readonly inputTokens: number | null
  readonly outputTokens: number | null
  readonly status: AiUsageStatus
}

export type AiUsageResult = Pick<AiUsageRecord, 'status' | 'durationMs' | 'inputTokens' | 'outputTokens'>

export interface AiUsageTotal {
  readonly kind: AiUsageKind
  readonly provider: string
  readonly model: string
  readonly status: AiUsageStatus
  readonly requests: number
  readonly durationMs: number
  readonly inputTokens: number
  readonly outputTokens: number
}

/** Who a limit counts: one person, everybody who asked for something, or indexing. */
export type AiUsageScope = { readonly userId: string } | 'requests' | 'index'

export interface AiConversationRecord {
  readonly id: string
  readonly userId: string
  readonly title: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface AiMessageRecord {
  readonly id: string
  readonly conversationId: string
  readonly position: number
  readonly role: (typeof AI_MESSAGE_ROLES)[number]
  readonly content: string
  /** JSON: the pages the text was made from. */
  readonly sources: string
  readonly createdAt: number
}

export interface AiRepository {
  indexStates(): Promise<AiIndexState[]>
  indexEntries(pageIds: readonly string[]): Promise<AiIndexEntry[]>
  /** Take a page over until `until`, so that only one instance pays for it. */
  claimIndex(pageId: string, now: number, until: number): Promise<boolean>
  saveIndex(entry: AiIndexEntry): Promise<void>
  removeIndex(pageIds: readonly string[]): Promise<void>
  clearIndex(): Promise<void>

  insertUsage(record: AiUsageRecord): Promise<void>
  finishUsage(id: string, result: AiUsageResult): Promise<void>
  /** Requests since then that count against a limit, which refused ones do not. */
  countUsage(since: number, scope: AiUsageScope): Promise<number>
  usageTotals(since: number): Promise<AiUsageTotal[]>
  deleteUsageBefore(time: number): Promise<void>

  insertConversation(record: AiConversationRecord): Promise<void>
  findConversation(id: string): Promise<AiConversationRecord | undefined>
  listConversations(userId: string, limit: number): Promise<AiConversationRecord[]>
  touchConversation(id: string, updatedAt: number): Promise<void>
  listMessages(conversationId: string): Promise<AiMessageRecord[]>
  insertMessages(records: readonly AiMessageRecord[]): Promise<void>
  /** Answers that still have their text, after this id, for removing what came from purged pages. */
  listAnswers(afterId: string, limit: number): Promise<AiMessageRecord[]>
  eraseMessage(id: string): Promise<void>
  deleteConversation(id: string): Promise<void>
  deleteConversationsBefore(time: number): Promise<void>
}
