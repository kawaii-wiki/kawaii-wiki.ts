/**
 * Which addresses of a source may stand in a page: web and mail addresses. A
 * script, data or file address is left out, and so are credentials in one.
 */

const MAX_URL = 4_000
const ALLOWED = new Set(['http:', 'https:', 'mailto:'])
/** Would end or break a Markdown link. */
const UNSAFE_IN_LINK = /[\s()<>"'`\\|{}^[\]]/gu

const escaped = (char: string): string =>
  [...Buffer.from(char)].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')

export const inLink = (url: string): string => url.replace(UNSAFE_IN_LINK, escaped).replace(/kwref:/gi, 'kwref%3A')

/** The address as it may be linked, or null. A relative one is relative to `base`, and left out without it. */
export const safeUrl = (raw: string, base?: string): string | null => {
  // Browsers skip these characters, so `java\tscript:` is a script.
  const value = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!value || value.length > MAX_URL) return null
  const isAbsolute = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
  if (!URL.canParse(value, isAbsolute ? undefined : base)) return null
  const url = new URL(value, isAbsolute ? undefined : base)
  if (!ALLOWED.has(url.protocol)) return null
  url.username = ''
  url.password = ''
  return inLink(url.href)
}
