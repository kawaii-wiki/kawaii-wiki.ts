/** Puts a suggestion into the page where the text that was sent still is. */

export interface AiTarget {
  /** The whole page was sent, not a part that was selected. */
  readonly whole: boolean
  /** Where the sent text began. */
  readonly from: number
  readonly text: string
}

export type AiSuggestionMode = 'replace' | 'insert'

/**
 * What would be sent for a selection. An editor that shows the page as it reads
 * says which words are selected but not where they are written (`from` is -1);
 * when they cannot be told apart in the Markdown, the whole page is the target
 * and the selection counts as unused.
 */
export const targetOf = (
  content: string, selected: { readonly from: number; readonly text: string } | null,
): { readonly target: AiTarget; readonly selectionUnused: boolean } => {
  const whole = { whole: true, from: 0, text: content }
  if (!selected?.text.trim()) return { target: whole, selectionUnused: false }
  const { text } = selected
  let { from } = selected
  if (from < 0) {
    from = content.indexOf(text)
    if (from < 0 || content.indexOf(text, from + 1) >= 0) return { target: whole, selectionUnused: true }
  }
  return { target: { whole: false, from, text }, selectionUnused: false }
}

/** Where the sent text is now. Null when it changed, so that nothing else is overwritten. */
const placeOfSent = (content: string, { whole, from, text }: AiTarget): number | null => {
  if (whole) return content === text ? 0 : null
  if (content.slice(from, from + text.length) === text) return from
  const first = content.indexOf(text)
  return first >= 0 && content.indexOf(text, first + 1) < 0 ? first : null
}

/** Where the paragraph, list or code block that holds `end` stops, so that what is inserted does not split it. */
const blockEnd = (content: string, end: number): number => {
  const lines = content.split('\n')
  let offset = 0
  let fenced = false
  for (const [index, line] of lines.entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced
    const lineEnd = offset + line.length
    if (lineEnd >= end && !fenced && !lines[index + 1]?.trim()) return lineEnd
    offset = lineEnd + 1
  }
  return content.length
}

/** The new content of the page, or null when the text that was sent cannot be found again. */
export const applySuggestion = (content: string, target: AiTarget, suggestion: string, mode: AiSuggestionMode): string | null => {
  const at = placeOfSent(content, target)
  if (at === null) return null
  const end = at + target.text.length
  if (mode === 'replace') return content.slice(0, at) + suggestion + content.slice(end)
  const after = blockEnd(content, end)
  return [content.slice(0, after).replace(/\n+$/, ''), suggestion.trim(), content.slice(after).replace(/^\n+/, '')]
    .filter(Boolean).join('\n\n')
}
