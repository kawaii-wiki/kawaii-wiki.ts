/**
 * Keeps the vectors of pages in step with the pages. It compares what there is
 * with what there should be, so that edits, moves, deletions, restores and a
 * space opting out all arrive the same way, also after a restart.
 *
 * Vectors say nothing about who may read a page. That is asked when they are
 * used, against the rules of that moment.
 */
import { isPersonalPath, spaceAllowsAi, spaceKeyOf, type AiLocality } from '@kawaii-wiki/core'
import type { StructuredLogger } from '../observability/logging.ts'
import type { AiRepository } from '../repositories/ai.ts'
import type { PageListingRecord, PageReadRepository } from '../repositories/pages.ts'
import type { PageService } from '../services/pages.ts'
import type { SpaceService } from '../services/spaces.ts'
import { embeddingText, hashOf, packVector, partsOf, storedParts, type StoredPart } from './chunks.ts'
import { endsUp, isForwarded, type AiEnv } from './env.ts'
import { AI_PROTOCOLS } from './providers/index.ts'
import { AiError, type AiTarget, type AiTransport } from './transport.ts'
import type { AiLimits } from './usage.ts'

const PAGES_PER_RUN = 50
const TEXTS_PER_REQUEST = 32
const LEASE_MS = 10 * 60_000
const MAX_RETRY_MS = 6 * 60 * 60_000

export interface AiIndexStatus {
  /** Pages that should have vectors. */
  readonly pages: number
  readonly indexed: number
  readonly failed: number
}

export interface AiIndexer {
  /** Brings the index closer to the pages; runs one at a time. */
  run(): Promise<void>
  status(): Promise<AiIndexStatus>
}

export interface AiIndexerOptions {
  readonly env: AiEnv
  readonly transport: AiTransport
  readonly repository: AiRepository
  readonly pageReads: Pick<PageReadRepository, 'listActiveSummaries'>
  readonly pages: Pick<PageService, 'findById'>
  readonly spaces: Pick<SpaceService, 'settingsAt'>
  readonly limits: AiLimits
  readonly isSiteEnabled: () => Promise<boolean>
  readonly logger?: StructuredLogger
  readonly now?: () => number
}

