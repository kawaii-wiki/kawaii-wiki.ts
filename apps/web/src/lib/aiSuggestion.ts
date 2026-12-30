/** Puts a suggestion into the page where the text that was sent still is. */

export interface AiTarget {
  /** The whole page was sent, not a part that was selected. */
  readonly whole: boolean
  /** Where the sent text began. */
  readonly from: number
  readonly text: string
}

export type AiSuggestionMode = 'replace' | 'insert'

/** Where the sent text is now. Null when it changed, so that nothing else is overwritten. */
const placeOfSent = (content: string, { whole, from, text }: AiTarget): number | null => {
  if (whole) return content === text ? 0 : null
  if (content.slice(from, from + text.length) === text) return from
  const first = content.indexOf(text)
  return first >= 0 && content.indexOf(text, first + 1) < 0 ? first : null
}

/** The new content of the page, or null when the text that was sent cannot be found again. */
export const applySuggestion = (content: string, target: AiTarget, suggestion: string, mode: AiSuggestionMode): string | null => {
  const at = placeOfSent(content, target)
  if (at === null) return null
  const end = at + target.text.length
  if (mode === 'replace') return content.slice(0, at) + suggestion + content.slice(end)
  return [content.slice(0, end).replace(/\n+$/, ''), suggestion.trim(), content.slice(end).replace(/^\n+/, '')]
    .filter(Boolean).join('\n\n')
}
