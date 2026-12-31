/**
 * Word (.docx) and PDF files, each of which becomes a page. They arrive in a
 * ZIP archive, which the web client makes of the files that somebody chose.
 *
 * Every file is read by `documents/convert-process.ts` in a process of its own,
 * so that a damaged or hostile file stops only its own reading.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { ok } from '@kawaii-wiki/core'
import type {
  ArchiveAdapter,
  ArchiveContext,
  MigrationBatch,
  MigrationFinding,
  MigrationInventory,
  MigrationIssue,
  MigrationItem,
  SourceAsset,
  SourcePage,
  SourceUnreadable,
  SourceUnsupported,
} from '../adapter.ts'
import { convertArguments, type Conversion, type DocumentKind } from '../documents/contract.ts'
import { chapterId, documentId, fileId } from '../documents/externals.ts'
import { MigrationSourceError } from '../errors.ts'

const VERSION = 1
const IMPORTER = `documents ${VERSION}`
/** Said when it is needed: the browser tests load this file with Node, which has no `import.meta.dir`. */
const converter = (): string => join(import.meta.dir, '../documents/convert-process.ts')
/** Larger files are refused: reading them would take more memory than one page is worth. */
export const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024
/** Things that are not imported are handed over in groups of this size. */
const BATCH_ITEMS = 25
const DOCUMENT = /\.(docx|docm|pdf)$/i
const OLD_WORD = /\.(doc|dot)$/i
/** What Word keeps beside a document that is open. It is not a document. */
const LOCK_FILE = /(^|\/)~\$[^/]*$/
const ZIP_SIGNATURE = [0x50, 0x4b]
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

const kindOf = (name: string): DocumentKind => (/\.pdf$/i.test(name) ? 'pdf' : 'docx')
const baseOf = (name: string): string => name.split('/').at(-1) ?? name
const folderOf = (name: string): string => name.split('/').slice(0, -1).join('/')
const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((byte, at) => bytes[at] === byte)

type Context = ArchiveContext<unknown>

const entriesOf = ({ archive }: Context) => archive.entries.filter(({ name }) => !LOCK_FILE.test(name))

const hashOf = async ({ archive, signal }: Context, name: string): Promise<string> => {
  const hash = createHash('sha256')
  for await (const piece of archive.stream(name)) {
    signal.throwIfAborted()
    hash.update(piece)
  }
  return hash.digest('hex')
}

/** Adds to a list of a map, without copying the list: a source may have tens of thousands of files of one size. */
const addTo = <K>(map: Map<K, string[]>, key: K, value: string): void => {
  const known = map.get(key)
  if (known) known.push(value)
  else map.set(key, [value])
}

/** For each document that has the content of an earlier one, the name of that one. */
const copiesAmong = async (context: Context): Promise<ReadonlyMap<string, string>> => {
  const bySize = new Map<number, string[]>()
  for (const { name, size } of entriesOf(context)) {
    if (DOCUMENT.test(name)) addTo(bySize, size, name)
  }
  const copies = new Map<string, string>()
  for (const names of bySize.values()) {
    if (names.length < 2) continue
    const firsts = new Map<string, string>()
    for (const name of names) {
      const hash = await hashOf(context, name)
      const first = firsts.get(hash)
      if (first === undefined) firsts.set(hash, name)
      else copies.set(name, first)
    }
  }
  return copies
}

const unreadable = (name: string, code: string, message: string): SourceUnreadable =>
  ({ kind: 'unreadable', of: 'page', externalId: documentId(name), title: baseOf(name), code, message })

/** Says why a file is not what its name says, before any parser sees it. */
const refusalOf = (kind: DocumentKind, bytes: Uint8Array): readonly [code: string, message: string] | null => {
  if (!bytes.byteLength) return ['empty-file', 'The file is empty, so there is nothing to import.']
  if (startsWith(bytes, OLE_SIGNATURE)) {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(Buffer.from('EncryptedPackage', 'utf16le'))
      ? ['encrypted', 'The file is protected by a password. Remove the password and import it in a new import.']
      : ['legacy-word', 'This is a file of Word 97–2003. Save it as .docx and import that in a new import.']
  }
  if (kind === 'docx') return startsWith(bytes, ZIP_SIGNATURE) ? null : ['corrupt', 'The file is damaged or is not a Word document.']
  return Buffer.from(bytes.subarray(0, 1_024)).includes('%PDF-') ? null : ['corrupt', 'The file is damaged or is not a PDF.']
}

