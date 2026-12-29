/**
 * Mentions of people and pages. Both are Markdown links, so they name exactly one
 * account or page, survive every editor, and need no storage of their own.
 */
import type { MarkdownIt } from 'markdown-it'

/** Somebody who mentions more people than this wants a different tool. */
export const MAX_MENTIONED_USERS = 20

const USER_PATH = '/_u/'
const LINK = /\[((?:[^[\]\\\n]|\\.)+)\]\(\/([^)\s]+)\)/g

const linkLabel = (text: string): string => text.replace(/[\\[\]\s]+/g, ' ').trim()

const urlPart = (value: string): string =>
  encodeURIComponent(value).replace(/[()]/g, (bracket) => (bracket === '(' ? '%28' : '%29'))

export const userMention = (user: { readonly id: string; readonly name: string }): string =>
  `[@${linkLabel(user.name)}](${USER_PATH}${urlPart(user.id)})`

export const pageMention = (page: { readonly path: string; readonly title: string }): string =>
  `[${linkLabel(page.title) || page.path}](/${page.path})`

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const userIdOf = (href: string, label: string): string | null => {
  const id = href.startsWith(USER_PATH) && label.startsWith('@') ? href.slice(USER_PATH.length).split(/[?#/]/)[0] : ''
  return id ? decode(id) : null
}

export type CommentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'user'; readonly text: string; readonly id: string }
  | { readonly type: 'page'; readonly text: string; readonly path: string }

/** Comments are plain text in which only links within the wiki mean something. */
export const commentParts = (body: string): CommentPart[] => {
  const parts: CommentPart[] = []
  let read = 0
  for (const match of body.matchAll(LINK)) {
    const text = match[1]!.replace(/\\(.)/g, '$1')
    const href = `/${match[2]!}`
    const id = userIdOf(href, text)
    if (!id && /^\/(?:_|\/)/.test(href)) continue
    if (match.index > read) parts.push({ type: 'text', text: body.slice(read, match.index) })
    parts.push(id ? { type: 'user', text, id } : { type: 'page', text, path: href.slice(1) })
    read = match.index + match[0].length
  }
  if (read < body.length) parts.push({ type: 'text', text: body.slice(read) })
  return parts
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)]

export const mentionedUserIds = (body: string): string[] =>
  unique(commentParts(body).flatMap((part) => (part.type === 'user' ? [part.id] : [])))

/** Names that were typed as `@name` and not chosen from the list. A full stop after one ends the sentence. */
export const mentionedHandles = (body: string): string[] =>
  unique(commentParts(body).flatMap((part) =>
    part.type === 'text' ? [...part.text.matchAll(/@([A-Za-z0-9._-]{1,79}[A-Za-z0-9_-])/g)].map((match) => match[1]!.toLowerCase()) : []))

interface MentionToken {
  readonly type: string
  readonly content: string
  readonly children?: readonly MentionToken[] | null
  attrGet(name: string): string | number | null
}

/** People mentioned in a page. A mention in a code block is only an example. */
export const extractMentionedUserIdsWith = (renderer: MarkdownIt, content: string): string[] => {
  const ids: string[] = []
  const visit = (tokens: readonly MentionToken[]): void => {
    tokens.forEach((token, index) => {
      if (token.type === 'link_open') {
        const id = userIdOf(String(token.attrGet('href') ?? ''), tokens[index + 1]?.content ?? '')
        if (id) ids.push(id)
      }
      if (token.children) visit(token.children)
    })
  }
  if (content.includes(USER_PATH)) visit(renderer.parse(content, {}))
  return unique(ids)
}
