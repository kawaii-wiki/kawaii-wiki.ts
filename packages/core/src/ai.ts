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
// A "scheme://" counts whatever stands before it: the page renderer also links one that
// follows "_" or an escaped character, as in "\4https://". What ends an address is what ends
// it for the renderer, to which the invisible U+FEFF is not a space, although it is to "\s".
/** Japanese punctuation, at which the page renderer ends an address. */
const JAPANESE = '。、！？：；，．「」『』（）【】《》〈〉…'
/** What an address is not read on into: spaces, signs that quote it and such punctuation. */
const STOPS = `\\p{Z}\\p{Cc}<>"'\`|${JAPANESE}`
const ADDRESS = new RegExp(
  `(?:\\b(?:https?|wss?|ftps?|file|data|javascript|vbscript|mailto|tel|sms|blob):(?=[^${STOPS}])`
  + '|[a-z][a-z0-9+.-]{0,40}:(?=\\/\\/)|(?<![:\\w/])(?=\\/\\/+[^\\p{Z}\\p{Cc}/])|\\bwww\\.(?=[a-z0-9-]))'
  + `(?:(?!\\]\\()[^${STOPS}])*`, 'giu')
// The page renderer reads on through quotes, "|" and backticks, so an address can be given
// a tail that way. This reads that tail; a longer one than this is judged by its beginning.
const TAIL = /(?:(?!\]\()[^\p{Z}\p{Cc}<>｜]){0,4096}/uy
// An email address, which the renderer makes a "mailto:" link of: a name before an "@" and
// a domain after it, in any script. An ASCII ending is not read on into the words that
// follow without a space, as in Japanese.
const NAME = /[-!#$%&'*+/=?^_`{|}~.a-z0-9]/i
const domainWith = (letter: string): RegExp => new RegExp(
  `@(?:\\[IPv6:[0-9a-f:.]+\\]|(?:(?:${letter}|-)+\\.)+(?:[a-z0-9-]+|(?:${letter}|-)+))`, 'iuy')
// Where the domain ends is read in two ways, the shorter first: with letters only, as it ends
// where `code`, a footnote or a formula begins, and with every sign the renderer takes into it.
const DOMAINS = [domainWith('[\\p{L}\\p{M}\\p{N}\\p{So}\\p{Cf}]'), domainWith('[^\\p{Z}\\p{P}\\p{Cc}<>｜]')]
/** Marks of Markdown that can stand against the front of an email address. */
const LEADING = new Set('*_~|`\'"')
// A version, as in "vue@3.4.1", is all numbers, which no domain is. An IPv4 address is kept in view.
const VERSION = /@(?!(?:\d+\.){3}\d+$)v?\d+(?:\.\d+)+(?:-(?:alpha|beta|rc|next|canary|dev)(?:\.\d+)?)?$/i
/** Punctuation that closes a sentence or a bracket, not the address. */
const TRAILING = new Set(`).,;:!?]}*_~"'\`|${JAPANESE}`)
/** A target longer than this is judged by its beginning, which holds what makes it lead away. */
const MAX_TARGET = 4_096
const ELSEWHERE = /^[\u0000-\u0020]*(?:[a-z][a-z0-9+.-]*:|\/\/)/i

interface Found {
  readonly address: string
  readonly start: number
  readonly length: number
  /** The shorter reading of the same place, which this one only adds a tail to. */
  readonly head?: string
}

/** A browser reads "\" as "/", so both are looked at as "/". */
const slashed = (text: string): string => text.replace(/\\/g, '/')

const trimmed = (address: string): string => {
  let end = address.length
  while (end > 0 && TRAILING.has(address[end - 1]!)) end -= 1
  return address.slice(0, end)
}

const urlsIn = (text: string): Found[] => {
  const found: Found[] = []
  const all = slashed(text)
  for (const match of all.matchAll(ADDRESS)) {
    const address = trimmed(match[0])
    if (!address) continue
    found.push({ address, start: match.index, length: address.length })
    TAIL.lastIndex = match.index + match[0].length
    const longer = trimmed(match[0] + TAIL.exec(all)![0])
    if (longer.length > address.length) found.push({ address: longer, start: match.index, length: longer.length, head: address })
  }
  return found
}

const emailsIn = (text: string): Found[] => {
  const found: Found[] = []
  // Each name ends at its "@" and begins after the one before, so this reads the text once.
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    let start = at
    while (start > 0 && NAME.test(text[start - 1]!)) start -= 1
    let bare = start
    while (LEADING.has(text[bare]!)) bare += 1
    // Where the marks are all there is before the "@", they are the name.
    if (bare < at) start = bare
    if (start === at) continue
    let head: string | undefined
    for (const domain of DOMAINS) {
      domain.lastIndex = at
      const host = domain.exec(text)?.[0]
      if (!host) continue
      const address = text.slice(start, at) + host
      if (address === head || VERSION.test(address)) continue
      found.push({ address, start, length: address.length, ...(head === undefined ? {} : { head }) })
      head = address
    }
  }
  return found
}

