/**
 * Comments that somebody has begun and not sent, until the tab is closed. They are kept outside of
 * the views: to comment on words that are not saved yet, people save the page, and that leaves the editor.
 */
import { shallowReactive } from 'vue'
import type { CommentPlace } from './api'
import type { MentionDraft } from './mentionDraft'

export interface PageDrafts {
  /** By the field they are written in. */
  readonly texts: Map<string, MentionDraft>
  /** What the comment that was begun in the editor is about. */
  place: CommentPlace | null
}

export const EDITOR_DRAFT = 'editor'
export const PAGE_DRAFT = 'page'
export const newThreadDraft = ({ blockId, exact }: CommentPlace): string => `new:${blockId}:${exact ?? ''}`

const kept = new Map<string, PageDrafts>()
/** Somebody else may sign in in the same tab. */
const keyOf = (userId: string | null, path: string): string => JSON.stringify([userId, path])

export const draftsOf = (userId: string | null, path: string): PageDrafts => {
  const key = keyOf(userId, path)
  const drafts = kept.get(key) ?? { texts: shallowReactive(new Map<string, MentionDraft>()), place: null }
  kept.set(key, drafts)
  return drafts
}

/** The page has a new path. */
export const moveDrafts = (userId: string | null, from: string, to: string): void => {
  const drafts = kept.get(keyOf(userId, from))
  if (!drafts || from === to) return
  kept.set(keyOf(userId, to), drafts)
  kept.delete(keyOf(userId, from))
}

export const hasText = (draft: MentionDraft | undefined): draft is MentionDraft => Boolean(draft?.text.trim())
