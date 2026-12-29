import { normalizePath } from '@kawaii-wiki/core'

export const parentFolder = (path: string): string => path.split('/').slice(0, -1).join('/')

/** Path a page gets when it is moved into a folder; its own last segment is kept. */
export const pathInFolder = (sourcePath: string, folder: string): string => {
  const parent = normalizePath(folder)
  const name = sourcePath.split('/').filter(Boolean).at(-1) ?? sourcePath
  return parent ? `${parent}/${name}` : name
}

export const isInsideItself = (sourcePath: string, destination: string): boolean =>
  destination.startsWith(`${sourcePath}/`)
