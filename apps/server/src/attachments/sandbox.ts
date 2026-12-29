/**
 * Runs the extraction of one attachment in a separate process. When it has to
 * be stopped, the wiki only sees that this file has no text.
 */
import { join } from 'node:path'
import { ASSET_TEXT_REASONS, ASSET_TEXT_STATES } from '../db/schema-enums.ts'
import { runIsolated, scriptCommand } from '../utils/isolated-process.ts'
import { EXTRACTION_LIMITS } from './limits.ts'
import type { ExtractedText } from './result.ts'

export interface ExtractionProcessLimits {
  readonly timeoutMs: number
  readonly memoryBytes: number
}

export type AttachmentExtraction = ExtractedText & {
  /** SHA-256 of the file. Null when the process stopped before it had read everything. */
  readonly hash: string | null
}

export type ExtractAttachment = (file: Blob, mime: string, signal?: AbortSignal) => Promise<AttachmentExtraction>

const EXTRACTION_PROCESS = join(import.meta.dir, 'extraction-process.ts')
/** The most that JSON needs for the longest text. */
const MAX_OUTPUT_BYTES = EXTRACTION_LIMITS.characters * 6 + 4_096

const parseLine = (line: string | undefined): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(line ?? '')
    return value && typeof value === 'object' ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const memberOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  values.find((candidate) => candidate === value)

const CRASHED = { state: 'failed', reason: 'crash' } as const

/** The process has parsed an untrusted file, so its answer is checked like any other input. */
const parseResult = (line: string | undefined): ExtractedText => {
  const value = parseLine(line)
  const state = memberOf(ASSET_TEXT_STATES, value.state)
  if (state === 'done') {
    return typeof value.text === 'string' && value.text.length <= EXTRACTION_LIMITS.characters
      ? { state, reason: null, text: value.text, truncated: value.truncated === true }
      : CRASHED
  }
  return state && state !== 'pending' ? { state, reason: memberOf(ASSET_TEXT_REASONS, value.reason) ?? null } : CRASHED
}

const parseHash = (line: string | undefined): string | null => {
  const { hash } = parseLine(line)
  return typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) ? hash : null
}

const STOPPED = {
  timeout: { state: 'failed', reason: 'timeout' },
  memory: { state: 'too-large', reason: 'memory' },
} as const

export const createAttachmentExtractor = (
  limits: ExtractionProcessLimits,
  command: readonly string[] = scriptCommand(EXTRACTION_PROCESS),
): ExtractAttachment =>
  async (file, mime, signal) => {
    const { output, stopped } = await runIsolated([...command, mime], file, { ...limits, outputBytes: MAX_OUTPUT_BYTES }, signal)
    const [first, second] = output.split('\n')
    return { ...(stopped ? STOPPED[stopped] : parseResult(second)), hash: parseHash(first) }
  }
