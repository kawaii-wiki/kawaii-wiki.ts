/**
 * The Markdown of a Notion export: CommonMark with tables, and what Notion adds
 * to it (`<aside>` for callouts, `$$` for formulas, `<u>`, property lines on
 * the rows of a database). It is read into blocks and written anew, so that
 * nothing in it reaches a page as markup of its own.
 */
import MarkdownItFactory, { type MarkdownIt } from 'markdown-it'
import type { Block, Inline, ListItem, Mark } from '../confluence/ir.ts'
import { codeBlock } from './blocks.ts'
import { linkTo, paragraphOf, textOf } from './model.ts'
import type { PageFile, PageFileContext, PageProperty } from './page-file.ts'

type Token = ReturnType<MarkdownIt['parse']>[number]

const parser = new MarkdownItFactory('commonmark', { html: false }).enable(['table', 'strikethrough'])

/** Stands for what was taken out of the text before it was parsed. The text itself holds none. */
const MARK = '\u0001'
const PLACEHOLDER = /\u0001([afm]):(\d+)\u0001/g
const ALONE = /^\u0001([af]):(\d+)\u0001$/
const MAX_ASIDE_DEPTH = 8
/** A line longer than this is not looked through for formulas. */
const MAX_LINE = 100_000
const FENCE = /^\s*(```+|~~~+)/

interface Taken {
  readonly asides: string[]
  readonly formulas: string[]
  readonly inline: string[]
}

/** Puts marks for the formulas within a line, and takes `<u>` out; code stays as it is. */
const prepareLine = (line: string, taken: Taken, note: PageFileContext['note']): string => {
  if (line.length > MAX_LINE || (!line.includes('$') && !line.includes('<u>') && !line.includes('</u>'))) return line
  let written = ''
  let at = 0
  while (at < line.length) {
    const char = line[at]!
    if (char === '`') {
      let ticks = 1
      while (line[at + ticks] === '`') ticks += 1
      const end = line.indexOf('`'.repeat(ticks), at + ticks)
      const stop = end < 0 ? at + ticks : end + ticks
      written += line.slice(at, stop)
      at = stop
      continue
    }
    if (char === '<') {
      const tag = line.startsWith('<u>', at) ? '<u>' : line.startsWith('</u>', at) ? '</u>' : null
      if (tag) {
        note('lossy', 'format-dropped', 'Some formatting, such as underlining or raised text, is not kept.')
        at += tag.length
        continue
      }
    }
    if (char === '$' && line[at - 1] !== '\\' && line[at + 1] && !/[\s$]/.test(line[at + 1]!)) {
      const end = line.indexOf('$', at + 1)
      // Two prices on a line are not a formula.
      if (end > 0 && !/\s/.test(line[end - 1]!) && !/\d/.test(line[end + 1] ?? '')) {
        written += `${MARK}m:${taken.inline.push(line.slice(at + 1, end)) - 1}${MARK}`
        at = end + 1
        continue
      }
    }
    written += char
    at += 1
  }
  return written
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0]

/** Takes callouts and formulas out of the text, where the parser would not know them. */
const prepare = (text: string, taken: Taken, note: PageFileContext['note']): string => {
  const lines = text.split('\n')
  const written: string[] = []
  let fence: string | null = null
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!
    if (fence) {
      written.push(line)
      if (line.trim().startsWith(fence)) fence = null
      continue
    }
    const opens = FENCE.exec(line)
    if (opens) {
      fence = opens[1]!
      written.push(line)
      continue
    }
    const trimmed = line.trim()
    const indent = indentOf(line)
    if (trimmed.startsWith('<aside>')) {
      const inside: string[] = [trimmed.slice('<aside>'.length)]
      let depth = 1
      // Without an end, the rest of the file is inside.
      while (depth > 0) {
        const last = inside.at(-1)!
        const close = last.indexOf('</aside>')
        if (close >= 0) {
          depth -= 1
          if (!depth) {
            inside[inside.length - 1] = last.slice(0, close)
            break
          }
        }
        at += 1
        if (at >= lines.length) break
        const next = lines[at]!
        if (next.trim().startsWith('<aside>')) depth += 1
        inside.push(next.startsWith(indent) ? next.slice(indent.length) : next)
      }
      written.push('', `${indent}${MARK}a:${taken.asides.push(inside.join('\n').trim()) - 1}${MARK}`, '')
      continue
    }
    if (trimmed === '$$' || (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4)) {
      let tex = trimmed.slice(2, -2)
      if (trimmed === '$$') {
        // Looked for from here on only; a file may hold very many formulas.
        let end = at + 1
        while (end < lines.length && lines[end]!.trim() !== '$$') end += 1
        if (end === lines.length) {
          written.push(line)
          continue
        }
        tex = lines.slice(at + 1, end).map((next) => next.trim()).join('\n')
        at = end
      }
      written.push('', `${indent}${MARK}f:${taken.formulas.push(tex) - 1}${MARK}`, '')
      continue
    }
    written.push(prepareLine(line, taken, note))
  }
  return written.join('\n')
}

