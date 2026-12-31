/**
 * The text of a comment from a source. A comment of this wiki is plain text in
 * which only links within the wiki and `@name` mean something, so nothing that
 * the source wrote may become either of them.
 */
import type { Block, Inline } from './ir.ts'

const REFERENCE = /^kwref:/
const NUL = '\u0000'

/** Sets an address or a link of the converter aside, so that it stays as it is. */
type Keep = (value: string) => string

/** A text of the source, without the byte that marks what is set aside. */
const plain = (value: string): string => value.replaceAll(NUL, '')

/**
 * No account of this wiki is mentioned or linked by words of the source, and
 * none of them is a placeholder for an address. Applied to the whole text at
 * once, because pieces of it can put these together.
 */
const harmless = (value: string): string =>
  value
    .replace(/kwref:/g, 'kwref\u2060:')
    .replace(/@(?=[A-Za-z0-9._\u0000-])/g, '@\u200B')
    // `](…)`, `][…]` and `]:` make links, and `[[…]]` is one.
    .replace(/\](?=[([:\u0000])/g, ']\u200B')
    .replace(/\[(?=[[\u0000])/g, '[\u200B')
    // Three of these open a block, and several blocks of the wiki load what they name from another site.
    .replace(/([`~])(?=\1)/g, '$1\u200B')

const label = (value: string): string => value.replace(/[\\[\]\s]+/g, ' ').trim()

/** Readers of comments take `@name` for a person, also within an address. */
const address = (url: string): string => url.replaceAll('@', '%40')

/** `keep` is missing within the words of a link, which cannot hold another one. */
const inline = (part: Inline, keep: Keep | null): string => {
  switch (part.t) {
    case 'text': return plain(part.v)
    case 'status':
    case 'date':
    case 'math': return plain(part.v)
    case 'mark': return part.c.map((inner) => inline(inner, keep)).join('')
    case 'break': return '\n'
    case 'note': return ''
    case 'image': return `[image: ${label(plain(part.alt)) || 'without a description'}]`
    case 'link': {
      const words = part.c.map((inner) => inline(inner, null)).join('')
      if (!keep) return words
      const shown = label(words)
      // The platform puts the address of the page in place of the reference.
      if (REFERENCE.test(part.href)) return keep(`[${harmless(shown) || 'page'}](${part.href})`)
      if (!/^(https?|mailto):/i.test(part.href)) return shown
      return !shown || shown === part.href ? keep(address(part.href)) : `${shown} (${keep(address(part.href))})`
    }
  }
}

const line = (parts: readonly Inline[], keep: Keep): string => parts.map((part) => inline(part, keep)).join('').trim()

const indent = (value: string, by: string): string => value.split('\n').join(`\n${by}`)

const block = (part: Block, keep: Keep): string => {
  switch (part.t) {
    case 'paragraph':
    case 'heading': return line(part.c, keep)
    case 'list':
      return part.items.map((item, index) => {
        const mark = part.ordered ? `${part.start + index}. ` : '- '
        const done = item.done === undefined ? '' : item.done ? '[x] ' : '[ ] '
        return `${mark}${done}${indent(item.blocks.map((inner) => block(inner, keep)).filter(Boolean).join('\n'), '  ')}`
      }).join('\n')
    case 'table': return part.rows.map((row) => row.map((cell) => textOf(cell.blocks, keep).replace(/\n+/g, ' ')).join(' | ')).join('\n')
    case 'code': return plain(part.text)
    case 'formula':
    case 'diagram': return plain(part.v)
    case 'tabs': return part.tabs.map((tab) => [label(plain(tab.title)), textOf(tab.c, keep)].filter(Boolean).join('\n')).join('\n\n')
    case 'quote': return `> ${indent(textOf(part.c, keep), '> ')}`
    case 'callout': return [label(plain(part.title ?? '')), textOf(part.c, keep)].filter(Boolean).join('\n')
    case 'columns': return part.columns.map((column) => textOf(column, keep)).filter(Boolean).join('\n\n')
    case 'embed': return keep(address(part.url))
    case 'rule': return '---'
    case 'recent': return ''
    case 'synced-source': return textOf(part.c, keep)
    // A comment holds text only: the link stands for what the source showed there.
    case 'synced': return line(part.fallback, keep)
  }
}

const textOf = (blocks: readonly Block[], keep: Keep): string => blocks.map((part) => block(part, keep)).filter(Boolean).join('\n\n')

/** The same for a source whose comments are plain lines. */
export const commentLines = (lines: readonly string[]): string =>
  commentText(lines.map((line) => ({ t: 'paragraph', c: [{ t: 'text', v: line }] })))

export const commentText = (blocks: readonly Block[]): string => {
  const kept: string[] = []
  const text = textOf(blocks, (value) => `${NUL}${kept.push(value) - 1}${NUL}`)
  return harmless(text).replace(/\u0000(\d+)\u0000/g, (_match, at: string) => kept[Number(at)] ?? '')
}
