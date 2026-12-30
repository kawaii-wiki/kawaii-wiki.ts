/**
 * Comments on pages, as threads about the page, one of its blocks, or a few words.
 *
 * A comment is found by its id, but whether somebody may touch or even know it is
 * a question about its page. Losing access to a page, or to its comments, also ends
 * access to one's own comments on it: they quote it.
 */
import {
  can,
  type AppError,
  err,
  forbidden,
  isReadOnlySpace,
  listBlocks,
  MAX_MENTIONED_USERS,
  mentionedHandles,
  mentionedUserIds,
  normalizePath,
  notFound,
  ok,
  type Principal,
  type Result,
  validationError,
} from '@kawaii-wiki/core'
import type { CommentDetails, CommentRecord, CommentRepository } from '../repositories/comments.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { AuthzService } from './authz.ts'
import {
  anchorView,
  attachedAgain,
  newAnchorRecord,
  placeComment,
  type CommentAnchorView,
  type CommentPlaceInput,
} from './comment-anchors.ts'
import { canManageComments, commentPolicyFor, type CommentPolicyView } from './comment-policy.ts'
import { exportComments, readTransferredComments, type TransferredComment } from './comment-transfer.ts'
import { handleOf, type MentionedUserView, type MentionService } from './mentions.ts'
import type { PageAccessService } from './page-access.ts'
import type { PageService } from './pages.ts'
import type { SearchIndexer } from './search.ts'

export type { CommentAnchorView, CommentPlaceInput } from './comment-anchors.ts'
export type { CommentAccessMode, CommentPolicyView } from './comment-policy.ts'

export interface CommentView {
  readonly id: string
  readonly path: string
  readonly body: string
  readonly authorId: string | null
  /** Display name of the author, or null if unknown/deleted. */
  readonly authorName: string | null
  /** Names that were typed as `@name`, and in the same form those of the people who were chosen from the list. */
  readonly mentions: string[]
  readonly resolvedAt: number | null
  readonly createdAt: number
  readonly updatedAt: number
  /** The comment that this one answers, or null for the first of a thread. */
  readonly threadId: string | null
  /** Null for a reply, and for a thread about the whole page. */
  readonly anchor: CommentAnchorView | null
  /** The accounts that the text means without doubt, and who may read the page. */
  readonly mentionedUsers: MentionedUserView[]
  /** The text was deleted, but the thread goes on. */
  readonly deleted: boolean
  /** When it came from another wiki, or from a backup. */
  readonly importedAt: number | null
}

export interface NewCommentInput {
  readonly body: string
  /** Answer this thread. */
  readonly threadId?: string | null
  /** Begin a thread about this place. */
  readonly anchor?: CommentPlaceInput | null
}

export interface RemovedComment {
  readonly id: string
  readonly path: string
}

export interface CommentService {
  policy(path: string, principal: Principal | null): Promise<Result<CommentPolicyView, AppError>>
  /** For callers that checked that the page may be read. */
  list(path: string): Promise<Result<CommentView[], AppError>>
  create(path: string, input: NewCommentInput, principal: Principal | null): Promise<Result<CommentView, AppError>>
  update(id: string, body: string, principal: Principal | null): Promise<Result<CommentUpdate, AppError>>
  resolve(id: string, principal: Principal | null): Promise<Result<CommentView, AppError>>
  reopen(id: string, principal: Principal | null): Promise<Result<CommentView, AppError>>
  /** Show where the comment belongs, above all when its place was lost. */
  attach(id: string, place: CommentPlaceInput, principal: Principal | null): Promise<Result<CommentView, AppError>>
  remove(id: string, principal: Principal | null): Promise<Result<RemovedComment, AppError>>
  /** The accounts that wrote in a thread. */
  participants(threadId: string): Promise<string[]>
  /** The comments of all pages by page id. */
  exportAll(): Promise<ReadonlyMap<string, readonly TransferredComment[]>>
  /** Adds the comments that are not there yet. What is not a comment is left out. */
  importInto(page: PageRecord, comments: readonly unknown[], importedBy: string | null): Promise<number>
  /** What every comment of a page says now, to tell whether an imported one is as it came. */
  statesOf(pageId: string): Promise<CommentState[]>
}

export interface CommentState {
  readonly id: string
  /** Null for the first comment of a thread. */
  readonly threadId: string | null
  readonly body: string
  readonly resolvedAt: number | null
  readonly updatedAt: number
}

export interface CommentUpdate {
  readonly comment: CommentView
  readonly previousBody: string
}

export interface CommentServiceOptions {
  readonly comments: CommentRepository
  readonly pages: Pick<PageService, 'findAny'>
  readonly access: Pick<PageAccessService, 'readExact' | 'canReadComments'>
  readonly authz: Pick<AuthzService, 'policy'>
  readonly mentions: Pick<MentionService, 'directory'>
  readonly searchIndexer?: SearchIndexer
}

const MAX_BODY = 5000

