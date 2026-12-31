/**
 * Links between things in a source. An adapter does not know which address a
 * page or a file gets, so it writes a placeholder with the id in the source.
 * The platform replaces it once all addresses are known, also for things that
 * an earlier job brought.
 */
export interface MigrationReference {
  readonly kind: 'page' | 'asset'
  readonly externalId: string
  /** What to write when the target did not come: usually the link as it was in the source. */
  readonly fallback: string
  /** Added to the address, such as `#heading`. */
  readonly suffix?: string
}

const PLACEHOLDER = /kwref:([A-Za-z0-9_-]+)~/g
const WIKI_LINK = /\[\[(kwref:[A-Za-z0-9_-]+~)\|([^\]|]+)\]\]/g

/** A placeholder to use where a link address goes. It survives Markdown and HTML unchanged. */
export const migrationReference = ({ kind, externalId, fallback, suffix = '' }: MigrationReference): string =>
  `kwref:${Buffer.from(JSON.stringify([kind, externalId, fallback, suffix])).toString('base64url')}~`

const parseReference = (encoded: string): MigrationReference | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString())
    if (!Array.isArray(value) || value.length !== 4 || value.some((part) => typeof part !== 'string')) return null
    const [kind, externalId, fallback, suffix] = value as [string, string, string, string]
    return kind === 'page' || kind === 'asset' ? { kind, externalId, fallback, suffix } : null
  } catch {
    return null
  }
}

export const referencesIn = (text: string): MigrationReference[] =>
  [...text.matchAll(PLACEHOLDER)].flatMap((match) => parseReference(match[1] ?? '') ?? [])

const ANCHORED = /kwref:([A-Za-z0-9_-]+)~#([^\s)\]|"'<>]+)/g

// The length of a label is bounded, so that a long line of open brackets does not take for ever.
const MARKDOWN_LINK = /\[([^\]\n]{0,500})\]\(\s*(kwref:[A-Za-z0-9_-]+~)[^)]*\)/g

/**
 * The words of the link to each thing that a text links to, by `kind:externalId`, read once for all of them. Not by
 * address: several files of one page can go by the address of that page. Of several links to one thing, the first.
 */
export const linkWordsOf = (text: string): ReadonlyMap<string, string> => {
  const words = new Map<string, string>()
  for (const [, label = '', placeholder = ''] of text.matchAll(MARKDOWN_LINK)) {
    const found = referencesIn(placeholder)[0]
    const key = found && `${found.kind}:${found.externalId}`
    if (key && !words.has(key)) words.set(key, label.trim())
  }
  return words
}

/** Links to a section: the reference, and the anchor that stands after it in the text. */
export const anchoredReferencesIn = (text: string): Array<MigrationReference & { readonly anchor: string }> =>
  [...text.matchAll(ANCHORED)].flatMap(([, encoded = '', anchor = '']) => {
    const reference = parseReference(encoded)
    return reference ? [{ ...reference, anchor }] : []
  })

/** Text that only looks like a placeholder stays as it is. */
const replacePlaceholders = (text: string, addressOf: (reference: MigrationReference) => string): string =>
  text.replace(PLACEHOLDER, (match, encoded: string) => {
    const reference = parseReference(encoded)
    return reference ? addressOf(reference) : match
  })

export const replaceReferences = (text: string, addressOf: (reference: MigrationReference) => string): string =>
  replacePlaceholders(text.replace(WIKI_LINK, (_match, placeholder: string, label: string) => {
    const address = replacePlaceholders(placeholder, addressOf)
    // Without this, a page would not come back from an export exactly as it was.
    return address === label ? `[[${label}]]` : `[[${address}|${label}]]`
  }), addressOf)
