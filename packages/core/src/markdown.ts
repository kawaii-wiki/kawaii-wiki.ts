/**
 * Markdown rendering pipeline — isomorphic (runs in Bun on the server for
 * render-on-save, and in the browser for the live editor preview).
 *
 * Ported in spirit from Wiki.js's `ux/src/renderers/markdown.js`, but as a
 * single pure function returning both the HTML and a structured table of
 * contents, instead of mutating shared renderer state.
 */
/// <reference path="./markdown-plugins.d.ts" />
import MarkdownItFactory, { type MarkdownIt } from 'markdown-it'
import anchor from 'markdown-it-anchor'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import { legacyImgSize } from '@mdit/plugin-img-size'
import { katex as katexPlugin } from '@mdit/plugin-katex'
import { full as emojiPlugin } from 'markdown-it-emoji'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import shell from 'highlight.js/lib/languages/shell'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { slugifyHeading } from './slug.ts'
import { parseMarkdownFrontmatter } from './frontmatter.ts'
import { renderEventCard, type MarkdownDateTimeOptions } from './calendar.ts'
import { extractMentionedUserIdsWith } from './mentions.ts'
import { extractPageLinksWith, installWikiLinkRule, type PageLink } from './links.ts'
import { explicitFenceId, fenceBodies, renderBuiltInBlock } from './blocks.ts'
import { BLOCK_ID_ATTRIBUTE, blockIdFrom, SOURCE_LINE_ATTRIBUTE } from './anchors/blocks.ts'
import { installRichSyntax } from './rich/index.ts'
import { readSyncedContent, remapSyncedPages, splitAtSyncedPlaces, writeOutSyncedReferences, type SyncedContent, type SyncedUse } from './rich/synced.ts'

export {
  calendarEventToFence,
  calendarEventToIcs,
  extractCalendarEvents,
  parseCalendarEventBlock,
  parseIcsEvents,
} from './calendar.ts'
export type { CalendarEvent, DateFormatStyle, ExtractedCalendarEvent, MarkdownDateTimeOptions } from './calendar.ts'
export { rewritePageLinks } from './links.ts'
export type { PageLink } from './links.ts'

export interface TocEntry {
  readonly id: string
  readonly text: string
  readonly level: number
}

export interface RenderResult {
  readonly html: string
  readonly toc: TocEntry[]
}

export interface MarkdownRenderer {
  readonly markdown: MarkdownIt
  renderMarkdown(content: string): RenderResult
  extractPageLinks(content: string): PageLink[]
  toPlainText(content: string): string
}

export type MarkdownPlugin = (md: MarkdownIt) => void
export type FenceRenderer = (content: string, info: string, md: MarkdownIt) => string | null

export interface MarkdownFeatureOptions {
  readonly math?: boolean
  readonly emoji?: boolean
}

export interface MarkdownRendererOptions {
  readonly features?: MarkdownFeatureOptions
  readonly dateTime?: MarkdownDateTimeOptions
  readonly plugins?: readonly MarkdownPlugin[]
  readonly fences?: Record<string, FenceRenderer>
  /** Mark each block with its line in the source, for an editor that shows both. */
  readonly sourceLines?: boolean
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const commonHighlightLanguages = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  java,
  javascript,
  json,
  markdown,
  python,
  ruby,
  rust,
  shell,
  sql,
  typescript,
  xml,
  yaml,
} as const

for (const [name, language] of Object.entries(commonHighlightLanguages)) {
  hljs.registerLanguage(name, language)
}

/**
 * Colouring takes time that grows with the square of a line's length in several
 * languages: one line of 96,000 characters holds it for 20 seconds. Code with a
 * line longer than this is shown as it is.
 */
const LONGEST_COLOURED_LINE = 2_000

const hasLongLine = (code: string): boolean =>
  code.length > LONGEST_COLOURED_LINE && code.split('\n').some((line) => line.length > LONGEST_COLOURED_LINE)

const headingLevel = (tag: string): number => Number.parseInt(tag.slice(1), 10) || 0

const registeredFenceRenderers = new Map<string, FenceRenderer>()

/** Whether a fence with this info only shows its text, as plain or highlighted code. */
export const isPlainCodeFence = (language: string): boolean => {
  const name = language.trim().toLowerCase()
  return !name || (!registeredFenceRenderers.has(name) && hljs.getLanguage(name) !== undefined)
}

export const registerFenceRenderer = (info: string, render: FenceRenderer): void => {
  const key = info.trim().toLowerCase()
  if (key) registeredFenceRenderers.set(key, render)
}

const withAttribute = (html: string, name: string, value: string): string =>
  html.replace(/^(\s*<[a-z][\w-]*)/i, (start) => `${start} ${name}="${escapeHtml(value)}"`)

