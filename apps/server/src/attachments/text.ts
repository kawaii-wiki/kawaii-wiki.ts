import { EXTRACTION_LIMITS } from './limits.ts'
import type { ExtractedText } from './result.ts'

const CJK_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。]$/u
const CJK_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。]/u

/** Collects text up to the limit, so that a parser can stop as soon as nothing more is used. */
export interface TextCollector {
  add(value: string): void
  /** A line that ends only because the paper does. Japanese and Chinese words continue without a space. */
  endLine(): void
  /** The end of a paragraph, a cell or a page. */
  separate(): void
  /** What follows is the document itself. A title alone does not make a scan searchable. */
  startBody(): void
  full(): boolean
  result(): ExtractedText
}

const normalize = (value: string): string =>
  value
    .toWellFormed()
    .normalize('NFKC')
    .replace(/[\u00ad\u200b\u2060\ufeff]/g, '')
    .replace(/[\s\p{Cc}\p{Co}]+/gu, ' ')

export const createTextCollector = (limit: number = EXTRACTION_LIMITS.characters): TextCollector => {
  const parts: string[] = []
  let length = 0
  let last = ''
  let lineEnded = false
  let bodyStart = 0

  const push = (value: string): void => {
    parts.push(value)
    length += value.length
    last = value
  }

  return {
    add(value) {
      if (!value || length > limit) return
      if (lineEnded && !(CJK_END.test(last) && CJK_START.test(value))) push(' ')
      lineEnded = false
      push(value)
    },
    endLine() {
      lineEnded = true
    },
    separate() {
      if (length > 0 && last !== ' ') push(' ')
      lineEnded = false
    },
    startBody() {
      this.separate()
      bodyStart = parts.length
    },
    full: () => length > limit,
    result() {
      if (!parts.slice(bodyStart).some((part) => normalize(part).trim())) return { state: 'no-text', reason: null }
      const text = normalize(parts.join('')).trim()
      const truncated = length > limit || text.length > limit
      return { state: 'done', reason: null, text: text.slice(0, limit).toWellFormed().trimEnd(), truncated }
    },
  }
}
