/**
 * What a calendar and a timeline share about rows that are moved along the days: saving and taking
 * back, the focus and the days shown following the row, and the dialog for choosing dates.
 */
import { type ComputedRef, type Ref, shallowRef } from 'vue'
import type { BaseProperty } from '@kawaii-wiki/core'
import type { BaseRowView } from '@/lib/api'
import { type DateValues, canMoveDates } from '@/lib/baseDates'
import { type DayRange, rowDays } from '@/lib/baseLayouts'
import type { BaseState } from './useBase'
import { useDateMoves } from './useDateMoves'
import { useFollowFocus } from './useFollowFocus'

export interface MovableDatesOptions {
  readonly state: BaseState
  readonly root: Ref<HTMLElement | null>
  readonly date: ComputedRef<BaseProperty | undefined>
  readonly end?: ComputedRef<BaseProperty | undefined>
  /** The days that are on screen. */
  readonly range: ComputedRef<DayRange>
  readonly timeZone: string
  /** Changes when rows may have moved on the page, and lost the focus by it. */
  readonly changes: () => unknown
  /** The element of a row, which takes the focus when what had it is gone. */
  readonly element: (rowId: string) => string
}

export const useMovableDates = ({ state, root, date, end, range, timeZone, changes, element }: MovableDatesOptions) => {
  const moves = useDateMoves(state)
  const follow = useFollowFocus(root, changes)
  const movable = (row: BaseRowView): boolean => Boolean(date.value) && canMoveDates(row, date.value!)
  const daysOfRow = (row: BaseRowView): DayRange | null => date.value ? rowDays(row, date.value, end?.value, timeZone) : null

  /** A row that is now on days outside those shown is followed there. */
  const reveal = (row: BaseRowView): void => {
    const days = daysOfRow(row)
    if (days && (days.to < range.value.from || days.from > range.value.to)) state.showDates(days.from)
  }

  /** Moves a row, and leaves the focus on what `focus` names. */
  const save = (row: BaseRowView, values: DateValues | null, focus: string = element(row.id)): void => {
    if (!values) return
    void moves.move(row, values)
    follow.to(focus)
  }

  const takeBack = (): void => {
    const next = moves.nextUndo.value
    if (!next) return
    void moves.undo()
    reveal(moves.news.value!.row)
    // With nothing left to take back, the button goes away: the focus goes to the row it was about.
    if (!moves.nextUndo.value) follow.to(element(next.id))
  }

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Tab') return follow.stop()
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z' || !moves.nextUndo.value) return
    if (event.target instanceof Element && event.target.closest('input, select, textarea')) return
    event.preventDefault()
    takeBack()
  }

  /** The row whose dates are being chosen in the dialog. */
  const dated = shallowRef<BaseRowView | null>(null)
  const closeDates = (): void => {
    const id = dated.value?.id
    dated.value = null
    if (id) follow.to(`[data-dates="${CSS.escape(id)}"]`)
  }
  const saveDates = (values: DateValues | null): void => {
    const row = dated.value
    if (!row || !values) return
    void moves.move(row, values)
    reveal({ ...row, values: { ...row.values, ...values } })
  }

  return { moves, follow, movable, save, takeBack, onKey, dated, closeDates, saveDates }
}
