// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { excalidrawFontRoot, excalidrawFonts, servedFontFiles } from './excalidrawFonts'

const root = excalidrawFontRoot()
const temporary = mkdtempSync(join(tmpdir(), 'kawaii-wiki-fonts-'))

/** A folder of fonts as an update of Excalidraw could bring it. */
const fontsWith = (path: string): string => {
  const folder = mkdtempSync(join(temporary, 'update-'))
  mkdirSync(join(folder, dirname(path)), { recursive: true })
  writeFileSync(join(folder, path), 'wOF2')
  return folder
}

const built = (): Map<string, Buffer> => {
  const files = new Map<string, Buffer>()
  const generate = excalidrawFonts().generateBundle as unknown as (this: {
    emitFile(file: { fileName: string; source: Buffer }): void
  }) => void
  generate.call({ emitFile: ({ fileName, source }) => { files.set(fileName, source) } })
  return files
}

describe('the fonts of Excalidraw in the build', () => {
  afterAll(() => rmSync(temporary, { recursive: true, force: true }))

  test('do not hold Liberation Sans 1.05, and answer its path with Assistant', () => {
    const files = built()
    const withheld = readFileSync(join(root, 'Liberation/LiberationSans-Regular.woff2'))
    expect([...files].filter(([, data]) => data.equals(withheld)).map(([path]) => path)).toEqual([])
    const standIn = files.get('excalidraw/fonts/Liberation/LiberationSans-Regular.woff2')!
    expect(standIn.equals(readFileSync(join(root, 'Assistant/Assistant-Regular.woff2')))).toBe(true)
  })

  test('answer every path that Excalidraw asks for, so that none is fetched from elsewhere', () => {
    const files = built()
    const dist = dirname(root)
    const asked = new Set(readdirSync(dist)
      .filter((name) => /\.(?:js|css)$/.test(name))
      .flatMap((name) => [...readFileSync(join(dist, name), 'utf8').matchAll(/\.\/fonts\/([\w./-]+\.woff2)/g)].map((match) => match[1]!)))
    expect(asked.size).toBeGreaterThan(200)
    expect([...asked].filter((path) => !files.has(`excalidraw/fonts/${path}`))).toEqual([])
  })

  test('come with the licence of every family', () => {
    const licences = built().get('excalidraw/fonts/LICENSE.txt')!.toString()
    for (const family of readdirSync(root)) expect(licences).toMatch(new RegExp(`\\[[^\\]]*\\b${family}\\b[^\\]]*\\]`))
    expect(licences).toContain('SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007')
    expect(licences).toContain('5) The Font Software, modified or unmodified')
    expect(licences).toContain('The above copyright notice and this permission notice shall be included')
    expect(licences.match(/Copyright(?: \(c\))? \d{4}/g)).toHaveLength(14)
  })

  test('are not built when an update brings a font without a licence entry', () => {
    expect(() => servedFontFiles(fontsWith('Brandnew/Brandnew-Regular.woff2'))).toThrow('"Brandnew", which has no licence entry')
    expect(() => servedFontFiles(fontsWith('Liberation/LiberationSans-Bold.woff2'))).toThrow('may not serve')
  })

  test('are served the same way while developing', () => {
    let middleware!: (request: { url: string }, response: object, next: () => void) => void
    const configure = excalidrawFonts().configureServer as unknown as (server: object) => void
    configure({ middlewares: { use: (handler: typeof middleware) => { middleware = handler } } })
    const ask = (url: string): Buffer | 'next' => {
      let answer: Buffer | 'next' = 'next'
      middleware({ url }, { setHeader: () => undefined, end: (body: Buffer) => { answer = body } }, () => undefined)
      return answer
    }
    const liberation = ask('/ui/excalidraw/fonts/Liberation/LiberationSans-Regular.woff2?v=1')
    expect(liberation).toEqual(readFileSync(join(root, 'Assistant/Assistant-Regular.woff2')))
    expect(ask('/ui/excalidraw/fonts/LICENSE.txt').toString()).toContain('SIL OPEN FONT LICENSE')
    expect(ask('/ui/excalidraw/fonts/../package.json')).toBe('next')
  })
})