export const createAiIndexer = ({
  env, transport, repository, pageReads, pages, spaces, limits, isSiteEnabled, logger, now = Date.now,
}: AiIndexerOptions): AiIndexer => {
  const endpoint = env.embedding!
  const model = `${endpoint.kind}:${endpoint.model}`

  const wanted = async (): Promise<PageListingRecord[]> => {
    // Where the provider is not reachable, keep what there is: nothing is sent anyway.
    const locality: AiLocality | null = isForwarded(env, endpoint)
      ? 'cloud'
      : await transport.locate(endpoint.baseUrl).then((target) => target.locality).catch(() => null)
    const policies = new Map<string, boolean>()
    const out: PageListingRecord[] = []
    for (const page of await pageReads.listActiveSummaries()) {
      if (isPersonalPath(page.path)) continue
      const key = spaceKeyOf(page.path)
      let allowed = policies.get(key)
      if (allowed === undefined) {
        const { aiPolicy } = await spaces.settingsAt(page.path)
        allowed = locality ? spaceAllowsAi(aiPolicy, locality) : aiPolicy !== 'off'
        policies.set(key, allowed)
      }
      if (allowed) out.push(page)
    }
    return out
  }

  const embed = async (target: AiTarget, texts: readonly string[]): Promise<number[][] | null> => {
    const vectors: number[][] = []
    for (let start = 0; start < texts.length; start += TEXTS_PER_REQUEST) {
      const spend = await limits.begin(null, 'index', endpoint.kind, endpoint.model)
      if (!spend.ok) return null
      try {
        const signal = AbortSignal.timeout(env.timeoutMs)
        const result = await AI_PROTOCOLS[endpoint.kind].embed(
          (path, headers, body) => transport.post(target, path, { headers, body, signal }),
          endpoint,
          texts.slice(start, start + TEXTS_PER_REQUEST),
        )
        vectors.push(...result.vectors.map((vector) => [...vector]))
        await spend.value.finish('ok', { inputTokens: result.inputTokens })
      } catch (error) {
        await spend.value.finish('error')
        throw error
      }
    }
    return vectors
  }

  /** False when the day's budget is used up. */
  const index = async (pageId: string): Promise<boolean> => {
    const page = await pages.findById(pageId)
    if (!page || page.lifecycle !== 'active' || isPersonalPath(page.path)) {
      await repository.removeIndex([pageId])
      return true
    }
    const texts = partsOf(page.content).map((part) => embeddingText(page.title, part))
    const hashes = texts.map(hashOf)
    const [before] = await repository.indexEntries([pageId])
    const known = new Map(before?.model === model ? storedParts(before.chunks).map(({ h, v }) => [h, v]) : [])
    const missing = texts.filter((_, position) => !known.has(hashes[position]!))
    if (missing.length) {
      // Asked again for this page and for the address it goes to: the list was made before,
      // and a name can point somewhere else by now.
      const target = await transport.locate(endpoint.baseUrl)
      const { aiPolicy } = await spaces.settingsAt(page.path)
      if (!await isSiteEnabled() || !spaceAllowsAi(aiPolicy, endsUp(env, endpoint, target.locality))) {
        await repository.removeIndex([pageId])
        return true
      }
      const vectors = await embed(target, missing)
      if (!vectors) {
        // Give the page back, so that it is taken up when there is budget again.
        await repository.saveIndex({ ...before!, nextAttemptAt: 0 })
        return false
      }
      missing.forEach((text, position) => known.set(hashOf(text), packVector(vectors[position]!)))
    }
    const chunks: StoredPart[] = hashes.map((h) => ({ h, v: known.get(h)! }))
    await repository.saveIndex({
      pageId, version: page.updatedAt, model, attempts: 0, nextAttemptAt: 0, chunks: JSON.stringify(chunks),
    })
    return true
  }

  const reconcile = async (): Promise<void> => {
    if (!await isSiteEnabled()) {
      await repository.clearIndex()
      return
    }
    const eligible = await wanted()
    const states = new Map((await repository.indexStates()).map((state) => [state.pageId, state]))
    const ids = new Set(eligible.map(({ id }) => id))
    const gone = [...states.keys()].filter((id) => !ids.has(id))
    for (let start = 0; start < gone.length; start += 200) await repository.removeIndex(gone.slice(start, start + 200))

    const settled = now() - env.indexQuietMs
    const due = eligible.filter((page) => {
      const state = states.get(page.id)
      if (!state) return page.updatedAt <= settled
      return (state.version !== page.updatedAt || state.model !== model)
        && page.updatedAt <= settled && state.nextAttemptAt <= now()
    })
    for (const page of due.slice(0, PAGES_PER_RUN)) {
      const startedAt = now()
      if (!await repository.claimIndex(page.id, startedAt, startedAt + LEASE_MS)) continue
      try {
        if (!await index(page.id)) return
      } catch (error) {
        const [entry] = await repository.indexEntries([page.id])
        const attempts = (entry?.attempts ?? 0) + 1
        if (entry) await repository.saveIndex({ ...entry, attempts, nextAttemptAt: now() + Math.min(60_000 * 2 ** attempts, MAX_RETRY_MS) })
        logger?.warn({ type: 'ai', action: 'index_failed', pageId: page.id, error: error instanceof AiError ? error.message : 'unexpected' })
      }
    }
  }

  let running: Promise<void> | null = null
  return {
    run() {
      running ??= reconcile().finally(() => { running = null })
      return running
    },

    async status() {
      const eligible = await wanted()
      const states = new Map((await repository.indexStates()).map((state) => [state.pageId, state]))
      return {
        pages: eligible.length,
        indexed: eligible.filter((page) => {
          const state = states.get(page.id)
          return state?.version === page.updatedAt && state.model === model
        }).length,
        failed: eligible.filter((page) => (states.get(page.id)?.attempts ?? 0) > 0).length,
      }
    },
  }
}
