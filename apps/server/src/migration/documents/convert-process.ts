/**
 * Reads one document from standard input and writes its pages and files as one
 * line of JSON. `adapters/documents.ts` starts this file in a process of its
 * own, with limited time and memory and without environment, so that a hostile
 * file can harm no more than its own reading.
 */
import { writeFileSync } from 'node:fs'
import { setPriority } from 'node:os'
import { MigrationSourceError } from '../errors.ts'
import { assemble } from './assemble.ts'
import { convertArguments, type Conversion } from './contract.ts'
import { readDocx } from './docx.ts'
import { addressesFor } from './externals.ts'
import { DocumentError } from './model.ts'
import { readPdf } from './pdf.ts'

/** When memory runs out, the system must stop this process and not the wiki. */
const beFirstToGo = (): void => {
  try {
    setPriority(10)
    writeFileSync('/proc/self/oom_score_adj', '1000')
  } catch {
    // Not Linux, or not allowed. The limits of the parent process still hold.
  }
}

const ARCHIVE_CODES: Readonly<Record<string, readonly [code: string, message: string]>> = {
  'archive-encrypted': ['encrypted', 'The file is protected by a password. Remove the password and import it in a new import.'],
  'expansion-ratio': ['document-too-large', 'The file unpacks to far more than its size, so it is not read.'],
  'expanded-size': ['document-too-large', 'The file unpacks to more than one document can take.'],
  'too-many-files': ['document-too-large', 'The file holds too many parts.'],
  'too-complex': ['too-complex', 'The document has too many elements to be read.'],
}

const failureOf = (error: unknown): Conversion => {
  if (error instanceof DocumentError) return { ok: false, code: error.code, message: error.message }
  const known = error instanceof MigrationSourceError ? ARCHIVE_CODES[error.code] : undefined
  if (known) return { ok: false, code: known[0], message: known[1] }
  return { ok: false, code: 'corrupt', message: 'The file is damaged or cannot be read.' }
}

const convert = async (): Promise<Conversion> => {
  const { kind, path, pageBytes, assetBytes } = convertArguments.read(process.argv.slice(2))
  const bytes = await Bun.stdin.bytes()
  // Before reading: pdf.js takes the buffer away.
  const size = bytes.byteLength
  const addresses = addressesFor(path)
  const settings = { ...addresses, assetBytes }
  const model = kind === 'pdf' ? await readPdf(bytes, settings) : await readDocx(bytes, settings)
  const { pages, files } = assemble(model, { ...addresses, name: path, pageBytes, assetBytes, size })
  return {
    ok: true,
    pages,
    files: files.map(({ bytes: content, ...file }) => ({ ...file, base64: content && Buffer.from(content).toString('base64') })),
  }
}

beFirstToGo()
// Standard output carries the result and nothing that a library may want to say.
console.log = console.error
console.warn = console.error
const result = await convert().catch(failureOf)
await Bun.write(Bun.stdout, `${JSON.stringify(result)}\n`)
process.exit(0)
