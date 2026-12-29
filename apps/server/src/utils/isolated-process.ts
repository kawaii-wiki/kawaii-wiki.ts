/**
 * Runs a script of ours that parses an untrusted file in a separate process. A
 * parser that hangs, crashes or keeps asking for memory is stopped from outside.
 *
 * The process gets the file on standard input and nothing else: no environment
 * (and so no secrets) and no shell input made from user data.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface IsolatedProcessLimits {
  readonly timeoutMs: number
  readonly memoryBytes: number
  readonly outputBytes: number
}

export interface IsolatedProcessResult {
  /** Standard output, cut off at the limit. */
  readonly output: string
  /** Which limit ended the process, or null when it ended by itself. */
  readonly stopped: 'timeout' | 'memory' | null
}

const SHELL = '/bin/sh'
const MEMORY_CHECK_MS = 50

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

const readLimited = async (stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> => {
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > maxBytes) break
    text += decoder.decode(chunk, { stream: true })
  }
  return text
}

/** The command that runs a TypeScript file of the server with this runtime. */
export const scriptCommand = (script: string): readonly string[] => [process.execPath, '--smol', script]

export const runIsolated = async (
  command: readonly string[],
  input: Blob,
  limits: IsolatedProcessLimits,
  signal?: AbortSignal,
): Promise<IsolatedProcessResult> => {
  const child = Bun.spawn(withCpuLimit(command, limits.timeoutMs), {
    cwd: dirname(import.meta.dir),
    env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    stdin: input,
    stdout: 'pipe',
    stderr: 'ignore',
    killSignal: 'SIGKILL',
    signal,
  })
  let stopped: IsolatedProcessResult['stopped'] = null
  const stop = (why: NonNullable<IsolatedProcessResult['stopped']>): void => {
    stopped ??= why
    child.kill('SIGKILL')
  }
  const timer = setTimeout(() => stop('timeout'), limits.timeoutMs)
  const memoryCheck = setInterval(() => {
    if ((residentBytes(child.pid) ?? 0) > limits.memoryBytes) stop('memory')
  }, MEMORY_CHECK_MS)
  try {
    const output = await readLimited(child.stdout, limits.outputBytes)
    child.kill('SIGKILL')
    await child.exited
    return { output, stopped }
  } finally {
    clearTimeout(timer)
    clearInterval(memoryCheck)
  }
}
