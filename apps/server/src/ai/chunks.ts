/**
 * Pages are embedded in parts. Only a hash and a vector of each part are stored;
 * the part itself is cut again from the page whenever it is wanted, after it was
 * checked who wants it.
 */
import { extractSyncedContent } from '@kawaii-wiki/core'
import { createHash } from 'node:crypto'

/** A part ends at the first paragraph or heading past this length. */
const PART_CHARS = 1_200
const MAX_PART_CHARS = 1_600
/** What lies further down a page is found by its words only. */
export const MAX_PARTS = 100

const sliced = (block: string): string[] => {
  const parts: string[] = []
  for (let start = 0; start < block.length; start += MAX_PART_CHARS) parts.push(block.slice(start, start + MAX_PART_CHARS))
  return parts
}

/**
 * The words a page has of its own. Where it shows a block of another page it holds only the
 * ids of that page and block, and a block that it offers stands between two comments; neither
 * are words. What a shown block says is never written in here: it belongs to its source, which
 * has its own readers and its own say about providers.
 */
const ownText = (content: string): string => {
  const { blocks, uses } = extractSyncedContent(content)
  if (!blocks.length && !uses.length) return content
  const lines = content.split('\n')
  // Of the lines around a block only the comments go; quote marks before them stay.
  for (const { lines: [start, end] } of blocks) {
    for (const at of [start, end - 1]) lines[at] = lines[at]!.replace(/<!--.*/, '')
  }
  for (const { lines: [start, end] } of uses) lines.fill('', start, end)
  return lines.join('\n')
}

export const partsOf = (content: string): string[] => {
  const parts: string[] = []
  let current = ''
  for (const block of ownText(content).split(/\n[ \t]*\n|\n(?=#{1,6} )/).map((text) => text.trim()).filter(Boolean)) {
    for (const piece of sliced(block)) {
      if (current && current.length + piece.length > (piece.startsWith('#') ? PART_CHARS / 2 : PART_CHARS)) {
        parts.push(current)
        current = ''
      }
      current = current ? `${current}\n\n${piece}` : piece
    }
    if (parts.length >= MAX_PARTS) break
  }
  if (current) parts.push(current)
  return parts.slice(0, MAX_PARTS)
}

/** What is sent to be embedded: the part under the title of its page. */
export const embeddingText = (title: string, part: string): string => `${title}\n\n${part}`

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('base64url')

export interface StoredPart {
  /** Hash of the embedded text. */
  readonly h: string
  /** The vector, normalised and in one byte per number. */
  readonly v: string
}

export const packVector = (vector: readonly number[]): string => {
  const length = Math.hypot(...vector) || 1
  return Buffer.from(Int8Array.from(vector, (value) => Math.round((value / length) * 127)).buffer).toString('base64')
}

export const unpackVector = (packed: string): Int8Array => {
  const bytes = Buffer.from(packed, 'base64')
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Cosine similarity; 0 when the vectors are not of one model. */
export const similarity = (a: Int8Array, b: Int8Array): number => {
  if (a.length !== b.length) return 0
  let product = 0
  let left = 0
  let right = 0
  for (let index = 0; index < a.length; index += 1) {
    product += a[index]! * b[index]!
    left += a[index]! * a[index]!
    right += b[index]! * b[index]!
  }
  return left && right ? product / Math.sqrt(left * right) : 0
}

export const storedParts = (chunks: string): StoredPart[] => {
  try {
    const parsed = JSON.parse(chunks) as unknown
    return Array.isArray(parsed) ? parsed as StoredPart[] : []
  } catch {
    return []
  }
}