const resultOf = (output: string): Conversion => {
  try {
    const line = output.trimEnd().split('\n').at(-1) ?? ''
    const value = JSON.parse(line) as Conversion
    if (typeof value.ok === 'boolean') return value
  } catch {
    // The process ended without a result.
  }
  return { ok: false, code: 'corrupt', message: 'The file is damaged or cannot be read.' }
}

const readDocument = async (
  context: Context, name: string, copyOf: string | undefined, namesake: string | undefined,
): Promise<MigrationItem[]> => {
  const { archive, limits, signal, isolated } = context
  const kind = kindOf(name)
  let bytes: Uint8Array
  let conversion: Conversion
  try {
    bytes = await archive.bytes(name, MAX_DOCUMENT_BYTES)
    const refusal = refusalOf(kind, bytes)
    if (refusal) return [unreadable(name, ...refusal)]
    const request = { kind, path: name, pageBytes: limits.pageBytes, assetBytes: limits.assetBytes }
    conversion = resultOf(await isolated(converter(), bytes, convertArguments.write(request)))
  } catch (error) {
    signal.throwIfAborted()
    if (!(error instanceof MigrationSourceError) || error.retryable) throw error
    return [unreadable(name, error.code, error.message)]
  }
  if (!conversion.ok) return [unreadable(name, conversion.code, conversion.message)]

  const fileSha256 = createHash('sha256').update(bytes).digest('hex')
  const path = name.replace(DOCUMENT, '')
  const provenance = { importer: IMPORTER, file: name }
  const about: MigrationIssue[] = [
    ...(copyOf === undefined
      ? []
      : [{ severity: 'info' as const, code: 'same-content', message: `Another file of this import has the same content: ${copyOf}` }]),
    ...(namesake === undefined
      ? []
      : [{ severity: 'info' as const, code: 'same-name', message: `Another file of this import has the same name, so both pages get it: ${namesake}` }]),
  ]
  // Word and PDF number their comments anew in every file, so the file is part of what names one.
  const commentKey = (key: string): string => JSON.stringify([name, key])
  const pages = conversion.pages.map((page, index): SourcePage => ({
    kind: 'page',
    externalId: chapterId(name, page.key),
    title: page.title,
    path: page.key ? `${path}/${page.key}` : path,
    ...(page.key ? { parent: { externalId: documentId(name), rest: page.key } } : {}),
    content: page.content,
    comments: page.comments.map(({ key, parentKey, ...comment }) =>
      ({ ...comment, key: commentKey(key), ...(parentKey === undefined ? {} : { parentKey: commentKey(parentKey) }) })),
    issues: index === 0 ? [...about, ...page.issues] : page.issues,
    metadata: { ...provenance, fileSha256 },
  }))
  const files = conversion.files.map((file): SourceAsset => {
    const content = file.base64 === null ? null : Buffer.from(file.base64, 'base64')
    return {
      kind: 'asset',
      externalId: fileId(name, file.key),
      title: file.filename,
      filename: file.filename,
      folder: folderOf(name),
      pageExternalId: chapterId(name, file.page),
      // It belongs to its page, and does not come when the page does not.
      withPage: true,
      expectedSize: content ? content.byteLength : bytes.byteLength,
      metadata: provenance,
      load: async (maxBytes) => content ?? await archive.bytes(name, maxBytes),
    }
  })
  return [...pages, ...files]
}

const unsupported = (name: string): SourceUnsupported => ({
  kind: 'unsupported',
  externalId: documentId(name),
  title: baseOf(name),
  code: 'not-a-document',
  message: 'Only Word (.docx) and PDF files are imported.',
})

/** A Word file of before 2007: a document that somebody wants as a page, and that cannot be read. */
const oldWord = (name: string): SourceUnreadable =>
  unreadable(name, 'legacy-word', 'This is a file of Word 97–2003. Save it as .docx and import that in a new import.')

