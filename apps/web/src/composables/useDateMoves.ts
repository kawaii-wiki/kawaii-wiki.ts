/**
 * Saving the dates that a person drags or nudges, and taking that back.
 *
 * A row is shown where it was put at once. While it is being saved, further moves of it wait and only
 * the last one is sent, so that somebody who presses a key five times does not race themselves. Each
 * save names the dates it replaces: when somebody else changed them in the meantime, nothing is written
 * over, the row is read again and the move is gone from the list of what can be taken back.
 */
import { computed, shallowRef } from 'vue'
import type { Json } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'
import type { DateValues } from '@/lib/baseDates'

/** Moves of one row that follow each other this closely are taken back together. */
const TOGETHER = 1_500
const KEPT = 30

export interface DateMove {
  /** The row as the move left it. */
  readonly row: BaseRowView
  readonly before: DateValues
  readonly after: DateValues
  readonly at: number
}

/** What happened last, to be told to the person. */
export interface DateNews {
  readonly kind: 'moved' | 'putBack' | 'failed'
  /** The row as it is now, and as it was before. */
  readonly row: BaseRowView
  readonly before: BaseRowView
  /** Why it was not saved, where the person can do something about it. */
  readonly reason?: string
}

/** What saving needs of a Base. Named here, since the state of a Base holds these moves itself. */
interface Values {
  showValues(rowId: string, values: Record<string, Json>): void
  writeValues(rowId: string, values: Record<string, Json>, expected: Record<string, Json>): Promise<BaseRowView | null>
}

interface Saving {
  target: DateValues
  confirmed: DateValues
  readonly done: Promise<boolean>
}

/** A refusal says why. A lost connection or a fault of the server says nothing that helps. */
const reasonFor = (cause: unknown): string => {
  const status = (cause as { status?: number } | null)?.status
  return status && status < 500 ? friendlyError(cause) : ''
}

const same = (one: Json | undefined, other: Json | undefined): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null)

const only = (values: Readonly<Record<string, Json>>, keys: readonly string[]): DateValues =>
  Object.fromEntries(keys.map((key) => [key, values[key] ?? null]))

export const useDateMoves = (state: Values) => {
  const saving = new Map<string, Saving>()
  const done = shallowRef<readonly DateMove[]>([])
  const news = shallowRef<DateNews | null>(null)
  /** How many rows are on their way to the server. */
  const unsaved = shallowRef(0)

  const withValues = (row: BaseRowView, values: DateValues): BaseRowView => ({ ...row, values: { ...row.values, ...values } })

  const failed = (row: BaseRowView, reason: string): void => {
    done.value = done.value.filter((move) => move.row.id !== row.id)
    news.value = { kind: 'failed', row, before: row, reason }
  }

  /** `expected` are the values that the person saw, and that the save must find. */
  const send = (row: BaseRowView, values: DateValues, expected: DateValues): Promise<boolean> => {
    const running = saving.get(row.id)
    if (running) {
      running.target = { ...running.target, ...values }
      running.confirmed = { ...expected, ...running.confirmed }
      state.showValues(row.id, values)
      return running.done
    }
    let finish: (saved: boolean) => void = () => {}
    const job: Saving = { target: values, confirmed: expected, done: new Promise((resolve) => { finish = resolve }) }
    saving.set(row.id, job)
    unsaved.value += 1
    void (async () => {
      for (;;) {
        const sent = job.target
        let saved: BaseRowView | null = null
        let reason = ''
        try {
          saved = await state.writeValues(row.id, sent, only(job.confirmed, Object.keys(sent)))
        } catch (cause) {
          reason = reasonFor(cause)
        }
        if (!saved) {
          state.showValues(row.id, job.confirmed)
          failed(row, reason)
          saving.delete(row.id)
          unsaved.value -= 1
          return finish(false)
        }
        job.confirmed = { ...job.confirmed, ...only(saved.values, Object.keys(sent)) }
        if (job.target === sent) break
        state.showValues(row.id, job.target)
      }
      saving.delete(row.id)
      unsaved.value -= 1
      finish(true)
    })()
    return job.done
  }

  const move = (row: BaseRowView, values: DateValues | null): Promise<boolean> => {
    if (!values) return Promise.resolve(true)
    const changed = Object.entries(values).filter(([key, value]) => !same(row.values[key], value))
    if (!changed.length) return Promise.resolve(true)
    const after = Object.fromEntries(changed)
    const before = only(row.values, Object.keys(after))
    const now = Date.now()
    const previous = done.value.at(-1)
    // Not when the row is no longer as that move left it: undoing both would undo somebody else's change too.
    const joins = previous?.row.id === row.id && now - previous.at < TOGETHER
      && Object.entries(previous.after).every(([key, value]) => same(row.values[key], value))
    const record: DateMove = joins
      ? { row: withValues(row, after), before: { ...before, ...previous.before }, after: { ...previous.after, ...after }, at: now }
      : { row: withValues(row, after), before, after, at: now }
    done.value = [...joins ? done.value.slice(0, -1) : done.value.slice(1 - KEPT), record]
    news.value = { kind: 'moved', row: record.row, before: withValues(record.row, record.before) }
    return send(row, after, before)
  }

  const undo = async (): Promise<boolean> => {
    const record = done.value.at(-1)
    if (!record) return false
    done.value = done.value.slice(0, -1)
    news.value = { kind: 'putBack', row: withValues(record.row, record.before), before: record.row }
    return await send(record.row, record.before, record.after)
  }

  return {
    move,
    undo,
    news,
    busy: computed(() => unsaved.value > 0),
    /** The row that taking back would move next. */
    nextUndo: computed(() => done.value.at(-1)?.row ?? null),
    dismiss(): void { news.value = null },
    /** Forgets everything, for another Base. */
    clear(): void {
      done.value = []
      news.value = null
    },
  }
}

export type DateMoves = ReturnType<typeof useDateMoves>
