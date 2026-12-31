/**
 * Limits on what AI costs: how many requests run at once, and how many a person,
 * the whole site and indexing make in a day. Counts are stored before the
 * provider is called, so requests that arrive together all count.
 */
import { type AppError, type Result, err, ok, rateLimited } from '@kawaii-wiki/core'
import type { AiRepository, AiUsageKind, AiUsageStatus } from '../repositories/ai.ts'
import type { AiEnv } from './env.ts'

const DAY_MS = 24 * 60 * 60 * 1000
const PER_USER_AT_ONCE = 2

export interface AiTokens {
  readonly inputTokens: number | null
  readonly outputTokens: number | null
}

export interface AiSpend {
  /** Records how it went and frees the place. Calling it again changes nothing. */
  finish(status: AiUsageStatus, tokens?: Partial<AiTokens>): Promise<void>
}

export interface AiLimits {
  begin(userId: string | null, kind: AiUsageKind, provider: string, model: string): Promise<Result<AiSpend, AppError>>
}

export const createAiLimits = (env: AiEnv, repository: AiRepository, now: () => number = Date.now): AiLimits => {
  let running = 0
  const perUser = new Map<string, number>()

  return {
    async begin(userId, kind, provider, model) {
      // Indexing runs one request at a time and has its own budget.
      if (userId) {
        if (running >= env.concurrency || (perUser.get(userId) ?? 0) >= PER_USER_AT_ONCE) {
          return err(rateLimited('Too many AI requests are running; try again in a moment'))
        }
        running += 1
        perUser.set(userId, (perUser.get(userId) ?? 0) + 1)
      }
      const id = crypto.randomUUID()
      const startedAt = now()
      let isOpen = true
      const release = (): void => {
        if (!userId || !isOpen) return
        running -= 1
        const left = (perUser.get(userId) ?? 1) - 1
        if (left > 0) perUser.set(userId, left)
        else perUser.delete(userId)
      }
      const spend: AiSpend = {
        async finish(status, tokens = {}) {
          if (!isOpen) return
          release()
          isOpen = false
          await repository.finishUsage(id, {
            status,
            durationMs: now() - startedAt,
            inputTokens: tokens.inputTokens ?? null,
            outputTokens: tokens.outputTokens ?? null,
          })
        },
      }
      try {
        await repository.insertUsage({
          id, userId, kind, provider, model, createdAt: startedAt,
          durationMs: null, inputTokens: null, outputTokens: null, status: 'pending',
        })
        const since = startedAt - DAY_MS
        const exceeded = userId
          ? await repository.countUsage(since, { userId }) > env.userDailyRequests
            || await repository.countUsage(since, 'requests') > env.dailyRequests
          : await repository.countUsage(since, 'index') > env.dailyIndexRequests
        if (exceeded) {
          await spend.finish('refused')
          return err(rateLimited('The daily limit of AI requests is used up; try again tomorrow'))
        }
      } catch (error) {
        release()
        isOpen = false
        throw error
      }
      return ok(spend)
    },
  }
}
