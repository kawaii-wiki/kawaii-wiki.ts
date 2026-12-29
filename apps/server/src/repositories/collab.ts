import type { COLLAB_CHANGE_KINDS } from '../db/schema-enums.ts'

/**
 * - `update`: a change to the shared document (a Yjs update in base64)
 * - `awareness`: who is there and where their cursors are (y-protocols, base64)
 * - `saving`: the hash of a text that is about to be saved
 * - `saved`: the page version that this save produced, and the hash of its text
 */
export type CollabChangeKind = (typeof COLLAB_CHANGE_KINDS)[number]

export interface CollabChange {
  readonly sessionId: string
  /** The server process that wrote it. */
  readonly sourceId: string
  readonly kind: CollabChangeKind
  readonly data: string
  readonly createdAt: number
}

export interface CollabChangeRecord extends CollabChange {
  readonly id: number
}

export interface CollabSessionRecord {
  readonly sessionId: string
  /** Everything since the session started, oldest first. */
  readonly changes: readonly CollabChangeRecord[]
}

/** Lets several server processes work on the same shared editing sessions. A page has one session at a time. */
export interface CollabStore {
  load(path: string): Promise<CollabSessionRecord | undefined>
  /**
   * Start a session with its first changes, in place of the session `replaces`.
   * Returns false when another process was first; load its session instead.
   */
  create(path: string, sessionId: string, first: readonly CollabChange[], replaces: string | null): Promise<boolean>
  append(changes: readonly CollabChange[]): Promise<void>
  /** Changes by other processes after each session's `afterId`, oldest first. */
  listSince(
    sessions: ReadonlyArray<{ readonly sessionId: string; readonly afterId: number }>,
    exceptSourceId: string,
  ): Promise<CollabChangeRecord[]>
  /** Mark sessions as in use, so that `prune` keeps them. Returns the ones that still exist. */
  touch(sessionIds: readonly string[], now: number): Promise<string[]>
  /** Delete the sessions not used since `before`, what is left of ended ones, and cursors from before then. */
  prune(before: number): Promise<void>
}
