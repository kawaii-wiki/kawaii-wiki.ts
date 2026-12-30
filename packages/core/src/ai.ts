/**
 * What the AI features share between the server and the browser, and how the
 * text a model wrote is kept from doing anything.
 *
 * A model reads pages that many people wrote, so whatever it writes has to be
 * taken as written by any of them. Two things follow: an answer is shown with a
 * renderer that can only link to the pages the server cited, and a suggestion
 * for a page loses every address that the text it was made from did not have.
 */
import MarkdownItFactory, { type MarkdownIt } from 'markdown-it'
import { createRenderer, isPlainCodeFence } from './markdown.ts'
import type { SpaceAiPolicy } from './spaces.ts'

export const AI_ASSIST_ACTIONS = ['rewrite', 'summarize', 'translate', 'continue', 'custom'] as const
export type AiAssistAction = (typeof AI_ASSIST_ACTIONS)[number]

export const AI_PROVIDER_KINDS = ['openai', 'gemini', 'ollama'] as const
export type AiProviderKind = (typeof AI_PROVIDER_KINDS)[number]

/** Where text goes: a server on this network, or a service outside it. */
export type AiLocality = 'local' | 'cloud'

export const AI_QUESTION_MAX_CHARS = 2_000
export const AI_INSTRUCTION_MAX_CHARS = 1_000
export const AI_LANGUAGE_MAX_CHARS = 40

/** Whether the text of a space with this policy may go to a provider there. */
export const spaceAllowsAi = (policy: SpaceAiPolicy, locality: AiLocality): boolean =>
  policy === 'any' || (policy === 'local' && locality === 'local')

export interface ConfinedMarkdown {
  readonly markdown: string
  /** Addresses that the model added and that no longer lead anywhere. */
  readonly removed: readonly string[]
}

const MAX_REPORTED = 20

// A line that opens or closes a fence, also inside a quote or a list.
const FENCE = /^([ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*)(`{3,}|~{3,})[ \t]*([^\n]*)$/

const closesFence = (line: string, marker: string): boolean =>
  new RegExp(`^[ \\t>]*\\${marker[0]}{${marker.length},}[ \\t]*$`).test(line)

/**
 * Turns every fence that could do more than show its text into a text fence,
 * unless the source already has the very same block.
 */
const calmBlocks = (output: string, source: string): string => {
  const lines = output.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const [, prefix, marker, info] = FENCE.exec(lines[index]!) ?? []
    if (marker === undefined || (marker.startsWith('`') && info!.includes('`'))) continue
    let end = index + 1
    while (end < lines.length && !closesFence(lines[end]!, marker)) end += 1
    const language = info!.trim().split(/[\s{]/)[0] ?? ''
    if (!isPlainCodeFence(language) && !source.includes(lines.slice(index, end + 1).join('\n'))) {
      lines[index] = `${prefix}${marker}text`
    }
    index = end
  }
  return lines.join('\n')
}

// A scheme, "//host" and "www." are what an editor or a browser takes for an address elsewhere.
// The length of a scheme is bounded, so that long runs of "a.a.a" are not read over and over.
const ADDRESS = /(?:\b(?:https?|wss?|ftps?|file|data|javascript|vbscript|mailto|tel|sms|blob):(?=[^\s<>"'`|])|\b[a-z][a-z0-9+.-]{0,40}:(?=\/\/)|(?<![:\w/])(?=\/\/+[^\s/])|\bwww\.(?=[a-z0-9-]))(?:(?!\]\()[^\s<>"'`|])*/gi
/** Punctuation that closes a sentence or a bracket, not the address. */
const TRAILING = new Set(').,;:!?]}*_~')
/** A target longer than this is judged by its beginning, which holds what makes it lead away. */
const MAX_TARGET = 4_096
const ELSEWHERE = /^[\u0000-\u0020]*(?:[a-z][a-z0-9+.-]*:|\/\/)/i

interface Found {
  readonly address: string
  readonly start: number
  readonly length: number
}

/** A browser reads "\" as "/", so both are looked at as "/". */
const slashed = (text: string): string => text.replace(/\\/g, '/')

const addressesIn = (text: string): Found[] => {
  const found: Found[] = []
  for (const match of slashed(text).matchAll(ADDRESS)) {
    let end = match[0].length
    while (end > 0 && TRAILING.has(match[0][end - 1]!)) end -= 1
    const address = match[0].slice(0, end)
    if (address) found.push({ address, start: match.index, length: address.length })
  }
  return found
}

/**
 * The targets of `](…)`, read as widely as the loosest reader here reads them:
 * the visual editor takes everything up to the closing bracket, spaces too.
 */
const targetsIn = (text: string): Found[] => {
  const found: Found[] = []
  const all = slashed(text)
  for (const match of all.matchAll(/\]\(/g)) {
    const start = match.index + 2
    const rest = all.slice(start, start + MAX_TARGET)
    const end = rest.indexOf(')')
    const target = (end < 0 ? rest : rest.slice(0, end)).replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '')
    if (ELSEWHERE.test(target.replace(/[\t\r\n]/g, ''))) found.push({ address: target, start, length: target.length })
  }
  return found
}

/** The address as words that nothing takes for one. */
const defused = (address: string): string =>
  address.replace(/:/g, '[:]').replace(/\./g, '[.]').replace(/[\\/]{2,}/g, '[/]')

const calmAddresses = (output: string, source: string): ConfinedMarkdown => {
  const known = new Set([...addressesIn(source), ...targetsIn(source)].map(({ address }) => address))
  const removed = new Set<string>()
  let text = output
  for (const find of [targetsIn, addressesIn]) {
    // From the end, so that the places that are still to be changed stay where they are.
    for (const { address, start, length } of find(text).reverse()) {
      if (known.has(address)) continue
      const written = text.slice(start, start + length)
      removed.add(written)
      // A link or image that lost its target is also taken apart, or it would stay one that
      // leads to nowhere on the wiki itself, such as a broken picture.
      const before = find === targetsIn ? `${text.slice(0, start - 2)}] (` : text.slice(0, start)
      text = before + defused(written) + text.slice(start + length)
    }
  }
  return { markdown: text, removed: [...removed].slice(0, MAX_REPORTED) }
}

// A mention tells the person when the page is saved. A model does not get to do that.
const MENTION = /\[(@(?:[^[\]\\\n]|\\.)*)\]\(\/_u\/[^)\s]*\)/g