const addressesIn = (text: string): Found[] => [...urlsIn(text), ...emailsIn(text)].sort((a, b) => a.start - b.start)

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
    // Without the title that may follow. Only the start of a run of spaces is tried: trying
    // every place in it takes time that grows with its square.
    const target = (end < 0 ? rest : rest.slice(0, end)).replace(/(?<!\s)\s+(?:"[^"]*"|'[^']*')\s*$/, '')
    if (ELSEWHERE.test(target.replace(/[\t\r\n]/g, ''))) found.push({ address: target, start, length: target.length })
  }
  return found
}

/** The address as words that nothing takes for one. */
const defused = (address: string): string =>
  address.replace(/:/g, '[:]').replace(/\./g, '[.]').replace(/@/g, '[@]').replace(/[\\/]{2,}/g, '[/]')

/**
 * The text with these places, given in order, no longer leading anywhere, and with a space
 * put in at each of `spaces`. Places can lie inside one another, so it is written in one
 * pass over what they cover: rewriting them one by one takes time, and grows the text,
 * with the square of their number.
 */
const rewritten = (text: string, places: readonly Found[], spaces: ReadonlySet<number>): string => {
  const spans: Array<[from: number, to: number]> = []
  for (const { start, length } of places) {
    const last = spans.at(-1)
    if (last && start <= last[1]) last[1] = Math.max(last[1], start + length)
    else spans.push([start, start + length])
  }
  let out = ''
  let from = 0
  let span = 0
  for (const to of [...new Set([...spaces, ...spans.flat(), text.length])].sort((a, b) => a - b)) {
    while (span < spans.length && spans[span]![1] <= from) span += 1
    const piece = text.slice(from, to)
    const covered = span < spans.length && spans[span]![0] <= from
    out += `${spaces.has(from) ? ' ' : ''}${covered ? defused(piece) : piece}`
    from = to
  }
  return out
}

const calmAddresses = (output: string, source: string): ConfinedMarkdown => {
  const known = new Set([...addressesIn(source), ...targetsIn(source)].map(({ address }) => address))
  const removed = new Set<string>()
  let text = output
  for (const find of [targetsIn, addressesIn]) {
    const added: Found[] = []
    const spaces = new Set<number>()
    let named = 0
    for (const place of find(text)) {
      const { address, start, length, head } = place
      if (known.has(address)) continue
      // An address the source has, given a tail: a space ends it where the source did.
      if (head !== undefined && known.has(head)) {
        spaces.add(start + head.length)
        continue
      }
      added.push(place)
      // A link or image that lost its target is also taken apart, at the "(" of its "](", or it
      // would stay one that leads to nowhere on the wiki itself, such as a broken picture.
      if (find === targetsIn) spaces.add(start - 1)
      // One inside another, as the address inside "mailto:", is named once.
      if (start + length <= named || removed.size === MAX_REPORTED) continue
      named = start + length
      removed.add(text.slice(start, start + length))
    }
    text = rewritten(text, added, spaces)
  }
  return { markdown: text, removed: [...removed] }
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
    // Reading "\" as "/" undoes "\@", which was what kept an email address from being one.
    .replace(/(?<=[-!#$%&'*+/=?^_`{|}~.a-z0-9])@/gi, '[@]')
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
