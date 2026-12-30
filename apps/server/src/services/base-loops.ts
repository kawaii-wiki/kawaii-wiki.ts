/**
 * Sub-items and dependencies may not lead back to where they started. The links of one such relation are a
 * graph from the storing side: from a row to its parent, or to what it waits for.
 */
import type { BaseLink, BaseLinkClear } from '../repositories/bases.ts'

export interface LinkChange {
  readonly add: readonly BaseLink[]
  readonly remove: readonly BaseLink[]
  readonly clear: readonly BaseLinkClear[]
}

const keyOf = ({ rowId, targetId }: BaseLink): string => `${rowId}/${targetId}`

/** The links of one property as they will be after a write. */
export const linksAfter = (links: readonly BaseLink[], { add, remove, clear }: LinkChange): BaseLink[] => {
  const gone = new Set(remove.map(keyOf))
  const emptied = new Set(clear.flatMap((cell) => cell.rowId === undefined ? [] : [cell.rowId]))
  const taken = new Set(clear.flatMap((cell) => cell.rowId === undefined ? [cell.targetId] : []))
  return [...links.filter((link) => !gone.has(keyOf(link)) && !emptied.has(link.rowId) && !taken.has(link.targetId)), ...add]
}

/** Whether one of `goals` can be reached from one of `starts`, over one link or more. Looks at each link once. */
const reaches = (links: ReadonlyMap<string, readonly string[]>, starts: readonly string[], goals: ReadonlySet<string>): boolean => {
  const open = [...starts]
  const found = new Set<string>()
  while (open.length) {
    const current = open.pop()!
    if (goals.has(current)) return true
    if (found.has(current)) continue
    found.add(current)
    for (const next of links.get(current) ?? []) open.push(next)
  }
  return false
}

/**
 * Whether a write to one row closes a loop through it. `links` are those after the write. A loop that was
 * there before, without the links that are added, does not count: it must not stop other changes.
 */
export const closesLoop = (links: readonly BaseLink[], rowId: string, added: readonly BaseLink[]): boolean => {
  const next = new Map<string, string[]>()
  for (const link of links) {
    const targets = next.get(link.rowId)
    if (targets) targets.push(link.targetId)
    else next.set(link.rowId, [link.targetId])
  }
  // What the row now leads to must not lead back to it, and what now leads to the row must not follow from it.
  const targets = added.filter((link) => link.rowId === rowId).map((link) => link.targetId)
  const sources = new Set(added.filter((link) => link.targetId === rowId).map((link) => link.rowId))
  return reaches(next, targets, new Set([rowId])) || (sources.size > 0 && reaches(next, next.get(rowId) ?? [], sources))
}
