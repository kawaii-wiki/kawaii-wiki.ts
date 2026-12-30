/** Wiki-link parsing plus internal-link extraction and move rewriting. */
import type { MarkdownIt } from 'markdown-it'
import { normalizeLinkPath } from './slug.ts'

export interface PageLink {
  readonly path: string
  readonly label: string
  readonly kind: 'wikilink' | 'markdown'
}
/*
 * A page is read by these on every save and view, and it has no length limit:
 * none of them may scan the rest of the text again from each bracket. A wiki link
 * therefore holds no `[[` of its own.
 */
const WIKI_LINK = /\[\[((?:[^\]|[]|\[(?!\[))+)(?:\|((?:[^\][]|\[(?!\[))+))?\]\]/g
/** A wiki link that opens at `lastIndex`: up to the first `]]`, with no `[[` inside. */
const WIKI_LINK_HERE = /\[\[((?:[^\][]|\[(?!\[)|\](?!\]))*)\]\]/y

export const installWikiLinkRule = (renderer: MarkdownIt): void => {
  renderer.inline.ruler.before('emphasis', 'wikilink', (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) {
      return false
    }
    WIKI_LINK_HERE.lastIndex = state.pos
    const raw = WIKI_LINK_HERE.exec(state.src)?.[1]
    if (raw === undefined) return false
    const [rawPath = '', rawLabel = ''] = raw.split('|')
    const path = normalizeLinkPath(rawPath)
    if (!path) return false

    if (!silent) {
      const open = state.push('link_open', 'a', 1)
      open.attrs = [
        ['href', `/${path}`],
        ['data-wiki-link', path],
      ]
      const text = state.push('text', '', 0)
      text.content = rawLabel.trim() || rawPath.trim()
      state.push('link_close', 'a', -1)
    }
    state.pos = WIKI_LINK_HERE.lastIndex
    return true
  })
}

interface LinkToken {
  readonly type: string
  readonly content: string
  readonly children?: LinkToken[] | null
  attrGet(name: string): string | null
}

const isExternalHref = (href: string): boolean =>
  /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//') || href.startsWith('#')

const hrefToPagePath = (href: string): string | null => {
  const clean = href.trim().split('#')[0]?.split('?')[0] ?? ''
  if (!clean || isExternalHref(clean)) return null
  const path = clean.startsWith('/') ? clean.slice(1) : clean.replace(/^\.\//, '')
  if (!path || path.startsWith('_') || path.startsWith('assets/')) return null
  return path
}

const addUniqueLink = (links: PageLink[], seen: Set<string>, link: PageLink): void => {
  if (!link.path || seen.has(`${link.kind}:${link.path}`)) return
  seen.add(`${link.kind}:${link.path}`)
  links.push(link)
}

export const extractPageLinksWith = (renderer: MarkdownIt, content: string): PageLink[] => {
  const links: PageLink[] = []
  const seen = new Set<string>()

  for (const match of (content ?? '').matchAll(WIKI_LINK)) {
    const rawPath = match[1]?.trim() ?? ''
    const label = (match[2]?.trim() || rawPath).trim()
    const path = normalizeLinkPath(rawPath)
    addUniqueLink(links, seen, { path, label, kind: 'wikilink' })
  }

  const tokens = renderer.parse(content ?? '', {})
  const visit = (items: readonly LinkToken[]): void => {
    for (const token of items) {
      if (token.type === 'link_open') {
        if (token.attrGet('data-wiki-link')) continue
        const href = token.attrGet('href')
        const path = href ? hrefToPagePath(href) : null
        if (path) {
          const normalized = normalizeLinkPath(path)
          addUniqueLink(links, seen, { path: normalized, label: path, kind: 'markdown' })
        }
      }
      if (token.children?.length) visit(token.children)
    }
  }
  visit(tokens as LinkToken[])

  return links
}

// Bounded rather than without `[`, which the label of a link may hold.
const MARKDOWN_LINK = /(!?)\[([^\]\n]{1,1000})\]\(([^)\s]{1,2048})\)/g

const splitHrefSuffix = (href: string): { base: string; suffix: string } => {
  const hashIndex = href.indexOf('#')
  const queryIndex = href.indexOf('?')
  const suffixIndex = [hashIndex, queryIndex].filter((index) => index >= 0).sort((a, b) => a - b)[0]
  return suffixIndex === undefined
    ? { base: href, suffix: '' }
    : { base: href.slice(0, suffixIndex), suffix: href.slice(suffixIndex) }
}

/**
 * Point links at other pages, preserving their labels and anchors. `newPathOf`
 * gives the new path for a page, or undefined for a link that stays as it is.
 */
export const redirectPageLinks = (content: string, newPathOf: (path: string) => string | undefined): string => {
  const withWikiLinks = (content ?? '').replace(WIKI_LINK, (match, rawPath: string, rawLabel?: string) => {
    const to = newPathOf(normalizeLinkPath(rawPath))
    if (!to) return match
    const label = rawLabel === undefined ? '' : `|${rawLabel}`
    return `[[${to}${label}]]`
  })

  return withWikiLinks.replace(MARKDOWN_LINK, (match, bang: string, label: string, href: string) => {
    if (bang) return match
    const pagePath = hrefToPagePath(href)
    const to = pagePath ? newPathOf(normalizeLinkPath(pagePath)) : undefined
    if (!to) return match
    const { base, suffix } = splitHrefSuffix(href)
    const prefix = base.startsWith('/') ? '/' : ''
    return `[${label}](${prefix}${to}${suffix})`
  })
}

/** Rewrite internal page links after a page move, preserving link labels and anchors. */
export const rewritePageLinks = (content: string, fromPath: string, toPath: string): string => {
  const from = normalizeLinkPath(fromPath)
  const to = normalizeLinkPath(toPath)
  if (!from || !to || from === to) return content
  return redirectPageLinks(content, (path) => path === from ? to : undefined)
}
