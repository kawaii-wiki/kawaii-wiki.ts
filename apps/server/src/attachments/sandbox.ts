/**
 * Runs the extraction of one attachment in a separate process. A parser that
 * hangs, crashes or keeps asking for memory is stopped from outside; the wiki
 * only sees that this file has no text.
 *
 * The process gets the file on standard input and nothing else: no environment
 * (and so no secrets), no file name, no shell input made from user data.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ASSET_TEXT_REASONS, ASSET_TEXT_STATES } from '../db/schema-enums.ts'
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
const SHELL = '/bin/sh'
const MEMORY_CHECK_MS = 50
/** The most that JSON needs for the longest text. */
const MAX_OUTPUT_BYTES = EXTRACTION_LIMITS.characters * 6 + 4_096

/**
 * The kernel ends the process after this much processor time, also when the wiki
 * itself is gone and cannot stop it any more. Several threads may count at once.
 */
const withCpuLimit = (command: readonly string[], timeoutMs: number): string[] =>
  existsSync(SHELL)
    ? [SHELL, '-c', 'ulimit -c 0; ulimit -t "$0" && exec "$@"', String(Math.ceil(timeoutMs / 1_000) * 4 + 10), ...command]
    : [...command]

/** Memory in use, or null where the system does not tell (only Linux does). */
const residentBytes = (pid: number): number | null => {
  try {
    const kilobytes = /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]
    return kilobytes ? Number(kilobytes) * 1_024 : null
  } catch {
    return null
  }
}

const readLimited = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > MAX_OUTPUT_BYTES) break
    text += decoder.decode(chunk, { stream: true })
  }
  return text
}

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

export const createAttachmentExtractor = (
  limits: ExtractionProcessLimits,
  command: readonly string[] = [process.execPath, '--smol', EXTRACTION_PROCESS],
): ExtractAttachment =>
  async (file, mime, signal) => {
    const child = Bun.spawn(withCpuLimit([...command, mime], limits.timeoutMs), {
      cwd: import.meta.dir,
      env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      stdin: file,
      stdout: 'pipe',
      stderr: 'ignore',
      killSignal: 'SIGKILL',
      signal,
    })
    let stopped: ExtractedText | null = null
    const stop = (why: ExtractedText): void => {
      stopped ??= why
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop({ state: 'failed', reason: 'timeout' }), limits.timeoutMs)
    const memoryCheck = setInterval(() => {
      if ((residentBytes(child.pid) ?? 0) > limits.memoryBytes) stop({ state: 'too-large', reason: 'memory' })
    }, MEMORY_CHECK_MS)
    try {
      const [first, second] = (await readLimited(child.stdout)).split('\n')
      child.kill('SIGKILL')
      await child.exited
      return { ...(stopped ?? parseResult(second)), hash: parseHash(first) }
    } finally {
      clearTimeout(timer)
      clearInterval(memoryCheck)
    }
  }
