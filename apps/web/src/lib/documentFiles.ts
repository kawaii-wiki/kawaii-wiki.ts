/** The Word and PDF files that somebody chose for an import job. */
import { storedZip } from '@kawaii-wiki/core'
import { t } from '@/lib/i18n'

/**
 * What the file chooser offers. A .doc cannot be read, and is offered so that
 * the job says so: hidden, it would stay behind without a word. Anything that is
 * dropped is sent too.
 */
export const DOCUMENT_TYPES = '.docx,.docm,.pdf,.doc,.zip'

const stem = (name: string): string => name.replace(/\.(docx|docm|pdf|zip)$/i, '')

/** What a job of these files is called where nobody names it. */
export const documentsName = (files: readonly File[]): string => {
  // By a file that becomes a page, where there is one.
  const readable = files.filter(({ name }) => /\.(docx|docm|pdf)$/i.test(name))
  const [first] = (readable.length ? readable : files).map(({ name }) => stem(name)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (first === undefined) return ''
  return files.length === 1 ? first : t('migrationDocumentsName', { name: first, count: files.length - 1 })
}

/**
 * The one file that is sent for them: a single ZIP as it is, anything else
 * packed. The same files give the same bytes, so a cut-off upload can go on.
 * Throws a sentence for the person when they cannot be sent.
 */
export const documentsArchive = async (files: readonly File[]): Promise<File> => {
  const [first] = files
  if (files.length === 1 && first && /\.zip$/i.test(first.name)) return first
  let packed: Blob | null
  try {
    packed = await storedZip(files.map((file) => ({ name: file.name, content: file })))
  } catch {
    // A folder that was dropped looks like a file and cannot be read.
    throw new Error(t('migrationDocumentsUnreadable'))
  }
  if (!packed) throw new Error(t('migrationDocumentsTooLarge'))
  return new File([packed], documentsName(files), { type: 'application/zip' })
}
