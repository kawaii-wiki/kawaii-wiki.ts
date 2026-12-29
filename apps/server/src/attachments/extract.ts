import type { Result } from '@kawaii-wiki/core'
import { extractDocxText } from './docx.ts'
import { EXTRACTION_LIMITS } from './limits.ts'
import { extractPdfText } from './pdf.ts'
import { problem, type ExtractedText, type ExtractionProblem } from './result.ts'
import { DOCX_MIME, PDF_MIME } from './types.ts'

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  signature.every((byte, index) => bytes[index] === byte)

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]
/** Word stores a document with a password in this older container format. */
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
/** A PDF may have other bytes before its header. */
const PDF_HEADER_WITHIN = 1_024

const isPdf = (bytes: Uint8Array): boolean =>
  Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, PDF_HEADER_WITHIN)).includes('%PDF-')
const isEncryptedPackage = (bytes: Uint8Array): boolean =>
  startsWith(bytes, OLE_SIGNATURE)
  && Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes(Buffer.from('EncryptedPackage', 'utf16le'))

const extract = async (bytes: Uint8Array, mime: string): Promise<Result<ExtractedText, ExtractionProblem>> => {
  if (bytes.length > EXTRACTION_LIMITS.fileBytes) return problem('too-large', 'file-size')
  if (mime === PDF_MIME && isPdf(bytes)) return await extractPdfText(bytes)
  if (mime === DOCX_MIME && startsWith(bytes, ZIP_SIGNATURE)) return extractDocxText(bytes)
  if (mime === DOCX_MIME && isEncryptedPackage(bytes)) return problem('encrypted')
  return problem('corrupt', 'wrong-type')
}

/** The same bytes always give the same text. Call it only in the extraction process. */
export const extractAttachmentText = async (bytes: Uint8Array, mime: string): Promise<ExtractedText> => {
  const result = await extract(bytes, mime)
  return result.ok ? result.value : result.error
}
