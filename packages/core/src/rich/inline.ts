/**
 * Status labels and dates in a line of text:
 *
 *     :status[In progress]{color=yellow}
 *     :date[2026-12-30]
 *
 * Other readers of Markdown show them as written, which still says what they mean.
 */
import type { MarkdownIt } from 'markdown-it'
import { isRichColor, type RichColor } from './colors.ts'
import type { MarkdownDateTimeOptions } from '../calendar.ts'

export const MAX_STATUS_LENGTH = 80

// Bounded, and neither part can run over the start of the next one: a long line of
// `:status[` or `:status[a]{` is read once, not once for each of them.
const STATUS = /^:status\[((?:\\[!-/:-@[-`{-~]|[^\\[\]\n]){1,200})\](\{[^{}\n]{0,100}\})?/
const DATE = /^:date\[(\d{4}-\d{2}-\d{2})\](?!\{)/

export interface Status {
  readonly text: string
  readonly color: RichColor
}

export interface InlineMatch<T> {
  readonly value: T
  /** The characters that the syntax takes. */
  readonly length: number
}

const unescapeText = (value: string): string => value.replace(/\\([!-/:-@[-`{-~])/g, '$1')

/** A status at the start of the text, or null. A setting that is not known leaves the whole of it as text. */
export const matchStatus = (text: string): InlineMatch<Status> | null => {
  const match = STATUS.exec(text)
  if (!match) return null
  const color = match[2] === undefined ? 'gray' : /^\{color=([a-z]+)\}$/.exec(match[2])?.[1]
  const label = unescapeText(match[1]!).trim()
  if (!color || !isRichColor(color) || !label || label.length > MAX_STATUS_LENGTH) return null
  return { value: { text: label, color }, length: match[0].length }
}

/** Whether this is a day of the calendar, written as `2026-12-30`. */
export const isCalendarDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(2000, 0, 1))
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export const matchDate = (text: string): InlineMatch<string> | null => {
  const match = DATE.exec(text)
  return match && isCalendarDate(match[1]!) ? { value: match[1]!, length: match[0].length } : null
}

export const statusMarkdown = ({ text, color = 'gray' }: { readonly text: string; readonly color?: RichColor }): string => {
  const label = text.replace(/\s+/g, ' ').trim().slice(0, MAX_STATUS_LENGTH)
  // A `\` before punctuation keeps it as it is; in a label that is what a bracket or another `\` needs.
  return label ? `:status[${label.replace(/[\\[\]]/g, '\\$&')}]${color === 'gray' ? '' : `{color=${color}}`}` : ''
}

/** The day alone, also for a date with a time such as Confluence and Notion give. '' when there is none. */
export const dateMarkdown = (value: string): string => {
  const day = value.trim().slice(0, 10)
  return isCalendarDate(day) ? `:date[${day}]` : ''
}

/** The day as readers of this site see it. A day has no time, so no time zone moves it. */
export const formatDay = (value: string, options: MarkdownDateTimeOptions = {}): string => {
  const locale = options.locale && options.locale !== 'und' ? options.locale : 'en'
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: options.dateFormat ?? 'medium', timeZone: 'UTC' })
      .format(new Date(`${value}T00:00:00Z`))
  } catch {
    return value
  }
}

export const installInlineSyntax = (md: MarkdownIt, dateTime?: MarkdownDateTimeOptions): void => {
  md.inline.ruler.before('link', 'kw_inline', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x3a) return false
    const rest = state.src.slice(state.pos, state.posMax)
    const status = matchStatus(rest)
    const date = status ? null : matchDate(rest)
    const found = status ?? date
    if (!found) return false
    if (!silent) {
      if (status) {
        const token = state.push('kw_status', 'span', 0)
        token.content = status.value.text
        token.meta = { color: status.value.color }
      } else {
        const token = state.push('kw_date', 'time', 0)
        token.content = date!.value
      }
    }
    state.pos += found.length
    return true
  })
  const escape = md.utils.escapeHtml
  md.renderer.rules.kw_status = (tokens, index): string =>
    `<span class="kw-status kw-status-${tokens[index]!.meta!.color as string}">${escape(tokens[index]!.content)}</span>`
  md.renderer.rules.kw_date = (tokens, index): string => {
    const day = tokens[index]!.content
    return `<time class="kw-date" datetime="${day}">${escape(formatDay(day, dateTime))}</time>`
  }
}