const createMarkdownIt = (rendererOptions: MarkdownRendererOptions = {}): MarkdownIt => {
  const renderer = new MarkdownItFactory({
    html: false, // never trust raw HTML in wiki content
    linkify: true,
    typographer: true,
    breaks: false,
    highlight(code, lang): string {
      if (lang && hljs.getLanguage(lang)) {
        try {
          const out = hasLongLine(code) ? escapeHtml(code) : hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
          return `<pre class="hljs"><code class="language-${lang}">${out}</code></pre>`
        } catch {
          /* fall through to escaped output */
        }
      }
      return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`
    },
  })
    .use(anchor, {
      slugify: slugifyHeading,
      level: [1, 2, 3],
      tabIndex: false,
    })
    .use(footnote)
    .use(taskLists, { label: true })
    .use(legacyImgSize)

  if (rendererOptions.features?.emoji) renderer.use(emojiPlugin)
  if (rendererOptions.features?.math) renderer.use(katexPlugin, { throwOnError: false, strict: false })

  for (const plugin of rendererOptions.plugins ?? []) plugin(renderer)

  const optionFences = new Map<string, FenceRenderer>(
    Object.entries(rendererOptions.fences ?? {}).map(([key, value]) => [key.trim().toLowerCase(), value]),
  )
  const defaultFence = renderer.renderer.rules.fence
  renderer.renderer.rules.fence = (tokens, idx, options, env, self): string => {
    const token = tokens[idx]
    if (!token) return ''
    const info = token.info.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
    const line = token.attrGet(SOURCE_LINE_ATTRIBUTE)
    const marked = (html: string): string => line === null ? html : withAttribute(html, SOURCE_LINE_ATTRIBUTE, String(line))
    const customRender = optionFences.get(info) ?? registeredFenceRenderers.get(info)
    const rendered = customRender
      ? customRender(token.content, info, renderer)
      : info === 'event'
        ? renderEventCard(token.content, rendererOptions.dateTime)
        : renderBuiltInBlock(info, token.content, renderer)
    if (rendered) {
      const id = blockIdFrom(explicitFenceId(info, token.content))
      return marked(id ? withAttribute(rendered, BLOCK_ID_ATTRIBUTE, id) : rendered)
    }
    return marked(defaultFence ? defaultFence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options))
  }

  installWikiLinkRule(renderer)
  installRichSyntax(renderer, { dateTime: rendererOptions.dateTime })
  return renderer
}

const md: MarkdownIt = createMarkdownIt()

const lineCount = (text: string): number => text.split('\n').length

const markSourceLines = (tokens: ReadonlyArray<ReturnType<MarkdownIt['parse']>[number]>, offset: number): void => {
  for (const token of tokens) {
    if (token.map && token.nesting >= 0) token.attrSet(SOURCE_LINE_ATTRIBUTE, String(token.map[0] + offset))
  }
}

/**
 * Render Markdown to sanitized HTML and extract a configurable table of
 * contents in a single parse pass.
 */
const renderMarkdownWith = (renderer: MarkdownIt, content: string, sourceLines = false): RenderResult => {
  const frontmatter = parseMarkdownFrontmatter(content ?? '')
  const env: Record<string, unknown> = {}
  const tokens = renderer.parse(frontmatter.content, env)
  if (sourceLines) markSourceLines(tokens, lineCount(content) - lineCount(frontmatter.content))
  const toc: TocEntry[] = []
  const tocEnabled = frontmatter.toc !== false
  const tocDepth = frontmatter.tocDepth ?? 3

  if (tocEnabled) {
    for (let i = 0; i < tokens.length; i++) {
      const open = tokens[i]
      if (open && open.type === 'heading_open') {
        const level = headingLevel(open.tag)
        if (level >= 1 && level <= tocDepth) {
          const inline = tokens[i + 1]
          toc.push({
            id: String(open.attrGet('id') ?? ''),
            text: inline?.content ?? '',
            level,
          })
        }
      }
    }
  }

  const html = renderer.renderer.render(tokens, renderer.options, env)
  return { html, toc }
}

export const renderMarkdown = (content: string): RenderResult => renderMarkdownWith(md, content)

/** Extract internal page links for graph/backlinks features. */
export const extractPageLinks = (content: string): PageLink[] => extractPageLinksWith(md, content)

/** The blocks that a text offers to other places, and the references to such blocks in it. */
export const extractSyncedContent = (content: string): SyncedContent => readSyncedContent(md, content, fenceBodies)

/**
 * Whether a text offers a block to other places. What is written in one is shown
 * on the pages that refer to it, so such a page is published by Save alone and
 * never by the autosave of shared editing. It does not matter whether any page
 * refers to it yet: asking that would tell about pages that the writer may not see.
 */
export const offersSyncedBlocks = (content: string): boolean => extractSyncedContent(content).blocks.length > 0

/** The text with references to some pages naming others, as when pages are copied. */
export const remapSyncedReferences = (content: string, newPageOf: (page: string) => string | undefined): string =>
  remapSyncedPages(md, content, fenceBodies, newPageOf)

/**
 * The text with blocks written where they are referred to, for those that `markdownOf`
 * answers for and that `takes` has room for.
 */
export const writeOutSynced = (content: string, markdownOf: (use: SyncedUse) => string | null, takes?: (characters: number) => boolean): string =>
  writeOutSyncedReferences(md, content, fenceBodies, markdownOf, takes)

export const extractMentionedUserIds = (content: string): string[] => extractMentionedUserIdsWith(md, content)

/**
 * The words of rendered HTML. Where a block of another page stands there are no words:
 * what it says belongs to its source, and what is written there in its place is not the page's.
 */
const wordsOf = (html: string): string =>
  splitAtSyncedPlaces(html).text.join(' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Strip Markdown/HTML to plain text — used for search indexing & descriptions. */
export const toPlainText = (content: string): string => wordsOf(renderMarkdown(content).html)

export const createRenderer = (options: MarkdownRendererOptions = {}): MarkdownRenderer => {
  const renderer = createMarkdownIt(options)
  const render = (content: string): RenderResult => renderMarkdownWith(renderer, content, options.sourceLines)
  return {
    markdown: renderer,
    renderMarkdown: render,
    extractPageLinks: (content: string): PageLink[] => extractPageLinksWith(renderer, content),
    toPlainText: (content: string): string => wordsOf(render(content).html),
  }
}

/** Build a short plain-text summary (auto-description when none is provided). */
export const summarize = (content: string, maxLength = 200): string => {
  const text = toPlainText(content)
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength).replace(/\s+\S*$/, '') + '…'
}
