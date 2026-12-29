/** What administrators see and do about the text that is read from attachments. */
import { type AppError, type Principal, type Result, ok, requirePermission } from '@kawaii-wiki/core'
import type { AssetTextRepository, AssetTextSelection, AssetTextState, AssetTextStatus } from '../repositories/asset-texts.ts'

export type AttachmentTextState = AssetTextState
export type AttachmentTextView = AssetTextStatus

export interface AttachmentTextListInput {
  readonly state?: AssetTextState
  readonly limit?: number
  readonly offset?: number
}

export interface AttachmentTextList {
  /** Whether this server reads new attachments and searches their text. */
  readonly enabled: boolean
  readonly counts: Partial<Record<AssetTextState, number>>
  readonly attachments: AttachmentTextView[]
  readonly total: number
  readonly limit: number
  readonly offset: number
}

export interface AttachmentTextService {
  list(principal: Principal | null, input?: AttachmentTextListInput): Promise<Result<AttachmentTextList, AppError>>
  /** Read attachments again. Returns how many are waiting now. */
  retry(principal: Principal | null, selection: AssetTextSelection): Promise<Result<number, AppError>>
}

const MAX_LIMIT = 100

export const createAttachmentTextService = (
  repository: Pick<AssetTextRepository, 'list' | 'countByState' | 'requeue'>,
  enabled: boolean,
): AttachmentTextService => ({
  async list(principal, { state, limit = 50, offset = 0 } = {}) {
    const allowed = requirePermission(principal, 'admin:access')
    if (!allowed.ok) return allowed
    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT)
    const safeOffset = Math.max(Math.trunc(offset), 0)
    const counts = await repository.countByState()
    return ok({
      enabled,
      counts,
      attachments: await repository.list(state, safeLimit, safeOffset),
      total: state ? counts[state] ?? 0 : Object.values(counts).reduce((sum, count) => sum + count, 0),
      limit: safeLimit,
      offset: safeOffset,
    })
  },
  async retry(principal, selection) {
    const allowed = requirePermission(principal, 'admin:access')
    if (!allowed.ok) return allowed
    return ok(await repository.requeue(selection, Date.now()))
  },
})
