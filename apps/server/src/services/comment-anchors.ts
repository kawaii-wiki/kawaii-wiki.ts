/** Places comments on a page, and moves them along when the page is edited. */
import {
  anchorAt,
  anchorStateAt,
  type AnchorState,
  type AppError,
  type CommentAnchor,
  conflict,
  type ContentBlock,
  err,
  findAnchor,
  findWords,
  findWordsIn,
  followAnchors,
  listBlocks,
  MAX_ANCHOR_TEXT,
  moveAnchorTo,
  ok,
  plainTextOf,
  type Result,
  sameAnchor,
} from '@kawaii-wiki/core'
import type { CommentAnchorRecord, CommentRepository } from '../repositories/comments.ts'

/** What a client says about the place. The words are then taken from the page, not from the client. */
export interface CommentPlaceInput {
  readonly blockId: string
  /** The selected words, or nothing for the whole block. */
  readonly exact?: string
  readonly prefix?: string
  readonly suffix?: string
}

/** Where the comment is on the page as it is now. */
export interface CommentAnchorView extends CommentAnchor {
  readonly state: AnchorState
}

const toAnchor = ({ commentId: _comment, pageId: _page, version: _version, createdAt: _created, updatedAt: _updated, ...anchor }: CommentAnchorRecord): CommentAnchor =>
  anchor

export const anchorView = (record: CommentAnchorRecord, blocks: readonly ContentBlock[]): CommentAnchorView => {
  const anchor = toAnchor(record)
  const place = findAnchor(anchor, blocks)
  return { ...(place ? moveAnchorTo(anchor, place) : anchor), state: anchorStateAt(anchor, place) }
}

export const placeComment = (renderedHtml: string, input: CommentPlaceInput): Result<CommentAnchor, AppError> => {
  const blocks = listBlocks(renderedHtml)
  const block = blocks.find(({ id }) => id === input.blockId)
  const words = {
    exact: plainTextOf(input.exact ?? '').text.slice(0, MAX_ANCHOR_TEXT),
    prefix: input.prefix ?? '',
    suffix: input.suffix ?? '',
  }
  if (!words.exact) return block ? ok(anchorAt({ block, range: null })) : err(placeGone())
  const range = block && findWords(block.text, words)?.range
  // Somebody may have edited the block since the page was read, and with it the id. Then what
  // stands around the words has to agree, if the client says what that was.
  const needed = words.prefix || words.suffix ? undefined : 0
  const place = range ? { block, range } : findWordsIn(blocks, { ...words, position: block?.position ?? 0 }, needed)
  return place ? ok(anchorAt(place)) : err(placeGone())
}

const placeGone = (): AppError =>
  conflict('The saved page does not contain this text. Save or reload the page, then comment again.')

export const newAnchorRecord = (anchor: CommentAnchor, commentId: string, pageId: string, now: number): CommentAnchorRecord =>
  ({ ...anchor, commentId, pageId, version: 1, createdAt: now, updatedAt: now })

/** Somebody showed where the comment belongs. What it was about at first stays its quote. */
export const attachedAgain = (record: CommentAnchorRecord, anchor: CommentAnchor, now: number): CommentAnchorRecord =>
  ({ ...record, ...anchor, quote: record.quote, version: record.version + 1, updatedAt: now })

export interface RenderedEdit {
  readonly pageId: string
  readonly before: string
  readonly after: string
}

export const followEdit = async (
  comments: Pick<CommentRepository, 'listDetails' | 'moveAnchors'>,
  { pageId, before, after }: RenderedEdit,
): Promise<void> => {
  if (before === after) return
  const { anchors: records } = await comments.listDetails(pageId)
  if (!records.length) return
  const anchors = records.map(toAnchor)
  const followed = followAnchors(anchors, listBlocks(before), listBlocks(after))
  const now = Date.now()
  await comments.moveAnchors(records.flatMap((record, index) => sameAnchor(anchors[index]!, followed[index]!)
    ? []
    : [{ ...record, ...followed[index]!, version: record.version + 1, updatedAt: now }]))
}