const readMarkdown = (text: string, context: PageFileContext, depth: number): Block[] => {
  const taken: Taken = { asides: [], formulas: [], inline: [] }
  const tokens = parser.parse(prepare(text, taken, context.note), {})
  let at = 0

  const wordsOf = (value: string): Inline[] => {
    const words: Inline[] = []
    let from = 0
    for (const found of value.matchAll(PLACEHOLDER)) {
      if (found.index > from) words.push(textOf(value.slice(from, found.index)))
      const taking = found[1] === 'm' ? taken.inline[Number(found[2])] : undefined
      if (taking !== undefined) words.push({ t: 'math', v: taking })
      from = found.index + found[0].length
    }
    if (from < value.length) words.push(textOf(value.slice(from)))
    return words
  }

  const inlinesOf = (children: readonly Token[]): Inline[] => {
    interface Open { readonly mark?: Mark; readonly href?: string; readonly words: Inline[] }
    const open: Open[] = [{ words: [] }]
    const add = (...words: Inline[]): void => { open.at(-1)!.words.push(...words) }
    const close = (): void => {
      if (open.length < 2) return
      const { mark, href, words } = open.pop()!
      if (mark) {
        if (words.length) add({ t: 'mark', m: mark, c: words })
        return
      }
      const target = href ? context.link(href) : null
      if (target) add(linkTo(target, words.length ? words : [textOf(href!)]))
      else add(...words)
    }
    for (const token of children) {
      switch (token.type) {
        case 'text': add(...wordsOf(token.content)); break
        case 'softbreak':
        case 'hardbreak': add({ t: 'break' }); break
        case 'code_inline': add({ t: 'mark', m: 'code', c: [textOf(token.content.replace(PLACEHOLDER, ''))] }); break
        case 'em_open': open.push({ mark: 'em', words: [] }); break
        case 'strong_open': open.push({ mark: 'strong', words: [] }); break
        case 's_open': open.push({ mark: 'strike', words: [] }); break
        case 'link_open': open.push({ href: String(token.attrGet('href') ?? ''), words: [] }); break
        case 'em_close':
        case 'strong_close':
        case 's_close':
        case 'link_close': close(); break
        case 'image': {
          const alt = token.content.replace(PLACEHOLDER, '')
          const src = context.image(String(token.attrGet('src') ?? ''))
          add(src ? { t: 'image', src, alt } : textOf(alt))
          break
        }
        default: add(...wordsOf(token.content))
      }
    }
    while (open.length > 1) close()
    return open[0]!.words
  }

  const callout = (inside: string): Block => {
    // The icon stands on the first line, as an emoji or as a picture.
    const [first = '', ...rest] = inside.split('\n')
    const picture = /^<img\s[^>]*>\s*/.exec(first)
    const emoji = /^\p{Extended_Pictographic}(\u{FE0F}|\u{200D}\p{Extended_Pictographic}|\p{Emoji_Modifier})*\s*/u.exec(first)
    if (picture) context.note('lossy', 'notion-icon-dropped', 'An icon that is a picture is left out; only emoji become icons.')
    const lead = (picture ?? emoji)?.[0] ?? ''
    const body = [first.slice(lead.length), ...rest].join('\n').trim()
    const icon = emoji?.[0].trim()
    return {
      t: 'callout', type: 'note', ...(icon ? { title: icon } : {}),
      c: depth < MAX_ASIDE_DEPTH ? readMarkdown(body, context, depth + 1) : [paragraphOf([textOf(body)])],
    }
  }

  /** A line that starts with `[ ]` or `[x]` is a task. */
  const taskOf = (blocks: Block[]): ListItem => {
    const [first, ...rest] = blocks
    const lead = first?.t === 'paragraph' ? first.c[0] : undefined
    const box = lead?.t === 'text' ? /^\[([ xX])\](?:\s+|$)/.exec(lead.v) : null
    if (!box || first?.t !== 'paragraph' || lead?.t !== 'text') return { blocks: blocks.length ? blocks : [paragraphOf([])] }
    const words = lead.v.slice(box[0].length)
    return { done: box[1] !== ' ', blocks: [paragraphOf([...(words ? [textOf(words)] : []), ...first.c.slice(1)]), ...rest] }
  }

  const rowsOfTable = (): Block => {
    const rows: Array<Array<{ header: boolean; words: Inline[] }>> = []
    for (at += 1; at < tokens.length && tokens[at]!.type !== 'table_close'; at += 1) {
      const token = tokens[at]!
      if (token.type === 'tr_open') rows.push([])
      else if (token.type === 'inline') rows.at(-1)?.push({ header: tokens[at - 1]?.type === 'th_open', words: inlinesOf(token.children ?? []) })
    }
    return {
      t: 'table',
      rows: rows.map((row) => row.map(({ header, words }) => ({ header, colspan: 1, rowspan: 1, blocks: words.length ? [paragraphOf(words)] : [] }))),
    }
  }

  const blocksUntil = (end: string | null): Block[] => {
    const blocks: Block[] = []
    for (; at < tokens.length; at += 1) {
      const token = tokens[at]!
      if (token.type === end) return blocks
      switch (token.type) {
        case 'heading_open': {
          at += 1
          blocks.push({ t: 'heading', level: Number(token.tag.slice(1)) || 1, c: inlinesOf(tokens[at]?.children ?? []) })
          at += 1
          break
        }
        case 'paragraph_open': {
          at += 1
          const inline = tokens[at]
          const alone = ALONE.exec(inline?.content.trim() ?? '')
          const index = Number(alone?.[2])
          if (alone?.[1] === 'a' && taken.asides[index] !== undefined) blocks.push(callout(taken.asides[index]!))
          else if (alone?.[1] === 'f' && taken.formulas[index] !== undefined) blocks.push({ t: 'formula', v: taken.formulas[index]! })
          else blocks.push(paragraphOf(inlinesOf(inline?.children ?? [])))
          at += 1
          break
        }
        case 'bullet_list_open':
        case 'ordered_list_open': {
          const ordered = token.type === 'ordered_list_open'
          const start = Number(token.attrGet('start') ?? 1)
          const closing = ordered ? 'ordered_list_close' : 'bullet_list_close'
          const items: ListItem[] = []
          for (at += 1; at < tokens.length && tokens[at]!.type !== closing; at += 1) {
            if (tokens[at]!.type !== 'list_item_open') continue
            at += 1
            items.push(taskOf(blocksUntil('list_item_close')))
          }
          blocks.push({ t: 'list', ordered, start, items })
          break
        }
        case 'blockquote_open': {
          at += 1
          blocks.push({ t: 'quote', c: blocksUntil('blockquote_close') })
          break
        }
        case 'fence':
        case 'code_block':
          blocks.push(codeBlock(token.info.trim().split(/\s+/)[0] ?? '', token.content.replace(/\n$/, '')))
          break
        case 'hr': blocks.push({ t: 'rule' }); break
        case 'table_open': blocks.push(rowsOfTable()); break
        case 'inline': blocks.push(paragraphOf(inlinesOf(token.children ?? []))); break
        default: break
      }
    }
    return blocks
  }

  return blocksUntil(null)
}

