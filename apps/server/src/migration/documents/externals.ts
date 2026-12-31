/** How the pages and files of one document are named in the source. */
import { posix } from 'node:path'
import { migrationReference } from '../references.ts'

const OTHER_DOCUMENT = /\.(docx|docm|pdf)$/i

/** A fallback must not look like a reference itself. */
const harmless = (value: string): string => value.replace(/kwref:/gi, 'kwref\u2060:') || 'file'

export const documentId = (path: string): string => `doc:${path}`
export const chapterId = (path: string, key: string): string => (key ? `doc:${path}#${key}` : documentId(path))
export const fileId = (path: string, key: string): string => `doc:${path}!${key}`

export const addressesFor = (path: string) => ({
  fileAddress: (key: string): string =>
    migrationReference({ kind: 'asset', externalId: fileId(path, key), fallback: harmless(posix.basename(key)), onlyHere: true }),
  fileKey: (externalId: string): string | null => (externalId.startsWith(fileId(path, '')) ? externalId.slice(fileId(path, '').length) : null),
  chapterAddress: (key: string, title: string): string =>
    migrationReference({ kind: 'page', externalId: chapterId(path, key), fallback: harmless(title) }),
  /** A link to a file beside this one that is imported with it. */
  documentAddress: (href: string): string | null => {
    if (/^[a-z][a-z0-9+.-]*:|^[\\/#?]/i.test(href)) return null
    let decoded = href
    try {
      decoded = decodeURIComponent(href)
    } catch {
      // Not encoded: taken as it is.
    }
    const [file = ''] = decoded.replaceAll('\\', '/').split(/[#?]/)
    const target = posix.normalize(posix.join(posix.dirname(path), file))
    if (!OTHER_DOCUMENT.test(target) || target.startsWith('..')) return null
    return migrationReference({ kind: 'page', externalId: documentId(target), fallback: harmless(href) })
  },
})