const calmMentions = (output: string, source: string): string =>
  output.replace(MENTION, (mention: string, label: string) => (source.includes(mention) ? mention : label))

const checker = createRenderer()
checker.markdown.set({ linkify: false })

const decodeEntities = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** Every address that the rendered Markdown would open or load. */
const liveAddresses = (markdown: string): Set<string> => {
  const live = new Set<string>()
  for (const [tag] of checker.renderMarkdown(markdown).html.matchAll(/<[a-z][^>]*>/gi)) {
    for (const [, name, raw] of tag.matchAll(/\s([a-z][\w:-]*)="([^"]*)"/gi)) {
      const value = slashed(decodeEntities(raw!))
      const isAddress = /^(?:href|src|srcset|poster|action|formaction|xlink:href)$/i.test(name!)
        ? ELSEWHERE.test(value) || value.startsWith('/_u/')
        : name!.startsWith('data-')
          ? value.includes('://') || value.startsWith('//')
          : name === 'style' && /url\(|\/\//i.test(value)
      if (isAddress) live.add(value)
    }
  }
  return live
}

/** Breaks every construct that could be a link, for text that stayed live after all. */
const flattened = (text: string): string =>
  slashed(text)
    .replace(/&/g, '＆')
    .replace(/</g, '‹')
    .replace(/\]\s*\(/g, '] (')
    .replace(/\]\s*:/g, '] :')
    .replace(/:(?=\S)/g, ': ')
    .replace(/\/{2,}/g, '/ /')

/**
 * The text a model suggested for a page, without anything that acts: no address
 * the source did not have, no new embed or diagram, and no new mention.
 */
export const confineAiMarkdown = (output: string, source: string): ConfinedMarkdown => {
  // A browser drops tabs from an address.
  const plain = output.replace(/\r\n?/g, '\n').replace(/(?<=\S)\t+(?=\S)/g, ' ')
  const calmed = calmAddresses(calmMentions(calmBlocks(plain, source), source), source)
  const known = liveAddresses(source)
  const isQuiet = (markdown: string): boolean => [...liveAddresses(markdown)].every((address) => known.has(address))
  if (isQuiet(calmed.markdown)) return calmed
  const flat = flattened(calmed.markdown)
  return { markdown: isQuiet(flat) ? flat : '', removed: calmed.removed }
}

export interface AiCitationLink {
  readonly href: string
  readonly title: string
}

const answers: MarkdownIt = new MarkdownItFactory({ html: false, linkify: false, typographer: false, breaks: true })
answers.disable(['link', 'image', 'autolink', 'reference', 'html_inline', 'html_block'], true)
answers.core.ruler.push('ai_citations', (state) => {
  const citations = (state.env as { citations?: ReadonlyMap<number, AiCitationLink> }).citations
  if (!citations?.size) return
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue
    block.children = block.children.flatMap((child) => {
      if (child.type !== 'text') return [child]
      return child.content.split(/(\[\d{1,3}\])/).filter(Boolean).flatMap((part) => {
        const number = /^\[(\d{1,3})\]$/.exec(part)?.[1]
        const citation = number ? citations.get(Number(number)) : undefined
        const text = new state.Token('text', '', 0)
        text.content = part
        if (!citation) return [text]
        const open = new state.Token('link_open', 'a', 1)
        open.attrSet('href', citation.href)
        open.attrSet('title', citation.title)
        open.attrSet('class', 'ai-citation')
        return [open, text, new state.Token('link_close', 'a', -1)]
      })
    })
  }
})

/**
 * HTML for an answer. It can emphasise, list and show code, but it cannot load
 * anything, and its only links are the citations that are handed in.
 */
export const renderAiAnswer = (answer: string, citations: ReadonlyMap<number, AiCitationLink> = new Map()): string =>
  answers.render(answer, { citations })