/** The end of one entry of a relation, `(path/Title%20id.md)`, before a comma or at the end. */
const RELATED = /\(((?:[^()\s]|\([^()\s]*\)){1,4000}\.(?:md|html|csv))\)(?=,|$)/g

/**
 * The pages that the value of a relation names, as `Title (path), Title (path)`.
 * Null when anything else stands in it, so that no words get lost.
 */
export const relationsOf = (value: string, context: Pick<PageFileContext, 'link'>): Inline[] | null => {
  const related: Array<{ title: string; href: string }> = []
  let start = 0
  for (const found of value.matchAll(RELATED)) {
    const title = value.slice(start, found.index).trim()
    if (!title) return null
    related.push({ title, href: found[1]! })
    start = found.index + found[0].length + 1
  }
  if (!related.length || start <= value.length) return null
  return related.flatMap(({ title, href }, index) => {
    const target = context.link(href)
    const words = textOf(title)
    return [...(index ? [textOf(', ')] : []), target ? linkTo(target, [words]) : words]
  })
}

const propertyValue = (value: string, context: PageFileContext): Inline[] => {
  const related = relationsOf(value, context)
  if (related) return related
  const blocks = readMarkdown(value, context, MAX_ASIDE_DEPTH)
  return blocks.length === 1 && blocks[0]!.t === 'paragraph' ? [...blocks[0]!.c] : [textOf(value)]
}

export const parseMarkdownPage = (source: string, context: PageFileContext): PageFile => {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replaceAll(MARK, '').split('\n')
  let at = 0
  const skipBlank = (): void => { while (at < lines.length && !lines[at]!.trim()) at += 1 }
  skipBlank()
  const heading = /^# +(.*)$/.exec(lines[at] ?? '')
  if (heading) at += 1

  const properties: PageProperty[] = []
  const columns = new Set(context.columns)
  if (columns.size) {
    skipBlank()
    for (let colon = lines[at]?.indexOf(':') ?? -1; colon > 0; colon = lines[at]?.indexOf(':') ?? -1) {
      const name = lines[at]!.slice(0, colon)
      if (!columns.has(name)) break
      const value = lines[at]!.slice(colon + 1).trim()
      if (value) properties.push({ name, value: propertyValue(value, context) })
      at += 1
    }
  }
  return {
    ...(heading?.[1]?.trim() ? { title: heading[1].trim() } : {}),
    blocks: readMarkdown(lines.slice(at).join('\n'), context, 0),
    properties,
  }
}