const cleanBody = (body: string): Result<string, AppError> => {
  const clean = body.trim()
  if (!clean) return err(validationError('Comment body is required', 'body'))
  if (clean.length > MAX_BODY) return err(validationError('Comment body must be 5000 characters or fewer', 'body'))
  if (mentionedUserIds(clean).length > MAX_MENTIONED_USERS) {
    return err(validationError(`A comment can mention ${MAX_MENTIONED_USERS} people or fewer`, 'body'))
  }
  return ok(clean)
}

const commentGone = (): Result<never, AppError> => err(notFound('Comment not found'))

const mentionsSomebody = ({ body }: CommentRecord): boolean =>
  mentionedUserIds(body).length > 0 || mentionedHandles(body).length > 0

/** People who may not read the page are not among `mentioned`, so they are not named here either. */
const namesIn = (body: string, mentioned: readonly MentionedUserView[]): string[] => {
  const chosen = new Set(mentionedUserIds(body))
  return [...new Set([
    ...mentionedHandles(body),
    ...mentioned.flatMap(({ id, name }) => (chosen.has(id) ? handleOf(name) ?? [] : [])),
  ])]
}

export const createCommentService = ({ comments, pages, access, authz, mentions, searchIndexer }: CommentServiceOptions): CommentService => {
  const activePage = async (path: string): Promise<Result<PageRecord, AppError>> => {
    const page = await pages.findAny(normalizePath(path))
    return page?.lifecycle === 'active' ? ok(page) : err(notFound(`No page at "${path}"`))
  }

  /** In an archived space the comments stay as they are, whoever wrote them. */
  const isArchived = async ({ path }: PageRecord): Promise<boolean> => isReadOnlySpace(path, await authz.policy())

  const policyOf = async (page: PageRecord, principal: Principal | null): Promise<CommentPolicyView> =>
    commentPolicyFor(page, principal, {
      readable: await access.canReadComments(principal, page.path),
      archived: await isArchived(page),
    })

  /** The comment with its page, to change it. A refusal does not name the page. */
  const openComment = async (id: string, principal: Principal | null): Promise<Result<{ comment: CommentRecord; page: PageRecord }, AppError>> => {
    const comment = await comments.findById(id)
    if (!comment) return commentGone()
    const page = await access.readExact(principal, comment.path)
    if (!page.ok) return page.error.kind === 'not_found' ? commentGone() : page
    if (page.value.id !== comment.pageId || page.value.lifecycle !== 'active') return commentGone()
    if (!await access.canReadComments(principal, page.value.path) || await isArchived(page.value)) return err(forbidden())
    return ok({ comment, page: page.value })
  }

  /** The first comment of the thread that `id` is in, for people who may change its state. */
  const openThread = async (id: string, principal: Principal | null): Promise<Result<{ comment: CommentRecord; page: PageRecord }, AppError>> => {
    const opened = await openComment(await comments.findThreadId(id) ?? id, principal)
    if (!opened.ok) return opened
    const { comment, page } = opened.value
    const isAuthor = Boolean(principal) && principal?.id === comment.authorId
    return isAuthor || canManageComments(page.path, principal) ? opened : err(forbidden())
  }

  const canChange = (principal: Principal | null, comment: CommentRecord): boolean =>
    Boolean(principal) && (principal?.id === comment.authorId || can(principal, 'admin:access'))

  const views = async (
    page: PageRecord,
    rows: ReadonlyArray<{ readonly comment: CommentRecord; readonly authorName: string | null }>,
    { anchors, replies, sources }: CommentDetails,
  ): Promise<CommentView[]> => {
    const directory = rows.some(({ comment }) => mentionsSomebody(comment)) ? await mentions.directory() : null
    const blocks = anchors.length ? listBlocks(page.renderedHtml) : []
    const anchorOf = new Map(anchors.map((anchor) => [anchor.commentId, anchor]))
    const threadOf = new Map(replies.map(({ commentId, threadId }) => [commentId, threadId]))
    const sourceOf = new Map(sources.map((source) => [source.commentId, source]))
    return Promise.all(rows.map(async ({ comment, authorName }) => {
      const mentionedUsers = directory && mentionsSomebody(comment) ? (await directory.peopleIn(comment.body, page)).named : []
      const anchor = anchorOf.get(comment.id)
      const source = sourceOf.get(comment.id)
      return {
        id: comment.id,
        path: comment.path,
        body: comment.body,
        authorId: comment.authorId,
        authorName: authorName ?? source?.authorName ?? null,
        mentions: namesIn(comment.body, mentionedUsers),
        resolvedAt: comment.resolvedAt,
        createdAt: comment.createdAt,
        updatedAt: comment.updatedAt,
        threadId: threadOf.get(comment.id) ?? null,
        anchor: anchor ? anchorView(anchor, blocks) : null,
        mentionedUsers,
        deleted: comment.body === '',
        importedAt: source?.importedAt ?? null,
      }
    }))
  }

  const view = async (page: PageRecord, comment: CommentRecord): Promise<CommentView> => {
    const authorName = comment.authorId ? await comments.findAuthorName(comment.authorId) : null
    const [only] = await views(page, [{ comment, authorName }], await comments.listDetails(page.id))
    return only!
  }

  const setResolved = async (id: string, principal: Principal | null, resolved: boolean): Promise<Result<CommentView, AppError>> => {
    const opened = await openThread(id, principal)
    if (!opened.ok) return opened
    const { comment, page } = opened.value
    const now = Date.now()
    const updated = { ...comment, resolvedAt: resolved ? now : null, updatedAt: now }
    if (!await comments.resolve(comment.id, updated.resolvedAt, now)) return commentGone()
    return ok(await view(page, updated))
  }

  return {
    async policy(path, principal) {
      const page = await activePage(path)
      return page.ok ? ok(await policyOf(page.value, principal)) : page
    },

    async list(path) {
      const page = await activePage(path)
      if (!page.ok) return page
      const { id } = page.value
      return ok(await views(page.value, await comments.listByPageId(id), await comments.listDetails(id)))
    },

    async create(path, { body, threadId, anchor }, principal) {
      const found = await activePage(path)
      if (!found.ok) return found
      const page = found.value
      if (!(await policyOf(page, principal)).writable) return err(forbidden('Comments are not open to this account'))
      const clean = cleanBody(body)
      if (!clean.ok) return clean
      const now = Date.now()
      const comment: CommentRecord = {
        id: crypto.randomUUID(),
        pageId: page.id,
        path: page.path,
        body: clean.value,
        authorId: principal?.id ?? null,
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      }
      if (threadId) {
        const thread = await comments.findById(threadId)
        // Answers to a reply belong to its thread. A thread of another page is as good as none.
        const root = await comments.findThreadId(threadId) ?? threadId
        if (thread?.pageId !== page.id || !await comments.insertReply(comment, root)) return commentGone()
      } else {
        const place = anchor ? placeComment(page.renderedHtml, anchor) : null
        if (place && !place.ok) return place
        await comments.insert(comment, place && newAnchorRecord(place.value, comment.id, page.id, now))
      }
      await searchIndexer?.indexPageById(page.id)
      return ok(await view(page, comment))
    },

    async update(id, body, principal) {
      const opened = await openComment(id, principal)
      if (!opened.ok) return opened
      const { comment, page } = opened.value
      if (!canChange(principal, comment) || !comment.body) return err(forbidden())
      const clean = cleanBody(body)
      if (!clean.ok) return clean
      const updated = { ...comment, body: clean.value, updatedAt: Date.now() }
      if (!await comments.updateBody(id, updated.body, updated.updatedAt)) return commentGone()
      await searchIndexer?.indexPageById(comment.pageId)
      return ok({ comment: await view(page, updated), previousBody: comment.body })
    },

    resolve: (id, principal) => setResolved(id, principal, true),

    reopen: (id, principal) => setResolved(id, principal, false),

    async attach(id, input, principal) {
      const opened = await openThread(id, principal)
      if (!opened.ok) return opened
      const { comment, page } = opened.value
      const place = placeComment(page.renderedHtml, input)
      if (!place.ok) return place
      const now = Date.now()
      const current = await comments.findAnchor(comment.id)
      await comments.saveAnchor(current
        ? attachedAgain(current, place.value, now)
        : newAnchorRecord(place.value, comment.id, page.id, now))
      return ok(await view(page, comment))
    },

    async remove(id, principal) {
      const opened = await openComment(id, principal)
      if (!opened.ok) return opened
      const { comment } = opened.value
      if (!canChange(principal, comment)) return err(forbidden())
      if (!await comments.delete(id)) return commentGone()
      await searchIndexer?.indexPageById(comment.pageId)
      return ok({ id, path: comment.path })
    },

    async participants(threadId) {
      const root = await comments.findById(threadId)
      if (!root) return []
      const { replies } = await comments.listDetails(root.pageId)
      const inThread = new Set([threadId, ...replies.filter((reply) => reply.threadId === threadId).map(({ commentId }) => commentId)])
      const rows = await comments.listByPageId(root.pageId)
      return [...new Set(rows.flatMap(({ comment }) => (inThread.has(comment.id) && comment.authorId ? [comment.authorId] : [])))]
    },

    exportAll: () => exportComments(comments),

    async statesOf(pageId) {
      const [rows, { replies }] = await Promise.all([comments.listByPageId(pageId), comments.listDetails(pageId)])
      const threads = new Map(replies.map(({ commentId, threadId }) => [commentId, threadId]))
      return rows.map(({ comment: { id, body, resolvedAt, updatedAt } }) =>
        ({ id, threadId: threads.get(id) ?? null, body, resolvedAt, updatedAt }))
    },

    async importInto(page, transferred, importedBy) {
      const imported = readTransferredComments(page, transferred, importedBy, Date.now())
      // A thread that the wiki has on another page stays there, and gets no replies from here.
      const elsewhere = new Set<string>()
      for (const { comment, threadId } of imported) {
        if (!threadId && ((await comments.findById(comment.id))?.pageId ?? page.id) !== page.id) elsewhere.add(comment.id)
      }
      const added = await comments.importMissing(imported.filter(({ threadId }) => !threadId || !elsewhere.has(threadId)))
      if (added) await searchIndexer?.indexPageById(page.id)
      return added
    },
  }
}
