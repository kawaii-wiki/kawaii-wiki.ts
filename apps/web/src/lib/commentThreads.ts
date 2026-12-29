import type { PageComment } from './api'

export interface Thread {
  readonly root: PageComment
  readonly replies: readonly PageComment[]
}

export interface ThreadGroups {
  /** On the text, in the order of the page. */
  readonly placed: Thread[]
  /** Their text is no longer on the page. */
  readonly detached: Thread[]
  /** About the page as a whole. */
  readonly page: Thread[]
}

export const threadsOf = (comments: readonly PageComment[]): Thread[] => {
  const roots = new Set(comments.filter(({ threadId }) => !threadId).map(({ id }) => id))
  const replies = new Map<string, PageComment[]>()
  for (const comment of comments) {
    if (!comment.threadId || !roots.has(comment.threadId)) continue
    replies.set(comment.threadId, [...replies.get(comment.threadId) ?? [], comment])
  }
  // A reply whose first comment is missing is still shown.
  return comments
    .filter(({ threadId }) => !threadId || !roots.has(threadId))
    .map((root) => ({ root, replies: replies.get(root.id) ?? [] }))
}

export const isPlaced = ({ root }: Thread): boolean => Boolean(root.anchor && root.anchor.state !== 'detached')

export const groupThreads = (threads: readonly Thread[]): ThreadGroups => ({
  placed: threads.filter(isPlaced).sort((a, b) => a.root.anchor!.position - b.root.anchor!.position),
  detached: threads.filter(({ root }) => root.anchor?.state === 'detached'),
  page: threads.filter(({ root }) => !root.anchor),
})

export const threadWith = (threads: readonly Thread[], commentId: string): Thread | undefined =>
  threads.find(({ root, replies }) => root.id === commentId || replies.some(({ id }) => id === commentId))

const HASH = '#comment-'
export const commentHash = (id: string): string => `${HASH}${id}`
export const commentIdFromHash = (hash: string): string | null =>
  hash.startsWith(HASH) ? decodeURIComponent(hash.slice(HASH.length)) || null : null
