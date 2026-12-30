/** Who may read and write the comments of a page. Its editors decide with labels. */
import { can, parseJsonStringArray, type Principal } from '@kawaii-wiki/core'
import { COMMENTS_OFF_LABEL } from '../repositories/comments.ts'

export type CommentAccessMode = 'off' | 'read-only' | 'authenticated' | 'group' | 'open'

export interface CommentPolicyView {
  readonly mode: CommentAccessMode
  readonly visible: boolean
  readonly writable: boolean
  readonly groupKey: string | null
  /** May resolve, reopen and attach any thread, not only their own. */
  readonly manageable: boolean
  /** The space of the page is archived, so every comment stays as it is, also for the person who wrote it. */
  readonly archived: boolean
}

const PREFIX = 'kawaii-wiki-comments-'
const GROUP_PREFIX = `${PREFIX}group-`

/** The group that the labels of a page give its comments to, when one does. */
export const commentGroupOf = (labels: readonly string[]): string | null =>
  labels.find((label) => label.startsWith(GROUP_PREFIX))?.slice(GROUP_PREFIX.length).trim() || null

const modeOf = (labels: readonly string[], groupKey: string | null): CommentAccessMode => {
  if (labels.includes(COMMENTS_OFF_LABEL)) return 'off'
  if (labels.includes(`${PREFIX}read-only`)) return 'read-only'
  if (labels.includes(`${PREFIX}open`)) return 'open'
  return groupKey ? 'group' : 'authenticated'
}

const canWrite = (mode: CommentAccessMode, groupKey: string | null, path: string, principal: Principal | null): boolean => {
  if (mode === 'open') return true
  if (mode === 'authenticated') return Boolean(principal) && can(principal, 'comment:write', { path })
  return mode === 'group' && Boolean(principal?.groups?.includes(groupKey ?? ''))
}

export const canManageComments = (path: string, principal: Principal | null): boolean =>
  Boolean(principal) && (can(principal, 'page:update', { path }) || can(principal, 'admin:access'))

export const commentPolicyFor = (
  page: { readonly path: string; readonly labels: string },
  principal: Principal | null,
  /** `readable`: no rule hides the comments from them. */
  { readable, archived }: { readonly readable: boolean; readonly archived: boolean },
): CommentPolicyView => {
  const labels = parseJsonStringArray(page.labels)
  const groupKey = commentGroupOf(labels)
  const mode = modeOf(labels, groupKey)
  return {
    mode,
    visible: readable && mode !== 'off',
    writable: !archived && canWrite(mode, groupKey, page.path, principal),
    groupKey,
    manageable: readable && !archived && canManageComments(page.path, principal),
    archived,
  }
}