/** Files of one folder that differ only in their ending would become pages of one name. */
const namesakesAmong = (context: Context): ReadonlyMap<string, string> => {
  const byName = new Map<string, string[]>()
  for (const { name } of entriesOf(context)) {
    if (!DOCUMENT.test(name)) continue
    const key = name.replace(DOCUMENT, '').toLowerCase()
    addTo(byName, key, name)
  }
  return new Map([...byName.values()].flatMap((names) => (names.length < 2
    ? []
    : names.map((name): [string, string] => [name, names.find((other) => other !== name)!]))))
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  const entries = entriesOf(context)
  let copies: ReadonlyMap<string, string> | null = null
  const namesakes = namesakesAmong(context)
  let items: MigrationItem[] = []
  for (let at = Number(cursor ?? 0); at < entries.length; at += 1) {
    context.signal.throwIfAborted()
    const { name } = entries[at]!
    const isDocument = DOCUMENT.test(name)
    if (isDocument) {
      copies ??= await copiesAmong(context)
      items.push(...await readDocument(context, name, copies.get(name), namesakes.get(name)))
    } else items.push(OLD_WORD.test(name) ? oldWord(name) : unsupported(name))
    // Each document is a batch of its own, so that an interrupted job reads none of them twice.
    if (!isDocument && items.length < BATCH_ITEMS && at < entries.length - 1) continue
    yield { items, cursor: String(at + 1) }
    items = []
  }
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const entries = entriesOf(context)
  const documents = entries.filter(({ name }) => DOCUMENT.test(name) || OLD_WORD.test(name))
  const lines: string[] = []
  for (const { name } of documents) lines.push(`${name}\u0000${await hashOf(context, name)}`)

  // Read as it will be imported, so that what is promised here is what comes.
  const counts = { pages: 0, assets: 0, unsupported: 0, unreadable: 0, scanned: 0 }
  for await (const { items } of read(context, null)) {
    for (const item of items) {
      if (item.kind === 'page') {
        counts.pages += 1
        if (item.issues?.some(({ code }) => code === 'scanned-page')) counts.scanned += 1
      } else if (item.kind === 'asset') counts.assets += 1
      else if (item.kind === 'unsupported') counts.unsupported += 1
      else {
        counts.pages += 1
        counts.unreadable += 1
      }
    }
  }

  const findings: MigrationFinding[] = []
  if (!documents.length) {
    findings.push({ severity: 'blocker', code: 'no-documents', message: 'There are no Word (.docx) or PDF files.' })
  }
  // Each of these files is named with its reason once they are read, so here the counts are only to know.
  if (counts.unreadable) {
    findings.push({ severity: 'info', code: 'documents-unreadable', message: 'Some files cannot be read, such as those with a password, and will not come.', count: counts.unreadable })
  }
  if (counts.scanned) {
    findings.push({ severity: 'info', code: 'documents-scanned', message: 'Some pages are scans: they come as pictures, so their words cannot be searched.', count: counts.scanned })
  }
  return {
    // The files say what they are, so the same files again update the same pages and add none.
    sourceId: `files-${createHash('sha256').update(lines.sort().join('\n')).digest('hex')}`,
    pages: counts.pages,
    assets: counts.assets,
    unsupported: counts.unsupported,
    bytes: entries.reduce((sum, { size }) => sum + size, 0),
    findings,
  }
}

export const documentsAdapter: ArchiveAdapter<null> = {
  id: 'documents',
  version: VERSION,
  input: 'archive',
  fields: [],
  capabilities: [
    { feature: 'word-text', support: 'full' },
    { feature: 'word-structure', support: 'full' },
    { feature: 'tables', support: 'partial' },
    { feature: 'files', support: 'partial' },
    { feature: 'links', support: 'partial' },
    { feature: 'comments', support: 'partial' },
    { feature: 'pdf-layout', support: 'partial' },
    { feature: 'styling', support: 'none' },
    { feature: 'drawings', support: 'none' },
    { feature: 'scans', support: 'none' },
    { feature: 'macros', support: 'none' },
    { feature: 'history', support: 'none' },
  ],
  parseOptions: () => ok(null),
  preflight,
  read,
}
