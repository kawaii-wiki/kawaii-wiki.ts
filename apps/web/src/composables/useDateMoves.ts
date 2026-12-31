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
import type { DateValues } from '@/lib/baseDates'
import type { BaseState } from './useBase'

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

interface Saving {
  target: DateValues
  confirmed: DateValues
  readonly done: Promise<boolean>
}

const same = (one: Json | undefined, other: Json | undefined): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null)

const only = (values: Readonly<Record<string, Json>>, keys: readonly string[]): DateValues =>
  Object.fromEntries(keys.map((key) => [key, values[key] ?? null]))

export const useDateMoves = (state: Pick<BaseState, 'showValues' | 'writeValues'>) => {
  const saving = new Map<string, Saving>()
  const done = shallowRef<readonly DateMove[]>([])
  /** What was done last, to be said aloud: a move, or one taken back. */
  const last = shallowRef<{ readonly row: BaseRowView; readonly undone: boolean } | null>(null)

  const forget = (rowId: string): void => {
    done.value = done.value.filter(({ row }) => row.id !== rowId)
    if (last.value?.row.id === rowId) last.value = null
  }
  const withValues = (row: BaseRowView, values: DateValues): BaseRowView => ({ ...row, values: { ...row.values, ...values } })

  /** `expected` are the values that the person saw, and that the save must find. */
  const send = (rowId: string, values: DateValues, expected: DateValues): Promise<boolean> => {
    const running = saving.get(rowId)
    if (running) {
      running.target = { ...running.target, ...values }
      running.confirmed = { ...expected, ...running.confirmed }
      state.showValues(rowId, values)
      return running.done
    }
    let finish: (saved: boolean) => void = () => {}
    const job: Saving = { target: values, confirmed: expected, done: new Promise((resolve) => { finish = resolve }) }
    saving.set(rowId, job)
    void (async () => {
      for (;;) {
        const sent = job.target
        const saved = await state.writeValues(rowId, sent, only(job.confirmed, Object.keys(sent)))
        if (!saved) {
          state.showValues(rowId, job.confirmed)
          forget(rowId)
          saving.delete(rowId)
          return finish(false)
        }
        job.confirmed = { ...job.confirmed, ...only(saved.values, Object.keys(sent)) }
        if (job.target === sent) break
        state.showValues(rowId, job.target)
      }
      saving.delete(rowId)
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
    last.value = { row: record.row, undone: false }
    return send(row.id, after, before)
  }

  const undo = async (): Promise<boolean> => {
    const record = done.value.at(-1)
    if (!record) return false
    done.value = done.value.slice(0, -1)
    last.value = { row: withValues(record.row, record.before), undone: true }
    return await send(record.row.id, record.before, record.after)
  }

  return { move, undo, last, canUndo: computed(() => done.value.length > 0) }
}

export type DateMoves = ReturnType<typeof useDateMoves>
