/** The Word and PDF files that somebody chose for an import job. */
import { storedZip } from '@kawaii-wiki/core'
import { t } from '@/lib/i18n'

/** What the file chooser offers. Anything that is dropped is sent too, and the job says what it left. */
export const DOCUMENT_TYPES = '.docx,.docm,.pdf,.zip'

const stem = (name: string): string => name.replace(/\.(docx|docm|pdf|zip)$/i, '')

/** What a job of these files is called where nobody names it. */
export const documentsName = (files: readonly File[]): string => {
  const [first] = files.map(({ name }) => stem(name)).sort()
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
