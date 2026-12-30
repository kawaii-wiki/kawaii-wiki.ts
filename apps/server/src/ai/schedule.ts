/** When the background work of the AI features runs: indexing pages and removing what is old. */
import type { StructuredLogger } from '../observability/logging.ts'
import { unrefTimer } from '../utils/timers.ts'
import type { AiEnv } from './env.ts'
import type { AiService } from './service.ts'

const SWEEP_INTERVAL_MS = 60 * 60_000
/** So that a server that restarts often removes old chats too. */
const FIRST_SWEEP_MS = 60_000

export const scheduleAiWork = ({ ai, env, logger, stopping }: {
  readonly ai: AiService
  readonly env: AiEnv | null
  readonly logger: StructuredLogger
  readonly stopping?: AbortSignal
}): { indexSoon(): void } => {
  const report = (action: string) => (error: unknown): void => {
    logger.warn({ type: 'ai', action, error: error instanceof Error ? error.message : String(error) })
  }
  const sweep = (): void => void ai.sweep().catch(report('sweep_failed'))
  const sweeper = setInterval(sweep, SWEEP_INTERVAL_MS)
  unrefTimer(sweeper)
  const firstSweep = setTimeout(sweep, FIRST_SWEEP_MS)
  unrefTimer(firstSweep)

  let pending: ReturnType<typeof setTimeout> | null = null
  const index = (): void => void ai.updateIndex().catch(report('index_failed'))
  const indexes = env?.embedding ? setInterval(index, env.indexIntervalMs) : null
  if (indexes) unrefTimer(indexes)

  stopping?.addEventListener('abort', () => {
    clearInterval(sweeper)
    clearTimeout(firstSweep)
    if (indexes) clearInterval(indexes)
    if (pending) clearTimeout(pending)
  }, { once: true })

  return {
    indexSoon() {
      if (!env?.embedding || pending || stopping?.aborted) return
      // Past the quiet period, so that the change that asked for it is taken up.
      pending = setTimeout(() => {
        pending = null
        index()
      }, env.indexQuietMs + 1_000)
      unrefTimer(pending)
    },
  }
}
