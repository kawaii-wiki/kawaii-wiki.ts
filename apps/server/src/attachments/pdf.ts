/** The text of a PDF. Runs only in the extraction process: a PDF can make any parser slow or hungry. */
import { dirname, join } from 'node:path'
import { ok, type Result } from '@kawaii-wiki/core'
import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { problem, type ExtractedText, type ExtractionProblem } from './result.ts'
import { createTextCollector, type TextCollector } from './text.ts'

const METADATA = ['Title', 'Author', 'Subject', 'Keywords'] as const

const loadPdfjs = async () => {
  // Pages are never drawn here, so the drawing classes only have to exist.
  const globals = globalThis as Record<string, unknown>
  globals.DOMMatrix ??= class {}
  globals.Path2D ??= class {}
  return await import('pdfjs-dist/legacy/build/pdf.mjs')
}

const collectPage = async (page: PDFPageProxy, text: TextCollector): Promise<void> => {
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item)) continue
    text.add(item.str)
    if (item.hasEOL) text.endLine()
  }
  text.separate()
  page.cleanup()
}

export const extractPdfText = async (bytes: Uint8Array): Promise<Result<ExtractedText, ExtractionProblem>> => {
  const { getDocument, VerbosityLevel } = await loadPdfjs()
  const root = dirname(Bun.resolveSync('pdfjs-dist/package.json', import.meta.dir))
  const task = getDocument({
    data: bytes,
    verbosity: VerbosityLevel.ERRORS,
    // The character maps of Japanese, Chinese and Korean fonts that are not part of the file.
    cMapUrl: `${join(root, 'cmaps')}/`,
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
  })
  try {
    const document = await task.promise
    const text = createTextCollector()
    const info = (await document.getMetadata()).info as Record<string, unknown>
    for (const key of METADATA) {
      const value = info[key]
      if (typeof value === 'string') text.add(value)
      text.separate()
    }
    text.startBody()
    let damagedPages = 0
    for (let number = 1; number <= document.numPages && !text.full(); number += 1) {
      try {
        await collectPage(await document.getPage(number), text)
      } catch {
        damagedPages += 1
      }
    }
    const result = text.result()
    return result.state === 'no-text' && damagedPages > 0 ? problem('corrupt', 'damaged') : ok(result)
  } catch (error) {
    const encrypted = error instanceof Error && error.name === 'PasswordException'
    return encrypted ? problem('encrypted') : problem('corrupt', 'damaged')
  } finally {
    await task.destroy().catch(() => undefined)
  }
}
