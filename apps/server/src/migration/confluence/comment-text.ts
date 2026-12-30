/**
 * The text of a comment from a source. A comment of this wiki is plain text in
 * which only links within the wiki and `@name` mean something, so nothing that
 * the source wrote may become either of them.
 */
import type { Block, Inline } from './ir.ts'

const REFERENCE = /^kwref:/

/** No account of this wiki is mentioned or linked by words of the source. */
const words = (value: string): string =>
  value.replace(/@(?=[A-Za-z0-9._-])/g, '@\u200B').replace(/\]\(/g, ']\u200B(')

const label = (value: string): string => words(value).replace(/[\\[\]\s]+/g, ' ').trim()

const inline = (part: Inline): string => {
  switch (part.t) {
    case 'text': return words(part.v)
    case 'mark': return part.c.map(inline).join('')
    case 'break': return '\n'
    case 'image': return `[image: ${label(part.alt) || 'without a description'}]`
    case 'link': {
      const shown = label(part.c.map(inline).join(''))
      // The platform puts the address of the page in its place.
      if (REFERENCE.test(part.href)) return `[${shown || 'page'}](${part.href})`
      if (!/^(https?|mailto):/i.test(part.href)) return shown
      return !shown || shown === part.href ? part.href : `${shown} (${part.href})`
    }
  }
}

const line = (parts: readonly Inline[]): string => parts.map(inline).join('').trim()

const indent = (value: string, by: string): string => value.split('\n').join(`\n${by}`)

const block = (part: Block): string => {
  switch (part.t) {
    case 'paragraph':
    case 'heading': return line(part.c)
    case 'list':
      return part.items.map((item, index) => {
        const mark = part.ordered ? `${part.start + index}. ` : '- '
        const done = item.done === undefined ? '' : item.done ? '[x] ' : '[ ] '
        return `${mark}${done}${indent(item.blocks.map(block).filter(Boolean).join('\n'), '  ')}`
      }).join('\n')
    case 'table': return part.rows.map((row) => row.map((cell) => commentText(cell.blocks).replace(/\n+/g, ' ')).join(' | ')).join('\n')
    case 'code': return words(part.text)
    case 'quote': return `> ${indent(commentText(part.c), '> ')}`
    case 'callout': return [label(part.title ?? ''), commentText(part.c)].filter(Boolean).join('\n')
    case 'columns': return part.columns.map(commentText).filter(Boolean).join('\n\n')
    case 'embed': return part.url
    case 'rule': return '---'
    case 'recent': return ''
  }
}

export const commentText = (blocks: readonly Block[]): string => blocks.map(block).filter(Boolean).join('\n\n')
