import { type AppError, type Principal, type RestrictionMap, type Result, isPersonalPath } from '@kawaii-wiki/core'
import type { Page } from '../db/schema.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import { pageSnapshot } from './representations.ts'

export type PageChangedAction = 'created' | 'updated' | 'deleted' | 'moved'

export interface PageWriteEffectsInput {
  readonly action: PageChangedAction
  readonly page?: Page
  readonly path?: string
  readonly from?: string
  readonly principal: Principal | null
  /** Null when the change is part of a larger one that has an entry of its own. */
  readonly auditAction: string | null
  readonly auditData?: Record<string, unknown>
  readonly automation?: AutomationEvent
  readonly mirror?: 'save' | 'delete' | 'move' | 'none'
  /** Nobody could see the page any more, so open pages are not told. */
  readonly unseen?: boolean
  /**
   * The restrictions as they were before a move or a purge, which take them along or drop them.
   * Whoever they left out is not told more about the old path afterwards than before.
   */
  readonly held?: RestrictionMap
  /**
   * The effects may have happened already, before the server stopped. People are
   * not notified again. The git mirror and an automation event with an id do
   * nothing the second time.
   */
  readonly repeated?: boolean
  /** The page before, so that the people hear of it whom the text mentions now and did not before. Left out: nobody does. */
  readonly mentionsSince?: Page | null
}

export type PageWriteEffects = (input: PageWriteEffectsInput) => Promise<void>

/** A change as everyone but the owner of a personal space is told about it. */
export interface SharedPageWrite extends Omit<PageWriteEffectsInput, 'path'> {
  readonly path: string
}

/**
 * What a change means outside personal spaces: nothing when it happened inside
 * one. A page that moves into one is gone for the others, and a page that comes
 * out of one is new to them. The audit log says about the first where the page
 * went, because administrators would otherwise look for it.
 */
export const sharedPageWrite = (input: PageWriteEffectsInput): SharedPageWrite | null => {
  const path = input.path ?? input.page?.path
  if (!path) return null
  const { from, automation, principal } = input
  const comesFromPersonal = from !== undefined && isPersonalPath(from)
  if (isPersonalPath(path)) {
    if (from === undefined || comesFromPersonal) return null
    const previous = automation?.data.previous
    return {
      action: 'deleted',
      path: from,
      principal,
      auditAction: input.auditAction,
      auditData: { ...input.auditData, to: 'a personal space' },
      automation: { type: 'page.deleted', actorId: principal?.id ?? null, data: { path: from, ...(previous ? { page: previous } : {}) } },
    }
  }
  if (!comesFromPersonal) return { ...input, path }
  const { page } = input
  return {
    action: 'created',
    path,
    page,
    principal,
    auditAction: 'page.create',
    ...(page ? { automation: pageAutomation('page.created', principal, page) } : {}),
  }
}

export const valueIfOk = <T>(result: Result<T, AppError>): T | null =>
  result.ok ? result.value : null

const previousPayload = (previous?: Page | null): Record<string, unknown> =>
  previous ? { previous: pageSnapshot(previous) } : {}

export const removedPagePayload = (previous?: Page | null): Record<string, unknown> =>
  previous ? { page: pageSnapshot(previous) } : {}

export const pageAutomation = (
  type: string,
  principal: Principal | null,
  page: Page,
  data: Record<string, unknown> = {},
  previous?: Page | null,
): AutomationEvent => ({
  type,
  actorId: principal?.id ?? null,
  data: {
    page: pageSnapshot(page),
    ...data,
    ...previousPayload(previous),
  },
})

export const runPageWrite = async (
  pageWriteEffects: PageWriteEffects,
  input: Omit<PageWriteEffectsInput, 'automation'> & {
    readonly page: Page
    readonly automationType: string
    readonly automationData?: Record<string, unknown>
    readonly previous?: Page | null
    /** Text that nobody wrote just now, such as a backup or a page from the trash, mentions nobody anew. */
    readonly imported?: boolean
  },
): Promise<{ page: Page }> => {
  const { automationType, automationData = {}, previous, imported = false, ...effect } = input
  await pageWriteEffects({
    ...effect,
    ...(imported ? {} : { mentionsSince: previous ?? null }),
    automation: pageAutomation(automationType, effect.principal, effect.page, automationData, previous),
  })
  return { page: effect.page }
}
