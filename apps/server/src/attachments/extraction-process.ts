/**
 * Reads one attachment from standard input and writes its hash and then its
 * text, as two lines of JSON. `sandbox.ts` starts this file in a process of its own.
 */
import { writeFileSync } from 'node:fs'
import { setPriority } from 'node:os'
import { extractAttachmentText } from './extract.ts'

/** When memory runs out, the system must stop this process and not the wiki. */
const beFirstToGo = (): void => {
  try {
    setPriority(10)
    writeFileSync('/proc/self/oom_score_adj', '1000')
  } catch {
    // Not Linux, or not allowed. The limits of the parent process still hold.
  }
}

const writeLine = async (value: unknown): Promise<void> => {
  await Bun.write(Bun.stdout, `${JSON.stringify(value)}\n`)
}

beFirstToGo()
const bytes = await Bun.stdin.bytes()
await writeLine({ hash: new Bun.CryptoHasher('sha256').update(bytes).digest('hex') })
await writeLine(await extractAttachmentText(bytes, process.argv[2] ?? ''))
process.exit(0)
