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

/**
 * A page renderer for reading what a page would link to and load, not for showing it. A text
 * of a few thousand characters can keep a formula being typeset or a code block being
 * coloured for many seconds, and neither writes a link or loads anything, so both are left out.
 */
const reading = (features?: { readonly math: boolean; readonly emoji: boolean }): ReturnType<typeof createRenderer> => {
  const renderer = createRenderer(features ? { features } : {})
  renderer.markdown.set({ highlight: () => '' })
  // Math is still parsed: it changes what is read as code or as a link.
  renderer.markdown.renderer.rules.math_inline = () => ''
  renderer.markdown.renderer.rules.math_block = () => ''
  return renderer
}

// The pages can be set to read math and emoji, and always make links of addresses. What a
// model wrote is checked with these as far apart as they can be set.
let made: ReturnType<typeof createRenderer>[] | null = null
// Made when first needed: most who load this module never do.
const pageRenderers = (): ReturnType<typeof createRenderer>[] =>
  (made ??= [reading(), reading({ math: true, emoji: true })])

// What can stand before a fence on its line, once the text is somewhere in a page:
// indentation, quote and list marks, and the labels of footnotes. Any kind of space, since
// a callout or a tab takes the blanks off its text before rendering it.
const BEFORE_FENCE = /(?:[\s>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])|\[\^[^\] ]+\]:)*/y
const FENCE_MARKER = /`{3,}|~{3,}/y

const languageOf = (info: string): string => info.trim().split(/[\s{]/)[0] ?? ''

// Boxes and tabs only arrange text of the page, and what stands in them is read line by line
// like the rest. One inside another is rendered once for each level, which takes seconds for
// thousands of them, so a text that opens very many is not given this leave.
const isBox = (language: string): boolean => ['callout', 'tabs'].includes(language.toLowerCase())
const MOST_BOXES = 100

/** The fence that this line could open, wherever it comes to stand. */
const openerOf = (line: string): { readonly info: string } | null => {
  BEFORE_FENCE.lastIndex = 0
  FENCE_MARKER.lastIndex = BEFORE_FENCE.exec(line)![0].length
  const marker = FENCE_MARKER.exec(line)?.[0]
  if (!marker) return null
  const info = line.slice(FENCE_MARKER.lastIndex)
  return marker.startsWith('`') && info.includes('`') ? null : { info }
}

interface Fence {
  readonly line: number
  readonly end: number
  readonly info: string
  /** What tells this block from another. */
  readonly block: string
}

/** The fences that a page renderer finds. */
const fencesOf = (markdown: string, renderer = pageRenderers()[0]!): Fence[] => {
  const tokens: ReturnType<MarkdownIt['parse']> = []
  renderer.markdown.block.parse(markdown, renderer.markdown, {}, tokens)
  return tokens.flatMap((token) => (token.type === 'fence' && token.map
    ? [{ line: token.map[0], end: token.map[1], info: token.info, block: `${token.info}\n${token.content}` }]
    : []))
}

/** The blocks that are drawn as more than their text, however the pages are set. */
const drawnBy = (markdown: string): Set<string> => {
  const [first, ...others] = pageRenderers().map((renderer) => new Set(fencesOf(markdown, renderer)
    .filter(({ info }) => !isPlainCodeFence(languageOf(info))).map(({ block }) => block)))
  return new Set([...first!].filter((block) => others.every((set) => set.has(block))))
}

/**
 * Turns every fence that could do more than show words into a text fence, unless the
 * source already has the very same block. Where the text will stand in a page is not known,
 * and the marks before it there can make a fence of what is none here, so every line that
 * could open one is changed, not only those that open one here.
 */
const calmBlocks = (output: string, source: string): string => {
  const drawn = drawnBy(source)
  const lines = output.split('\n')
  const openers = lines.map(openerOf)
  const boxes = openers.filter((opener) => opener && isBox(languageOf(opener.info))).length
  const onlyShowsWords = (language: string): boolean => isPlainCodeFence(language) || (boxes <= MOST_BOXES && isBox(language))
  const kept = new Set<number>()
  for (const { line, end, info, block } of fencesOf(output)) {
    const shows = onlyShowsWords(languageOf(info)) || drawn.has(block)
    if (!shows || !source.includes(lines.slice(line, end).join('\n'))) continue
    for (let index = line; index < end; index += 1) kept.add(index)
  }
  for (const [index, line] of lines.entries()) {
    const info = kept.has(index) ? undefined : openers[index]?.info
    if (info !== undefined && !onlyShowsWords(languageOf(info))) lines[index] = `${line.slice(0, line.length - info.length)}text`
  }
  // And whatever a renderer still draws, however it is written.
  for (const renderer of pageRenderers()) {
    for (const { line, info, block } of fencesOf(lines.join('\n'), renderer)) {
      if (onlyShowsWords(languageOf(info)) || drawn.has(block)) continue
      lines[line] = `${lines[line]!.slice(0, lines[line]!.length - info.length)}text`
    }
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
  readonly head?: { readonly address: string; readonly end: number }
  /** Where the "(" of the "](" before a link target is. */
  readonly opening?: number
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
    if (longer.length > address.length) {
      found.push({ address: longer, start: match.index, length: longer.length, head: { address, end: match.index + address.length } })
    }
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
      found.push({ address, start, length: address.length, ...(head === undefined ? {} : { head: { address: head, end: start + head.length } }) })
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
    if (ELSEWHERE.test(target.replace(/[\t\r\n]/g, ''))) found.push({ address: target, start, length: target.length, opening: start - 1 })
  }
  return found
}

// The escapes and entities that a link destination is read through, as in "https\://".
const ESCAPED = /\\[!-/:-@[-`{-~]|&(?:#x[0-9a-f]{1,8}|#\d{1,8}|[a-z][a-z0-9]{1,31});/gi

/** Addresses that only show once escapes and entities are read, placed where they are written. */
const escapedIn = (text: string): Found[] => {
  const { unescapeAll } = pageRenderers()[0]!.markdown.utils
  let plain = ''
  // Where each character of `plain` begins and ends in `text`.
  const from: number[] = []
  const to: number[] = []
  const take = (characters: string, at: number, end: number): void => {
    plain += characters
    for (let index = 0; index < characters.length; index += 1) {
      from.push(at)
      to.push(end)
    }
  }
  const takeAsWritten = (at: number, end: number): void => {
    for (let index = at; index < end; index += 1) take(text[index]!, index, index + 1)
  }
  let read = 0
  for (const match of text.matchAll(ESCAPED)) {
    takeAsWritten(read, match.index)
    read = match.index + match[0].length
    const characters = unescapeAll(match[0])
    if (characters === match[0]) takeAsWritten(match.index, read)
    else take(characters, match.index, read)
  }
  if (!plain) return []
  takeAsWritten(read, text.length)
  return [...targetsIn(plain), ...addressesIn(plain)].flatMap(({ address, start, length, head, opening }) => {
    const at = from[start]!
    const end = to[start + length - 1]!
    // Written as it reads: the other passes have judged it.
    if (text.slice(at, end) === plain.slice(start, start + length)) return []
    return [{
      address,
      start: at,
      length: end - at,
      ...(head ? { head: { address: head.address, end: to[head.end - 1]! } } : {}),
      ...(opening === undefined ? {} : { opening: from[opening]! }),
    }]
  }).sort((a, b) => a.start - b.start)
}

/** The address as words that nothing takes for one. */
const defused = (address: string): string =>
  address.replace(/&(?=#?[a-z0-9]+;)/gi, '＆').replace(/:/g, '[:]').replace(/\./g, '[.]').replace(/@/g, '[@]').replace(/[\\/]{2,}/g, '[/]')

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

/** Every address that the text holds, in all the ways it can be read. */
const writtenIn = (text: string): string[] => [...addressesIn(text), ...targetsIn(text), ...escapedIn(text)].map(({ address }) => address)

const calmAddresses = (output: string, known: ReadonlySet<string>): ConfinedMarkdown => {
  const removed = new Set<string>()
  let text = output
  for (const find of [targetsIn, addressesIn, escapedIn]) {
    const added: Found[] = []
    const spaces = new Set<number>()
    let named = 0
    for (const place of find(text)) {
      const { address, start, length, head, opening } = place
      if (known.has(address)) continue
      // An address the source has, given a tail: a space ends it where the source did.
      if (head && known.has(head.address)) {
        spaces.add(head.end)
        continue
      }
      added.push(place)
      // A link or image that lost its target is also taken apart, at the "(" of its "](", or it
      // would stay one that leads to nowhere on the wiki itself, such as a broken picture.
      if (opening !== undefined) spaces.add(opening)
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

const decodeEntities = (value: string): string =>
  value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** The HTML of pages that show these, however they are set. */
const shown = (documents: readonly string[]): string =>
  pageRenderers().flatMap((renderer) => documents.map((document) => renderer.renderMarkdown(document).html)).join('')

/** Every address that such a page would open or load. */
const liveAddresses = (html: string): Set<string> => {
  const live = new Set<string>()
  for (const [tag] of html.matchAll(/<[a-z][^>]*>/gi)) {
    for (const [, name, raw] of tag.matchAll(/\s([a-z][\w:-]*)="([^"]*)"/gi)) {
      // As a browser reads an address: without tabs and line breaks, and without blanks before it.
      const value = slashed(decodeEntities(raw!)).replace(/[\t\r\n]/g, '').replace(/^[\u0000-\u0020]+/, '')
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

/** The labels that the text defines, each of them used. */
const usesOfLabels = (markdown: string): string =>
  [...new Set([...markdown.matchAll(/\[((?:\\.|[^[\]\\]){1,999})\]:/g)].map(([, label]) => `[${label}]`))].join(' ')

/**
 * The text as pages may read it: by itself, and further down a page, where it is not taken
 * for frontmatter and where the page uses the labels of its links and footnotes.
 */
const readings = (markdown: string): string[] => [markdown, `.\n\n${markdown}\n\n${usesOfLabels(markdown)}`]

// What a link is written as when the page renders it, for one that has nothing to encode.
const AS_WRITTEN = /^[\w\-.~:/?#@!$&'()*+,;=]*$/

/**
 * The addresses that a page has and may keep: those it shows, and what the ones `written`
 * in it lead to, as a page writes that. One in code is also known where it is written out.
 */
const addressesOf = (html: string, written: ReadonlySet<string>): Set<string> => {
  const { normalizeLink } = pageRenderers()[0]!.markdown
  const known = liveAddresses(html)
  for (const address of written) {
    for (const one of address.includes('@') ? [address, `mailto:${address}`] : [address]) {
      known.add(slashed(AS_WRITTEN.test(one) ? one : normalizeLink(one)))
    }
    known.add(slashed(address))
  }
  return known
}

// What a page fetches or draws that its HTML holds no address of: what a diagram is drawn from,
// which can name pictures elsewhere, the channel whose videos are listed, and the block of
// another page that is shown.
const DIAGRAM = /<pre\b[^>]*\bwiki-mermaid\b[^>]*><code>([\s\S]*?)<\/code>/g
const CHANNEL = /\bdata-channel-id="([^"]*)"/g
const SYNCED = /\bdata-kw-synced-page="([^"]*)" data-kw-synced-block="([^"]*)"/g
// Lists and tables that are filled in when the page is read, with what the reader may see.
const WIDGET = /\sdata-wiki-(base|pages|recent|popular)(?![\w-])[^>]*>/g

// The links that an event card makes out of its own words, to put the event in a calendar.
const CALENDAR_LINKS = /(<div class="wiki-event-actions">\s*)<a href="https:\/\/calendar\.google\.com\/[^>]*>[^<]*<\/a>\s*<a href="data:text\/calendar[^>]*>[^<]*<\/a>/g

/** Each such thing in the HTML, with the name of the block that makes it. */
const fetchedBy = (html: string): Map<string, string> => new Map([
  ...[...html.matchAll(DIAGRAM)].map(([, drawing]) => [`mermaid ${drawing}`, '```mermaid'] as const),
  ...[...html.matchAll(CHANNEL)].map(([, channel]) => [`channel ${channel}`, '```youtube-latest'] as const),
  ...[...html.matchAll(SYNCED)].map(([, page, block]) => [`synced ${page} ${block}`, '```synced'] as const),
  ...[...html.matchAll(WIDGET)].map(([widget, kind]) => [widget, `\`\`\`${kind}`] as const),
])

/**
 * What a changed page would open, load or draw that the page before did not, and that was not
 * written in `asked`. This reads the page as it will be, so the editor can tell what a
 * suggestion does where it is put.
 */
export const addedByChange = (
  before: string, after: string, asked = '',
  /** The HTML of another way the page is shown, such as an editor that draws it while it is written. */
  alsoShown: (markdown: string) => string = () => '',
): string[] => {
  const was = shown(readings(before)) + alsoShown(before)
  const known = addressesOf(was, new Set(writtenIn(`${before}\n\n${asked}`)))
  const had = fetchedBy(was)
  const will = shown([after]).replace(CALENDAR_LINKS, '$1') + alsoShown(after)
  return [...new Set([
    ...[...liveAddresses(will)].filter((address) => !known.has(address)),
    ...[...fetchedBy(will)].flatMap(([thing, block]) => (had.has(thing) ? [] : [block])),
  ])]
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
export const confineAiMarkdown = (output: string, given: string): ConfinedMarkdown => {
  const source = given.replace(/\r\n?/g, '\n')
  // A browser drops tabs from an address.
  const plain = output.replace(/\r\n?/g, '\n').replace(/(?<=\S)\t+(?=\S)/g, ' ')
  const written = new Set(writtenIn(source))
  const calmed = calmAddresses(calmMentions(calmBlocks(plain, source), source), written)
  const was = shown(readings(source))
  const known = addressesOf(was, written)
  const had = fetchedBy(was)
  // Read as the pages read it, also after the source, whose labels and marks it can lean on.
  // And nothing may be drawn or listed from elsewhere that the source did not draw or list.
  const isQuiet = (markdown: string): boolean => {
    const is = shown(readings(markdown))
    const after = shown([`${source}\n\n${markdown}\n\n${usesOfLabels(markdown)}`])
    return [...liveAddresses(is + after)].every((address) => known.has(address))
      && [...fetchedBy(is).keys()].every((thing) => had.has(thing))
  }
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
