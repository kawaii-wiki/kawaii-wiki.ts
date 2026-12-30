/**
 * The rich text of the Notion API as parts of a line.
 * https://developers.notion.com/reference/rich-text
 */
import type { Inline, Mark } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { isJson, type Json, jsonOf, listOf, stringOf } from './client.ts'
import { notionId, notionLink } from './ids.ts'
import { linkTo, type Note, pageReference, textOf } from './model.ts'

/** What a line says, without any marks. */
export const plainText = (value: unknown): string => listOf(value).map((part) => stringOf(part.plain_text)).join('')

/** Where a link leads: a page of this import, or an address of the web; null when it may not be linked. */
export const hrefOf = (address: string, note: Note, position?: string): string | null => {
  const notion = notionLink(address)
  if (notion) {
    if (notion.block) note('lossy', 'notion-block-link', 'A link to a block leads to the top of its page.', position)
    return pageReference(notion.id)
  }
  const safe = safeUrl(address)
  if (!safe) note('lossy', 'link-unsafe', 'A link with an address that is not allowed was left as text.', position)
  return safe
}

const linesOf = (value: string): Inline[] =>
  value.split('\n').flatMap((line, index) => [...(index ? [{ t: 'break' } as const] : []), ...(line ? [textOf(line)] : [])])

const dateOf = (value: string, note: Note, position?: string): Inline => {
  if (value.length > 10) note('lossy', 'date-time-dropped', 'A date keeps its day; the time of day is left out.', position)
  return { t: 'date', v: value.slice(0, 10) }
}

const mentionOf = (part: Json, note: Note, position?: string): Inline[] => {
  const mention = jsonOf(part.mention)
  const type = stringOf(mention.type)
  const words = stringOf(part.plain_text)
  const data = jsonOf(mention[type])
  const id = notionId(data.id)
  if ((type === 'page' || type === 'database') && id) return [linkTo(pageReference(id), [textOf(words || 'Untitled')])]
  if (type === 'date') {
    const start = stringOf(data.start)
    const end = stringOf(data.end)
    return start ? [dateOf(start, note, position), ...(end ? [textOf(' – '), dateOf(end, note, position)] : [])] : [textOf(words)]
  }
  if (type === 'link_preview' || type === 'link_mention') {
    const url = stringOf(data.url) || stringOf(data.href)
    const href = url ? hrefOf(url, note, position) : null
    return href ? [linkTo(href, [textOf(words || url)])] : [textOf(words || url)]
  }
  if (type === 'custom_emoji') return [textOf(`:${stringOf(data.name) || 'emoji'}:`)]
  if (type === 'user' && words === '@Anonymous') note('lossy', 'mention-unnamed', 'The name of a mentioned person is not known.', position)
  return [textOf(words)]
}

const MARKS: ReadonlyArray<readonly [string, Mark]> = [['code', 'code'], ['strikethrough', 'strike'], ['italic', 'em'], ['bold', 'strong']]

const marked = (inlines: Inline[], annotations: Json, note: Note, position?: string): Inline[] => {
  const color = stringOf(annotations.color)
  if (annotations.underline === true || (color && color !== 'default')) {
    note('lossy', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.', position)
  }
  return MARKS.reduce<Inline[]>(
    (inner, [name, mark]) => (annotations[name] === true && inner.length ? [{ t: 'mark', m: mark, c: inner }] : inner),
    inlines,
  )
}

/** The parts of a line, with their links. Parts of one link that differ in their marks stay one link. */
export const richText = (value: unknown, note: Note, position?: string): Inline[] => {
  const runs: Array<{ href: string | null; inlines: Inline[] }> = []
  for (const part of listOf(value)) {
    const annotations = jsonOf(part.annotations)
    let inlines: Inline[]
    let address = ''
    if (part.type === 'equation') inlines = [{ t: 'math', v: stringOf(jsonOf(part.equation).expression) }]
    else if (part.type === 'mention') inlines = mentionOf(part, note, position)
    else {
      const text = jsonOf(part.text)
      inlines = linesOf(stringOf(text.content) || stringOf(part.plain_text))
      address = isJson(text.link) ? stringOf(text.link.url) : stringOf(part.href)
    }
    const href = address ? hrefOf(address, note, position) : null
    const written = marked(inlines, annotations, note, position)
    const last = runs.at(-1)
    if (last && last.href === href) last.inlines.push(...written)
    else runs.push({ href, inlines: written })
  }
  return runs.flatMap(({ href, inlines }) => (href && inlines.length ? [linkTo(href, inlines)] : inlines))
}
