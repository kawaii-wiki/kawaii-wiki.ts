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
  /**
   * The target is nowhere but in the import, such as a picture inside a document. Where it does not come, there is
   * nothing to link to: the words of the link stay, and the link goes.
   */
  readonly onlyHere?: boolean
}

const ONLY_HERE = 'only-here'
const PLACEHOLDER = /kwref:([A-Za-z0-9_-]+)~/g
const WIKI_LINK = /\[\[(kwref:[A-Za-z0-9_-]+~)\|([^\]|]+)\]\]/g

/** A placeholder to use where a link address goes. It survives Markdown and HTML unchanged. */
export const migrationReference = ({ kind, externalId, fallback, suffix = '', onlyHere }: MigrationReference): string =>
  `kwref:${Buffer.from(JSON.stringify([kind, externalId, fallback, suffix, ...(onlyHere ? [ONLY_HERE] : [])])).toString('base64url')}~`

const parseReference = (encoded: string): MigrationReference | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString())
    if (!Array.isArray(value) || value.length < 4 || value.length > 5 || value.some((part) => typeof part !== 'string')) return null
    const [kind, externalId, fallback, suffix, flag] = value as [string, string, string, string, string?]
    return kind === 'page' || kind === 'asset' ? { kind, externalId, fallback, suffix, ...(flag === ONLY_HERE ? { onlyHere: true } : {}) } : null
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

// A link or a picture whose label has no bracket of its own, escaped ones aside.
const PLAIN_LINK = /!?\[((?:\\.|[^[\]\\\n]){0,500})\]\((kwref:[A-Za-z0-9_-]+~)\)/g

/** Takes out the links to what is only in the import and does not come. */
const withoutDeadLinks = (text: string, addressOf: (reference: MigrationReference) => string): string =>
  text.replace(PLAIN_LINK, (match, label: string, placeholder: string) => {
    const reference = referencesIn(placeholder)[0]
    if (!reference?.onlyHere) return match
    // What did not come is answered with the fallback.
    const address = addressOf(reference)
    return address === reference.fallback ? label : match.replace(placeholder, () => address)
  })

export const replaceReferences = (text: string, addressOf: (reference: MigrationReference) => string): string =>
  replacePlaceholders(withoutDeadLinks(text, addressOf).replace(WIKI_LINK, (_match, placeholder: string, label: string) => {
    const address = replacePlaceholders(placeholder, addressOf)
    // Without this, a page would not come back from an export exactly as it was.
    return address === label ? `[[${label}]]` : `[[${address}|${label}]]`
  }), addressOf)
