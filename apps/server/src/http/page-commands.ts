/**
 * Changes to pages with everything that follows from them: the audit entry,
 * notifications, webhooks, the git mirror and open editing sessions. The REST
 * routes and the MCP tools both change pages through here.
 */
import type { AppError, PageInput, Principal, RestrictionMap, Result } from '@kawaii-wiki/core'
import { can, err, isPersonalPath, normalizePath, ok, spaceKeyOf } from '@kawaii-wiki/core'
import type { Page } from '../db/schema.ts'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import type { createCollabRuntime } from '../realtime/runtime.ts'
import type { CommentView, NewCommentInput } from '../services/comments.ts'
import type { Services } from '../services/index.ts'
import type { UpdatePagePatch } from '../services/pages.ts'
import type { SyncedRefusal } from '../services/synced-blocks.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import {
  removedPagePayload,
  runPageWrite,
  valueIfOk,
  type PageChangedAction,
  type PageWriteEffects,
} from './page-write.ts'
import { commentSnapshot } from './representations.ts'

export interface PageCommandsContext {
  readonly services: Services
  readonly logger: StructuredLogger
  readonly collab: Pick<ReturnType<typeof createCollabRuntime>, 'baseVersion' | 'saved'>
  readonly emitPageChanged: (action: PageChangedAction, path: string, from?: string) => void
  readonly pageWriteEffects: PageWriteEffects
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
}

export interface PageCommands {
  create(input: PageInput, principal: Principal | null): Promise<Result<{ page: Page }, AppError>>
  /** `collabSession` is the shared editing session whose current text the patch contains. */
  update(path: string, patch: UpdatePagePatch, principal: Principal | null, collabSession?: string): Promise<Result<SavedPage, AppError>>
  move(oldPath: string, newPath: string, principal: Principal | null): Promise<Result<{ page: Page }, AppError>>
  /** Move a page and the pages below it. Without a page at `oldPath` itself there is no `page` in the answer. */
  moveTree(oldPath: string, newPath: string, principal: Principal | null): Promise<Result<MovedPages, AppError>>
  copy(fromPath: string, newPath: string, principal: Principal | null, keepStatus?: boolean): Promise<Result<{ page: Page }, AppError>>
  copyTree(fromPath: string, newPath: string, principal: Principal | null, keepStatus?: boolean): Promise<Result<MovedPages, AppError>>
  remove(path: string, principal: Principal | null): Promise<Result<{ path: string }, AppError>>
  addComment(path: string, input: NewCommentInput, principal: Principal | null): Promise<Result<{ comment: CommentView }, AppError>>
}

export interface SavedPage {
  readonly page: Page
  /** A reference that was saved as it was typed, although the block that it names will not be shown there. */
  readonly syncedProblem?: Pick<SyncedRefusal, 'reason' | 'line'>
}

export interface MovedPages {
  readonly page?: Page
  readonly pages: Page[]
}

