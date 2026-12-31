/** Puts a suggestion into the page where the text that was sent still is. */
import { addedByChange } from '@kawaii-wiki/core'
import { cachedMarkdownFeatureSettings, defaultMarkdownFeatureSettings } from './markdownEnhance'
import { escapeAttr, markdownToEditableHtml } from './visualMarkdown'

export interface AiTarget {
  /** The whole page was sent, not a part that was selected. */
  readonly whole: boolean
  /** Where the sent text began. */
  readonly from: number
  readonly text: string
}

export type AiSuggestionMode = 'replace' | 'insert'

/** What stands before the words of a line and is not shown as words: list, heading and quote marks. */
const LINE_MARK = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|#{1,6}[ \t]+|>[ \t]?)*/
/** Marks inside a line, including the address part of a link. */
const INLINE_MARK = /^(?:\*\*|__|~~|`|\*|\[|\]\([^)\n]*\))/

/** The words of the Markdown without their marks and spaces, and where each of them is written. */
const wordsOf = (markdown: string): { readonly text: string; readonly at: readonly number[] } => {
  let text = ''
  const at: number[] = []
  let offset = 0
  for (const line of markdown.split('\n')) {
    for (let index = LINE_MARK.exec(line)![0].length; index < line.length;) {
      const mark = INLINE_MARK.exec(line.slice(index))
      if (mark) {
        index += mark[0].length
        continue
      }
      if (!/\s/.test(line[index]!)) {
        text += line[index]
        at.push(offset + index)
      }
      index += 1
    }
    offset += line.length + 1
  }
  return { text, at }
}

/**
 * The part of the Markdown that reads as the selected words. Whole marks are taken
 * in: a selection over list items comes with their bullets. Null unless exactly
 * one place reads so.
 */
const writtenAt = (content: string, selected: string): { from: number; text: string } | null => {
  const wanted = wordsOf(selected).text
  const words = wordsOf(content)
  const first = wanted ? words.text.indexOf(wanted) : -1
  if (first < 0 || words.text.indexOf(wanted, first + 1) >= 0) return null
  let from = words.at[first]!
  let to = words.at[first + wanted.length - 1]! + 1
  const lineStart = content.lastIndexOf('\n', from - 1) + 1
  const before = content.slice(lineStart, from)
  // From the start of the line when only marks stand before the first word.
  if (!wordsOf(before).text) from = lineStart
  const lineEnd = content.indexOf('\n', to)
  const after = content.slice(to, lineEnd < 0 ? content.length : lineEnd)
  if (!wordsOf(`x${after}`).text.slice(1)) to += after.trimEnd().length
  return { from, text: content.slice(from, to) }
}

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
  const found = selected.from < 0 ? writtenAt(content, selected.text) : selected
  if (!found) return { target: whole, selectionUnused: true }
  return { target: { whole: false, from: found.from, text: found.text }, selectionUnused: false }
}

/**
 * What to send when the writing help is opened, or when the page changes while it is
 * open: the text as it is now. With nothing newly selected, a part that a suggestion
 * is held for stays the target while it is still there; null says to keep it.
 */
export const aimAt = (
  content: string,
  selected: { readonly from: number; readonly text: string } | null,
  held: AiTarget | null,
): ReturnType<typeof targetOf> | null =>
  !selected && held && !held.whole && content.includes(held.text) ? null : targetOf(content, selected)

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
  // Adding to the end overwrites nothing, so it needs nothing to be where it was.
  if (target.whole && mode === 'insert') return [content.replace(/\n+$/, ''), suggestion.trim()].filter(Boolean).join('\n\n')
  const at = placeOfSent(content, target)
  if (at === null) return null
  const end = at + target.text.length
  if (mode === 'replace') return content.slice(0, at) + suggestion + content.slice(end)
  const after = blockEnd(content, end)
  return [content.slice(0, after).replace(/\n+$/, ''), suggestion.trim(), content.slice(after).replace(/^\n+/, '')]
    .filter(Boolean).join('\n\n')
}

/**
 * What the visual editor would load for this page. It draws some text as a picture that the
 * page shows as text, such as an image whose address holds a space.
 */
const loadedWhileEdited = (markdown: string): string => {
  // In a template nothing loads.
  const template = document.createElement('template')
  template.innerHTML = markdownToEditableHtml(markdown, cachedMarkdownFeatureSettings() ?? defaultMarkdownFeatureSettings)
  return Array.from(template.content.querySelectorAll('[src]'), (element) => `<img src="${escapeAttr(element.getAttribute('src')!)}">`).join('')
}

/**
 * The links, images and diagrams that putting a suggestion there would add to the page. The
 * server sees only the text that was sent, and what an answer to it does can depend on what
 * stands around it. What the person wrote into the suggestion is theirs, so only what the
 * model's own text would add there too is counted.
 */
export const addedWhereApplied = (
  content: string, target: AiTarget, mode: AiSuggestionMode,
  suggestion: { readonly edited: string; readonly written: string; readonly asked: string },
): string[] => {
  const after = applySuggestion(content, target, suggestion.edited, mode)
  const asWritten = applySuggestion(content, target, suggestion.written, mode)
  // Where nothing can be put, nothing is added.
  if (after === null || asWritten === null) return []
  const asked = `${target.text}\n\n${suggestion.asked}`
  const added = addedByChange(content, after, asked, loadedWhileEdited)
  if (!added.length) return []
  const byModel = new Set(addedByChange(content, asWritten, asked, loadedWhileEdited))
  return added.filter((one) => byModel.has(one))
}
