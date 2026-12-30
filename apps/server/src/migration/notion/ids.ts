/** Ids of Notion, as they stand in answers of the API, in addresses and in the file names of an export. */

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
const AT_END = /(?:^|[\s-])([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
/** Where Notion serves pages. */
const HOSTS = /^(?:(?:www\.|app\.)?notion\.(?:so|com)|[a-z0-9-]+\.notion\.site)$/i
const HOME = 'https://www.notion.so'

/** An id as 32 lower-case hex digits, however it was written, or null. */
export const notionId = (value: unknown): string | null =>
  typeof value === 'string' && UUID.test(value) ? value.replaceAll('-', '').toLowerCase() : null

/** The id after the title at the end of a file name or of the path of an address. */
export const idAtEnd = (text: string): string | null => notionId(AT_END.exec(text)?.[1])

/**
 * What a page or a database is called in the job, whichever way it was read. A
 * link names only the id, so both share one form.
 */
export const externalIdOf = (id: string): string => `notion:${id}`

/** The address of a page in Notion, without its title. */
export const notionAddress = (id: string, block?: string): string => `${HOME}/${id}${block ? `#${block}` : ''}`

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** The page, and the block in it, that an address of Notion names, or null for any other address. */
export const notionLink = (address: string): { readonly id: string; readonly block?: string } | null => {
  const base = address.startsWith('/') && !address.startsWith('//') ? HOME : undefined
  if (!URL.canParse(address, base)) return null
  const url = new URL(address, base)
  if (!/^https?:$/.test(url.protocol) || !HOSTS.test(url.hostname)) return null
  // A page that is open beside a database is named in `p`.
  const id = notionId(url.searchParams.get('p')) ?? idAtEnd(decoded(url.pathname.split('/').filter(Boolean).at(-1) ?? ''))
  if (!id) return null
  const block = notionId(url.hash.slice(1))
  return { id, ...(block && block !== id ? { block } : {}) }
}

/** The address of a file without what signs it for a short time, to name it in a report and in the wiki. */
export const unsigned = (address: string): string | undefined => {
  if (!URL.canParse(address)) return undefined
  const url = new URL(address)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  return `${url.origin}${url.pathname}`
}
