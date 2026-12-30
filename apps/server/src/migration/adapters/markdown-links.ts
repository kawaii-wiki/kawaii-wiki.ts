/** Finds the links in Markdown that lead to other files of the same archive. */

/** Text for the address, or null to leave the link as it is. */
export type LinkResolver = (address: string, form: 'link' | 'wiki') => string | null

const FENCE = /^ {0,3}(`{3,}|~{3,})/
/** Nothing in here looks further than the next bracket or quote, so that no text takes long. In this order: code, wiki link, the address of a link or an image, a reference definition, an HTML attribute. */
const LINKS = new RegExp([
  /(?<!`)(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)/,
  /\[\[(?<wiki>[^[\]|\n]+)(?:\|(?<label>[^[\]\n]+))?\]\]/,
  /\]\(\s*(?<inline><[^<>\n]*>|(?:[^()\s<]|\([^()\s]*\))+)(?<title>(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?)\s*\)/,
  /(?<=^ {0,3})\[(?<name>[^\]\n]+)\]:[ \t]*(?<definition><[^<>\n]*>|\S+)/,
  /\b(?<attribute>src|href)=(?<quote>["'])(?<value>[^"'\n]*)\k<quote>/,
].map(({ source }) => source).join('|'), 'gm')

const splitCode = (text: string): Array<{ text: string; isCode: boolean }> => {
  const parts: Array<{ text: string; isCode: boolean }> = []
  let fence: string | null = null
  for (const line of text.split(/(?<=\n)/)) {
    const mark = FENCE.exec(line)?.[1] ?? null
    const isCode = fence !== null || mark !== null
    if (fence === null) fence = mark
    else if (mark?.startsWith(fence) && !line.slice(line.indexOf(mark) + mark.length).trim()) fence = null
    const last = parts.at(-1)
    if (last?.isCode === isCode) last.text += line
    else parts.push({ text: line, isCode })
  }
  return parts
}

const bare = (address: string): string => (address.startsWith('<') ? address.slice(1, -1) : address)

const rewriteText = (text: string, resolve: LinkResolver): string =>
  text.replace(LINKS, (match: string, ...rest: unknown[]) => {
    const { wiki, label, inline, title, name, definition, attribute, quote, value } = rest.at(-1) as Record<string, string | undefined>
    if (wiki !== undefined) {
      const address = resolve(wiki.trim(), 'wiki')
      return address === null ? match : `[[${address}|${(label ?? wiki).trim()}]]`
    }
    const written = inline ?? definition ?? value
    const address = written === undefined ? null : resolve(bare(written), 'link')
    if (address === null) return match
    if (inline !== undefined) return `](${address}${title ?? ''})`
    return definition === undefined ? `${attribute}=${quote}${address}${quote}` : `[${name}]: ${address}`
  })

/** Code keeps its text. */
export const rewriteLinks = (markdown: string, resolve: LinkResolver): string =>
  splitCode(markdown).map(({ text, isCode }) => (isCode ? text : rewriteText(text, resolve))).join('')

export interface LocalAddress {
  /** Decoded, without what follows. */
  readonly path: string
  /** `?` and `#` with everything after it. */
  readonly suffix: string
}

/** Null for an address outside of the archive, or for a place in the same page. */
export const localAddress = (address: string): LocalAddress | null => {
  if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\?)/i.test(address)) return null
  const end = address.search(/[?#]/)
  const path = end < 0 ? address : address.slice(0, end)
  try {
    return path ? { path: decodeURIComponent(path), suffix: address.slice(path.length) } : null
  } catch {
    return { path, suffix: address.slice(path.length) }
  }
}

/** `../a.md` seen from the folder `x/y` is `x/a.md`. Null when it leads out of the archive. */
export const resolvePath = (folder: string, path: string): string | null => {
  const parts = path.startsWith('/') ? [] : folder.split('/').filter(Boolean)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}
