/** Parsers that an adapter runs in a process of their own. The limits of such a process are tested in `attachments/sandbox.test.ts`. */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runScript } from './source.ts'

const dir = mkdtempSync(join(tmpdir(), 'migration-script-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const scriptOf = (name: string, text: string): string => {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}

test('a parser gets its file and arguments, but no secrets of the server', async () => {
  const script = scriptOf('echo.ts', `
    const file = await Bun.stdin.text()
    console.log(JSON.stringify({ file, args: process.argv.slice(2), names: Object.keys(process.env) }))
  `)
  process.env.KAWAII_WIKI_TEST_SECRET = 'secret'
  try {
    const answer = JSON.parse(await runScript(new AbortController().signal)(script, new TextEncoder().encode('Text'), ['a b', '$HOME'])) as Record<string, unknown>
    expect(answer).toMatchObject({ file: 'Text', args: ['a b', '$HOME'] })
    expect(answer.names).not.toContain('KAWAII_WIKI_TEST_SECRET')
  } finally {
    delete process.env.KAWAII_WIKI_TEST_SECRET
  }
}, 20_000)

test('a parser ends with its job', async () => {
  const control = new AbortController()
  const running = runScript(control.signal)(scriptOf('hang.ts', 'setInterval(() => {}, 1_000)'), new Uint8Array())
  setTimeout(() => control.abort(new Error('cancelled')), 200)
  await expect(running).rejects.toThrow('cancelled')
}, 20_000)
