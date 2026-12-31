/**
 * Writing the rows of a sprint over to the next one, and taking that back. The rows are written one by
 * one, each only while it is still as it was seen, so that nothing that somebody else did in the meantime
 * is written over. What was not reached stays where it is, and carrying over again picks it up.
 */
import { shallowRef } from 'vue'
import type { Json } from '@kawaii-wiki/core'
import { Api, ApiClientError } from '@/lib/api'
import { friendlyError } from '@/lib/friendlyErrors'

export interface CarriedRow {
  readonly id: string
  /** The sprint of the row before and after. */
  readonly before: Json
  readonly after: Json
  /** What else has to be as it was seen for the row to be carried: that it is not finished. */
  readonly unfinished: Readonly<Record<string, Json>>
}

export interface CarryPlan {
  readonly baseId: string
  /** The property that tells the sprint. */
  readonly property: string
  /** The names of the two sprints, as they are told to the person. */
  readonly from: string
  readonly to: string
  readonly rows: readonly CarriedRow[]
}

export interface CarryOver extends CarryPlan {
  readonly phase: 'carrying' | 'carried' | 'undoing' | 'undone'
  /** How many of the rows that are being written are written or given up. */
  readonly done: number
  readonly total: number
  /** The rows that are in the new sprint because of this, and can be taken back. */
  readonly moved: readonly CarriedRow[]
  /** How many are in the new sprint after carrying, or were put back by the last undo. */
  readonly written: number
  /** Rows that were left as they are, because they changed meanwhile or may not be changed. */
  readonly left: number
  /** Rows that were not tried, because it was stopped or the server could not be reached. */
  readonly untried: number
  /** Why the last row that could not be written was not. */
  readonly reason: string
}

export interface CarryOverHost {
  /** Holds back reading the rows again while many are written one after the other, until what it returns is called. */
  hold(): () => void
}

/** A refusal of this row alone: the others can still be written. Anything else would fail them all. */
const onlyThisRow = (cause: unknown): boolean =>
  cause instanceof ApiClientError && cause.status !== undefined && [403, 404, 409, 422].includes(cause.status)

export const useCarryOver = ({ hold }: CarryOverHost) => {
  const current = shallowRef<CarryOver | null>(null)
  let stopping = false
  let running = false
  /** Leaving the page would stop halfway: the browser asks first. */
  const warn = (event: BeforeUnloadEvent): void => event.preventDefault()

  const write = async (job: CarryOver, rows: readonly CarriedRow[], one: (row: CarriedRow) => Promise<unknown>) => {
    stopping = false
    running = true
    const release = hold()
    window.addEventListener('beforeunload', warn)
    const written: CarriedRow[] = []
    let tried = 0
    let left = 0
    let reason = ''
    try {
      for (const row of rows) {
        if (stopping) break
        try {
          await one(row)
          written.push(row)
        } catch (cause) {
          reason = friendlyError(cause)
          if (!onlyThisRow(cause)) break
          left += 1
        }
        tried += 1
        current.value = { ...job, done: tried }
      }
    } finally {
      window.removeEventListener('beforeunload', warn)
      running = false
      release()
    }
    return { written, left, untried: rows.length - tried, reason }
  }

  /** Writes what is left of a plan, after what of it was moved and left before. */
  const run = async (plan: CarryPlan, rows: readonly CarriedRow[], moved: readonly CarriedRow[], leftBefore: number): Promise<void> => {
    const job: CarryOver = { ...plan, rows: plan.rows, phase: 'carrying', done: 0, total: rows.length, moved: [], written: 0, left: 0, untried: 0, reason: '' }
    current.value = job
    const result = await write(job, rows, (row) => Api.bases.updateRow(plan.baseId, row.id, {
      values: { [plan.property]: row.after }, expected: { [plan.property]: row.before, ...row.unfinished },
    }))
    const all = [...moved, ...result.written]
    current.value = {
      ...job, phase: 'carried', done: rows.length - result.untried, moved: all, written: all.length,
      left: leftBefore + result.left, untried: result.untried, reason: result.reason,
    }
  }

  return {
    current,
    /** Carries the rows over. Nothing happens while another run is going. */
    async carry(plan: CarryPlan): Promise<void> {
      if (!running && plan.rows.length) await run(plan, plan.rows, [], 0)
    },
    /** Goes on with the rows that a stopped or interrupted run did not reach. */
    async resume(): Promise<void> {
      const before = current.value
      if (running || before?.phase !== 'carried' || !before.untried) return
      await run(before, before.rows.slice(before.rows.length - before.untried), before.moved, before.left)
    },
    /** Puts back the rows that are still as the carry-over left them. */
    async undo(): Promise<void> {
      const before = current.value
      if (running || !before?.moved.length) return
      const rows = before.moved
      const job: CarryOver = { ...before, phase: 'undoing', done: 0, total: rows.length, written: 0, left: 0, untried: 0, reason: '' }
      current.value = job
      const { written, left, untried, reason } = await write(job, rows, (row) => Api.bases.updateRow(before.baseId, row.id, {
        values: { [before.property]: row.before }, expected: { [before.property]: row.after },
      }))
      // What was not reached can be taken back by trying once more.
      current.value = { ...job, phase: 'undone', done: rows.length - untried, moved: rows.slice(rows.length - untried), written: written.length, left, untried, reason }
    },
    stop(): void { stopping = true },
    dismiss(): void { if (!running) current.value = null },
  }
}

export type CarryOvers = ReturnType<typeof useCarryOver>
