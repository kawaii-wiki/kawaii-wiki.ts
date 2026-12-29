import { createHash } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { createAttachmentExtractor, type ExtractionProcessLimits } from './sandbox.ts'
import { docxFile, overExpandingPdf, pdfFile } from './test-support.ts'
import { DOCX_MIME, PDF_MIME } from './types.ts'

const MIB = 1024 * 1024
const extract = createAttachmentExtractor({ timeoutMs: 30_000, memoryBytes: 512 * MIB })
/** An extraction process that does something else than it should. */
const misbehaving = (code: string, limits: Partial<ExtractionProcessLimits> = {}) =>
  createAttachmentExtractor({ timeoutMs: 20_000, memoryBytes: 300 * MIB, ...limits }, [process.execPath, '-e', code])
const anyFile = new Blob(['x'])
/** Code that answers with this JavaScript value. */
const answer = (value: string): string => `console.log('{}'); console.log(JSON.stringify(${value}))`

describe('extraction process', () => {
  test('returns the text and the hash of the file', async () => {
    const file = pdfFile({ pages: ['Hello 契約書'] })
    expect(await extract(new Blob([file]), PDF_MIME)).toEqual({
      state: 'done', reason: null, text: 'Hello 契約書', truncated: false, hash: createHash('sha256').update(file).digest('hex'),
    })
    expect(await extract(new Blob([docxFile({ paragraphs: ['Hello'] })]), DOCX_MIME)).toMatchObject({ state: 'done', text: 'Hello' })
    expect(await extract(new Blob([file.slice(0, 100)]), PDF_MIME)).toMatchObject({ state: 'corrupt', reason: 'damaged' })
  }, 60_000)

  test('a PDF that unpacks to more than the memory limit is stopped', async () => {
    const file = new Blob([overExpandingPdf(1_500_000_000)])
    expect(await extract(file, PDF_MIME)).toMatchObject({ state: 'too-large', reason: 'memory' })
  }, 60_000)

  test('a large document is read within the limits', async () => {
    const paragraphs = Array.from({ length: 100_000 }, (_, index) => `契約 ${index} ${(index * 7_919 % 10_007).toString(36)}`)
    const file = new Blob([docxFile({ paragraphs })])
    const started = performance.now()
    expect(await extract(file, DOCX_MIME)).toMatchObject({ state: 'done', truncated: true })
    expect(performance.now() - started).toBeLessThan(15_000)
  }, 60_000)

  test('a process that hangs is stopped after the time limit', async () => {
    const started = performance.now()
    expect(await misbehaving('while (true) {}', { timeoutMs: 1_000 })(anyFile, PDF_MIME)).toEqual({ state: 'failed', reason: 'timeout', hash: null })
    expect(performance.now() - started).toBeLessThan(10_000)
  }, 30_000)

  test('a process that keeps asking for memory is stopped', async () => {
    const hungry = misbehaving('const all = []; while (true) all.push(new Uint8Array(1e7).fill(1))')
    expect(await hungry(anyFile, PDF_MIME)).toEqual({ state: 'too-large', reason: 'memory', hash: null })
  }, 30_000)

  test('a crash, endless output and a wrong answer are failures', async () => {
    const crashed = { state: 'failed', reason: 'crash', hash: null } as const
    expect(await misbehaving('process.exit(3)')(new Blob([new Uint8Array(3_000_000)]), PDF_MIME)).toEqual(crashed)
    expect(await misbehaving('process.kill(process.pid, "SIGSEGV")')(anyFile, PDF_MIME)).toEqual(crashed)
    expect(await misbehaving('while (true) console.log("x".repeat(1000))')(anyFile, PDF_MIME)).toEqual(crashed)
    for (const value of ['null', '{}', '{ state: "pending" }', '{ state: "done" }', '{ state: "done", text: "x".repeat(500_001) }']) {
      expect(await misbehaving(answer(value))(anyFile, PDF_MIME)).toEqual(crashed)
    }
    expect(await misbehaving(answer('{ state: "corrupt", reason: "<b>" }'))(anyFile, PDF_MIME)).toEqual({ state: 'corrupt', reason: null, hash: null })
  }, 60_000)

  test('nothing from the environment of the server reaches the process', async () => {
    process.env.KAWAII_WIKI_TEST_ONLY_SECRET = 'do not pass on'
    const environment = await misbehaving(answer('{ state: "done", text: JSON.stringify(process.env) }'))(anyFile, PDF_MIME)
    delete process.env.KAWAII_WIKI_TEST_ONLY_SECRET
    expect(environment.state === 'done' && Object.keys(JSON.parse(environment.text) as object).filter((name) => /WIKI|SECRET|HOME|PATH$/.test(name)))
      .toEqual(['BUN_RUNTIME_TRANSPILER_CACHE_PATH'])
  }, 30_000)

  test('stops when the server stops', async () => {
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 200)
    const started = performance.now()
    expect(await misbehaving('while (true) {}')(anyFile, PDF_MIME, stop.signal)).toMatchObject({ state: 'failed' })
    expect(performance.now() - started).toBeLessThan(10_000)
  }, 30_000)
})
