/**
 * Where a job keeps its source and the files it has read: next to the assets,
 * under a name that nobody can guess, and never served by any route.
 */
import type { AssetStorage, AssetStorageConfig } from '../storage/assets.ts'
import { createLocalAssetStorage } from '../storage/assets.ts'
import type { ByteSource } from './archive.ts'
import { MigrationSourceError } from './errors.ts'

/** The source arrives in parts of this size, so that an interrupted upload continues and reads need little memory. */
export const SOURCE_PART_BYTES = 8 * 1024 * 1024
const PARTS_IN_MEMORY = 2
/** Object storage has one bucket for everything. `/assets/*` refuses names that start like this. */
export const MIGRATION_OBJECT_PREFIX = 'migrations/'

export interface SourceParts {
  readonly key: string
  readonly size: number
  /** SHA-256 of every part. */
  readonly hashes: readonly string[]
}

export interface MigrationFiles {
  putPart(key: string, part: number, bytes: Uint8Array): Promise<void>
  /** Reads across the parts. A part that is no longer what was uploaded is an error. */
  openSource(source: SourceParts): ByteSource
  putFile(key: string, itemId: string, bytes: Uint8Array): Promise<void>
  getFile(key: string, itemId: string): Promise<Uint8Array | null>
  removeFile(key: string, itemId: string): Promise<void>
  removeSource(source: SourceParts): Promise<void>
}

export const sha256Hex = (bytes: Uint8Array | string): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')

/** Local files get a folder of their own, because `/assets/*` serves the other one. */
export const createMigrationStorage = (config: AssetStorageConfig, assets: AssetStorage): AssetStorage =>
  config.type === 'local' ? createLocalAssetStorage(config, 'migrations') : assets

export const createMigrationFiles = (storage: AssetStorage): MigrationFiles => {
  const nameOf = (key: string, name: string): string =>
    storage.type === 'local' ? `${key}.${name}` : `${MIGRATION_OBJECT_PREFIX}${key}/${name}`
  const partName = (key: string, part: number): string => nameOf(key, `part-${part}`)
  const fileName = (key: string, itemId: string): string => nameOf(key, `file-${itemId}`)

  const put = (storageName: string, bytes: Uint8Array): Promise<void> => {
    const contentType = 'application/octet-stream'
    return storage.put({ storageName, file: new File([Uint8Array.from(bytes)], 'migration', { type: contentType }), contentType })
  }
  const get = async (storageName: string): Promise<Uint8Array | null> => {
    const object = await storage.get(storageName)
    return object ? new Uint8Array(await new Response(object.body).arrayBuffer()) : null
  }

  return {
    putPart: (key, part, bytes) => put(partName(key, part), bytes),
    putFile: (key, itemId, bytes) => put(fileName(key, itemId), bytes),
    getFile: (key, itemId) => get(fileName(key, itemId)),
    removeFile: (key, itemId) => storage.delete(fileName(key, itemId)),
    async removeSource({ key, hashes }) {
      for (const part of hashes.keys()) await storage.delete(partName(key, part))
    },

    openSource({ key, size, hashes }) {
      const loaded = new Map<number, Uint8Array>()
      const load = async (part: number): Promise<Uint8Array> => {
        const known = loaded.get(part)
        if (known) return known
        const bytes = await get(partName(key, part))
        if (!bytes || sha256Hex(bytes) !== hashes[part]) {
          throw new MigrationSourceError('source-changed', 'The uploaded source is missing or has changed. Upload it again in a new job.')
        }
        for (const oldest of [...loaded.keys()].slice(0, Math.max(0, loaded.size - PARTS_IN_MEMORY + 1))) loaded.delete(oldest)
        loaded.set(part, bytes)
        return bytes
      }
      return {
        size,
        async read(offset, length) {
          const pieces: Uint8Array[] = []
          for (let at = offset; at < offset + length;) {
            const part = Math.floor(at / SOURCE_PART_BYTES)
            const start = at - part * SOURCE_PART_BYTES
            const piece = (await load(part)).subarray(start, start + offset + length - at)
            if (!piece.byteLength) break
            pieces.push(piece)
            at += piece.byteLength
          }
          return pieces.length === 1 ? pieces[0]! : Buffer.concat(pieces)
        },
      }
    },
  }
}

/** Hash of the whole source, read once from start to end. */
export const hashSource = async (source: ByteSource, signal: AbortSignal): Promise<string> => {
  const hasher = new Bun.CryptoHasher('sha256')
  for (let at = 0; at < source.size; at += SOURCE_PART_BYTES) {
    signal.throwIfAborted()
    hasher.update(await source.read(at, Math.min(SOURCE_PART_BYTES, source.size - at)))
  }
  return hasher.digest('hex')
}
