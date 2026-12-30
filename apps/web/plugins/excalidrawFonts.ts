/**
 * Excalidraw's fonts, served by the wiki itself so that drawing does not ask another service for
 * them. For a file that is missing Excalidraw asks esm.sh next, so every path it knows is served.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

/** Served with the fonts. */
const LICENSE_FILE = fileURLToPath(new URL('./excalidraw-fonts.LICENSE.txt', import.meta.url))

/**
 * The families that have an entry in the licence file. One that an update of Excalidraw adds stops
 * the build until its licence is checked and written there.
 */
const LICENSED_FAMILIES: ReadonlySet<string> = new Set([
  'Assistant', 'Cascadia', 'ComicShanns', 'Excalifont', 'Liberation', 'Lilita', 'Nunito', 'Virgil', 'Xiaolai',
])

/**
 * Excalidraw's Liberation Sans is version 1.05, which is not under the SIL Open Font License (2.x
 * is). Assistant Regular is served in its place, and no file of that family as Excalidraw ships it.
 */
const WITHHELD_FAMILIES: ReadonlySet<string> = new Set(['Liberation'])
const REPLACEMENTS: Readonly<Record<string, string>> = {
  'Liberation/LiberationSans-Regular.woff2': 'Assistant/Assistant-Regular.woff2',
}

export const excalidrawFontRoot = (): string =>
  join(dirname(createRequire(import.meta.url).resolve('@excalidraw/excalidraw')), 'fonts')

/** What is served under `excalidraw/fonts/`, by its path there, and the file that the bytes come from. */
export const servedFontFiles = (root: string): Map<string, string> => {
  const served = new Map([['LICENSE.txt', LICENSE_FILE]])
  for (const family of readdirSync(root)) {
    if (!LICENSED_FAMILIES.has(family)) throw new Error(`Excalidraw ships "${family}", which has no licence entry in ${LICENSE_FILE}`)
    for (const name of readdirSync(join(root, family))) {
      const path = `${family}/${name}`
      const replacement = REPLACEMENTS[path]
      if (WITHHELD_FAMILIES.has(family) && !replacement) throw new Error(`Excalidraw ships "${path}", which the wiki may not serve and has no replacement for`)
      served.set(path, join(root, replacement ?? path))
    }
  }
  return served
}

export const excalidrawFonts = (root = excalidrawFontRoot()): Plugin => ({
  name: 'excalidraw-fonts',
  configureServer(server) {
    const served = servedFontFiles(root)
    server.middlewares.use((request, response, next) => {
      const path = /\/excalidraw\/fonts\/([^?#]+)/.exec(request.url ?? '')?.[1]
      const file = path ? served.get(path) : undefined
      if (!path || !file) return next()
      response.setHeader('content-type', path.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'font/woff2')
      response.end(readFileSync(file))
    })
  },
  generateBundle() {
    for (const [path, file] of servedFontFiles(root)) {
      this.emitFile({ type: 'asset', fileName: `excalidraw/fonts/${path}`, source: readFileSync(file) })
    }
  },
})
