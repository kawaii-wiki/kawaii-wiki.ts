/**
 * Carrying the unfinished rows of one sprint over to the next: which properties can tell a sprint and
 * whether something is finished, which rows are meant, and what their sprint becomes.
 */
import { type BaseProperty, type Filter, type Json, optionsOf } from '@kawaii-wiki/core'

const SPRINT = /sprint|iteration|milestone|cycle|スプリント|イテレーション|マイルストーン/i

/** A choice, several choices, or a link to the rows of another Base. Not what orders the rows themselves. */
export const sprintProperties = (properties: readonly BaseProperty[]): BaseProperty[] =>
  properties.filter(({ type, config }) => type === 'select' || type === 'multi_select' || (type === 'relation' && !config.relation?.role))

/** What tells that a row is finished: a status, or else a checkbox. */
export const doneProperties = (properties: readonly BaseProperty[]): BaseProperty[] =>
  [...properties.filter(({ type }) => type === 'status'), ...properties.filter(({ type }) => type === 'checkbox')]

/** The one that is meant, where its name says so or there is no other. */
export const likelySprint = (candidates: readonly BaseProperty[]): BaseProperty | undefined =>
  candidates.find(({ name }) => SPRINT.test(name)) ?? (candidates.length === 1 ? candidates[0] : undefined)

/** Whether there is no doubt which property tells the sprint: there is one, or one is named like it. */
export const obviousSprint = (candidates: readonly BaseProperty[]): boolean =>
  candidates.length === 1 || candidates.filter(({ name }) => SPRINT.test(name)).length === 1

const doneOptions = (property: BaseProperty): string[] => optionsOf(property).filter(({ group }) => group === 'done').map(({ id }) => id)

/** The rows of a sprint that are not finished. A row without a status, or with an unchecked box, is not. */
export const unfinishedIn = (sprint: BaseProperty, from: string, done: BaseProperty): Filter => {
  const inSprint: Filter = { property: sprint.id, operator: sprint.type === 'select' ? 'is' : 'contains', value: from }
  if (done.type === 'checkbox') return { and: [inSprint, { property: done.id, operator: 'is', value: false }] }
  const finished = doneOptions(done)
  return finished.length ? { and: [inSprint, { property: done.id, operator: 'none_of', value: finished }] } : inSprint
}

/** The value of the sprint of a row after it is carried over. Other sprints that it is in stay. */
export const carriedValue = (sprint: BaseProperty, value: Json, from: string, to: string): Json => {
  if (sprint.type === 'select') return to
  if (sprint.type === 'relation' && sprint.config.multiple === false) return [to]
  const list = (value ?? []) as readonly string[]
  const at = list.indexOf(from)
  const others = list.filter((id) => id !== from && id !== to)
  others.splice(at < 0 ? others.length : Math.min(at, others.length), 0, to)
  return others
}

/** The sprint that a view is narrowed to, which is likely the one that is ending. */
export const shownSprint = (filter: Filter | null | undefined, sprint: string): string | undefined => {
  if (!filter) return undefined
  if ('or' in filter) return undefined
  if ('and' in filter) return filter.and.map((part) => shownSprint(part, sprint)).find((found) => found !== undefined)
  if (filter.property !== sprint || !['is', 'contains', 'any_of'].includes(filter.operator)) return undefined
  const value = Array.isArray(filter.value) && filter.value.length === 1 ? filter.value[0] : filter.value
  return typeof value === 'string' ? value : undefined
}