/** `auditData` is added to every audit entry, for example to name the API key behind a change. */
export const createPageCommands = (
  { services, logger, collab, emitPageChanged, pageWriteEffects, publishAutomation }: PageCommandsContext,
  auditData: Record<string, unknown> = {},
): PageCommands => {
  const restrictionsNow = async (): Promise<RestrictionMap | undefined> => (await services.authz.policy()).restrictions

  /** A restriction that came to a new path holds for what is open there, too: live updates and editing sessions. */
  const reachOpenSessions = async (root: string): Promise<void> => {
    const restricted = [...(await restrictionsNow())?.keys() ?? []]
    if (restricted.some((path) => path === root || path.startsWith(`${root}/`))) await services.authz.accessChanged()
  }

  const announceMove = (
    page: Page,
    from: string,
    principal: Principal | null,
    previous: Page | null,
    held: RestrictionMap | undefined,
  ): Promise<{ page: Page }> =>
    runPageWrite(pageWriteEffects, {
      action: 'moved',
      page,
      from,
      held,
      principal,
      auditAction: 'page.move',
      auditData: { ...auditData, from },
      automationType: 'page.moved',
      automationData: { previousPath: from },
      previous,
    })

  const announceCopy = (page: Page, fromPath: string, principal: Principal | null): Promise<{ page: Page }> =>
    runPageWrite(pageWriteEffects, {
      action: 'created',
      page,
      principal,
      auditAction: 'page.copy',
      // Whoever reads the log does not learn that a personal space was the source.
      auditData: { ...auditData, ...(isPersonalPath(normalizePath(fromPath)) ? {} : { fromPath }) },
      automationType: 'page.created',
    })

  return {
    async create(input, principal) {
      // Someone who may not write here gets the answer for that, whatever the text would do.
      if (can(principal, 'page:create', { path: normalizePath(input.path) })) {
        const problem = await services.syncedBlocks.refusal(principal, { pageId: '', content: input.content ?? '', previous: '' })
        if (problem) return err(problem.error)
      }
      const page = await services.pages.create(input, principal)
      if (!page.ok) return page
      return ok(await runPageWrite(pageWriteEffects, {
        action: 'created',
        page: page.value,
        principal,
        auditAction: 'page.create',
        auditData,
        automationType: 'page.created',
      }))
    },

    async update(path, { expectedUpdatedAt = null, ...patch }, principal, collabSession) {
      const current = patch.content === undefined ? undefined : valueIfOk(await services.pages.getByPath(path))
      let syncedProblem: SavedPage['syncedProblem']
      if (current && can(principal, 'page:update', { path: current.path }) && await services.pageAccess.canSee(principal, current)) {
        const problem = await services.syncedBlocks.refusal(principal, {
          pageId: current.id, content: patch.content!, previous: current.content, shared: collabSession !== undefined,
        })
        // A shared session has saved the text already, so to refuse it now would say something untrue.
        if (problem && collabSession === undefined) return err(problem.error)
        if (problem) syncedProblem = { reason: problem.reason, line: problem.line }
      }
      const attempt = async () => {
        const previous = valueIfOk(await services.pages.getByPath(path))
        const base = previous
          ? await collab.baseVersion(previous, expectedUpdatedAt, collabSession, patch.content)
          : expectedUpdatedAt
        return { previous, base, result: await services.pages.update(path, { ...patch, expectedUpdatedAt: base }, principal) }
      }
      let outcome = await attempt()
      // An autosave of the room this person edits in can land between the read and the write.
      if (!outcome.result.ok && outcome.result.error.kind === 'conflict' && outcome.base !== expectedUpdatedAt) {
        outcome = await attempt()
      }
      const { previous, result } = outcome
      if (!result.ok) return result
      if (previous) collab.saved(result.value, previous, collabSession, principal)
      const announced = await runPageWrite(pageWriteEffects, {
        action: 'updated',
        page: result.value,
        principal,
        auditAction: 'page.update',
        auditData,
        automationType: 'page.updated',
        previous,
      })
      return ok(syncedProblem ? { ...announced, syncedProblem } : announced)
    },

    async move(oldPath, newPath, principal) {
      const from = normalizePath(oldPath)
      const previous = valueIfOk(await services.pages.getByPath(from))
      const held = await restrictionsNow()
      const page = await services.pages.move(oldPath, newPath, principal)
      if (!page.ok) return page
      const announced = await announceMove(page.value, from, principal, previous, held)
      await reachOpenSessions(page.value.path)
      return ok(announced)
    },

    async moveTree(oldPath, newPath, principal) {
      const held = await restrictionsNow()
      const moved = await services.pages.moveTree(oldPath, newPath, principal)
      if (!moved.ok) return moved
      for (const { page, from } of moved.value) {
        await announceMove(page, from, principal, { ...page, path: from, spaceKey: spaceKeyOf(from) }, held)
      }
      await reachOpenSessions(normalizePath(newPath))
      const root = moved.value.find(({ from }) => from === normalizePath(oldPath))
      return ok({ ...(root ? { page: root.page } : {}), pages: moved.value.map(({ page }) => page) })
    },

    async copy(fromPath, newPath, principal, keepStatus) {
      const page = await services.pages.copy(fromPath, newPath, principal, keepStatus)
      if (!page.ok) return page
      const announced = await announceCopy(page.value, fromPath, principal)
      await reachOpenSessions(page.value.path)
      return ok(announced)
    },

    async copyTree(fromPath, newPath, principal, keepStatus) {
      const copies = await services.pages.copyTree(fromPath, newPath, principal, keepStatus)
      if (!copies.ok) return copies
      for (const page of copies.value) await announceCopy(page, fromPath, principal)
      await reachOpenSessions(normalizePath(newPath))
      const root = copies.value.find(({ path }) => path === normalizePath(newPath))
      return ok({ ...(root ? { page: root } : {}), pages: copies.value })
    },

    async remove(path, principal) {
      const previous = valueIfOk(await services.pages.getByPath(path))
      const removed = await services.pages.remove(path, principal)
      if (!removed.ok) return removed
      await pageWriteEffects({
        action: 'deleted',
        path: removed.value.path,
        principal,
        auditAction: 'page.delete',
        auditData,
        automation: {
          type: 'page.deleted',
          actorId: principal?.id ?? null,
          data: { path: removed.value.path, ...removedPagePayload(previous) },
        },
      })
      return removed
    },

    async addComment(path, input, principal) {
      const page = await services.pageAccess.readExact(principal, path)
      if (!page.ok) return page
      const created = await services.comments.create(page.value.path, input, principal)
      if (!created.ok) return created
      const comment = created.value
      const participants = comment.threadId ? await services.comments.participants(comment.threadId) : []
      await services.notifications.notifyComment({ comment, actorId: principal?.id ?? null, participants })
      emitPageChanged('updated', comment.path)
      audit(logger, 'comment.create', {
        userId: principal?.id ?? null,
        path: comment.path,
        commentId: comment.id,
        ...(comment.threadId ? { threadId: comment.threadId } : {}),
        mentions: comment.mentions,
        ...auditData,
      })
      await publishAutomation({
        type: 'comment.created',
        actorId: principal?.id ?? null,
        data: { comment: commentSnapshot(comment) },
      })
      return ok({ comment })
    },
  }
}
