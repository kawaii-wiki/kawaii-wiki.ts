/** What new rows of a Base can start from: which values a template holds, and which of them stay when it is saved. */
import { type BaseProperty, type Json, isEditableType } from '@kawaii-wiki/core'

export const TEMPLATE_LIMITS = { templates: 50, name: 200, title: 200, content: 100_000 } as const

type Values = Readonly<Record<string, Json>>

/** Files are not among them: the wiki could not tell that a template still uses one. */
export const canFill = ({ type }: Pick<BaseProperty, 'type'>): boolean => type === 'relation' || (isEditableType(type) && type !== 'file')

/** Values that name pages or rows, of which someone may be shown only some. */
export const namesPages = ({ type }: Pick<BaseProperty, 'type'>): boolean => type === 'relation' || type === 'page'

/**
 * What a template holds after someone saved it. `read` is what they were shown of what it held, and `sent`
 * what they saved. What they were not shown stays: values of hidden properties, and links to hidden pages.
 */
export const keepUnread = (
  stored: Values, read: Values, sent: Values, properties: readonly BaseProperty[], shown: readonly BaseProperty[],
): Record<string, Json> => {
  const result: Record<string, Json> = { ...sent }
  for (const [id, value] of Object.entries(stored)) {
    const property = properties.find((candidate) => candidate.id === id)
    // The values of a property that is gone go with it.
    if (!property) continue
    if (!shown.some((candidate) => candidate.id === id)) {
      result[id] = value
      continue
    }
    if (!namesPages(property)) continue
    const known = (read[id] ?? []) as string[]
    const hidden = (value as string[]).filter((item) => !known.includes(item))
    const given = (result[id] ?? []) as string[]
    // A cell that holds one row takes the one that was chosen.
    if (hidden.length && !(property.config.multiple === false && given.length)) result[id] = [...given, ...hidden]
  }
  return result
}
