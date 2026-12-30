/** Where pages came from, in the backup of a site. Without it, the next import would add every page once more. */
import type { ContentOriginRecord, ContentOriginRepository } from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { originIdOf, parseJson } from './staged.ts'

const CHUNK = 500
const MAX_ORIGINS = 20
const MAX_TEXT = 2_000
const MAX_METADATA = 20_000

/** One origin of a page in an export file. */
export interface TransferredOrigin {
  readonly source: string
  readonly externalId: string
  readonly url: string | null
  readonly metadata: Readonly<Record<string, unknown>>
  readonly sourceHash: string
  readonly appliedHash: string
  readonly importedAt: number
  /** Nobody has changed the page since. */
  readonly unchanged: boolean
}

const toTransferred = (origin: ContentOriginRecord, page: PageRecord): TransferredOrigin => ({
  source: origin.source,
  externalId: origin.externalId,
  url: origin.url,
  metadata: parseJson<Record<string, unknown>>(origin.metadata),
  sourceHash: origin.sourceHash,
  appliedHash: origin.appliedHash,
  importedAt: origin.importedAt,
  unchanged: origin.targetVersion === page.updatedAt,
})

/** By page id. */
export const exportOrigins = async (
  origins: Pick<ContentOriginRepository, 'listByTargets'>, pages: readonly PageRecord[],
): Promise<Map<string, TransferredOrigin[]>> => {
  const byPage = new Map<string, TransferredOrigin[]>()
  for (let start = 0; start < pages.length; start += CHUNK) {
    const chunk = new Map(pages.slice(start, start + CHUNK).map((page) => [page.id, page]))
    for (const origin of await origins.listByTargets([...chunk.keys()])) {
      const page = chunk.get(origin.targetId)
      if (page && origin.kind === 'page') byPage.set(page.id, [...(byPage.get(page.id) ?? []), toTransferred(origin, page)])
    }
  }
  return byPage
}

/** Null for anything that is not an origin: an export file can be edited. */
const read = (value: unknown): TransferredOrigin | null => {
  if (!value || typeof value !== 'object') return null
  const { source, externalId, url, metadata, sourceHash, appliedHash, importedAt, unchanged } = value as Record<string, unknown>
  const texts = [source, externalId, sourceHash, appliedHash]
  if (texts.some((text) => typeof text !== 'string' || !text || text.length > MAX_TEXT || text.includes('\u0000'))) return null
  const details = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {}
  return {
    source: source as string,
    externalId: externalId as string,
    url: typeof url === 'string' && /^https?:\/\//i.test(url) ? url.slice(0, MAX_TEXT) : null,
    metadata: JSON.stringify(details).length > MAX_METADATA ? {} : details,
    sourceHash: (sourceHash as string).slice(0, 64),
    appliedHash: (appliedHash as string).slice(0, 64),
    importedAt: typeof importedAt === 'number' && Number.isSafeInteger(importedAt) ? importedAt : 0,
    unchanged: unchanged === true,
  }
}

export const importOrigins = async (
  origins: Pick<ContentOriginRepository, 'save'>, page: PageRecord, values: readonly unknown[],
): Promise<void> => {
  for (const origin of values.slice(0, MAX_ORIGINS).flatMap((value) => read(value) ?? [])) {
    const { unchanged, metadata, ...fields } = origin
    await origins.save({
      ...fields,
      id: originIdOf(origin.source, origin.externalId),
      kind: 'page',
      targetId: page.id,
      targetVersion: unchanged ? page.updatedAt : 0,
      metadata: JSON.stringify(metadata).replaceAll('\\u0000', ''),
      // The job is not in the backup, so it cannot take this page back any more.
      jobId: null,
    })
  }
}
