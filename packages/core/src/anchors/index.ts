export {
  annotateBlocks,
  BLOCK_ID_ATTRIBUTE,
  BLOCK_KINDS,
  listBlocks,
  type AnnotatedHtml,
  type BlockKind,
  type ContentBlock,
} from './blocks.ts'
export { confluenceCommentAnchors, readInlineCommentMarkers, type InlineCommentMarker } from './confluence.ts'
export { followAnchors, sameAnchor } from './follow.ts'
export { decodeEntities, isInterfaceText, plainTextOf, separatesWords, type PlainText } from './markup.ts'
export {
  ANCHOR_STATES,
  anchorAt,
  findAnchor,
  findPlace,
  findWords,
  findWordsIn,
  locateAnchor,
  MAX_ANCHOR_TEXT,
  moveAnchorTo,
  type AnchorPlace,
  type AnchorState,
  type CommentAnchor,
  type LocatedAnchor,
  type NamedPlace,
  type TextRange,
} from './resolve.ts'
