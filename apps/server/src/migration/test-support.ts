import { strToU8, zipSync, type Zippable } from 'fflate'

/** A small valid image. */
export const PNG = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64',
))

export const zipOf = (files: Readonly<Record<string, string | Uint8Array>>): Uint8Array => {
  const entries: Zippable = Object.fromEntries(
    Object.entries(files).map(([name, content]) => [name, typeof content === 'string' ? strToU8(content) : Uint8Array.from(content)]),
  )
  // The time is part of the archive, and the same files should give the same archive.
  return zipSync(entries, { mtime: '2026-01-01T00:00:00Z' })
}
