export const PDF_MIME = 'application/pdf'
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
/** Types whose text can be read. OCR for scans would be a separate capability and is not part of this. */
export const EXTRACTABLE_MIME_TYPES: readonly string[] = [PDF_MIME, DOCX_MIME]
