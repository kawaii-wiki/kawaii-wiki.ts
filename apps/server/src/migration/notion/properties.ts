/**
 * The values of the properties of a page in a database, as words. They stand at
 * the top of a row whose database does not come with it, and in the cells of a
 * Base where a property has no kind of its own.
 * https://developers.notion.com/reference/page-property-values
 */
import type { Inline } from '../confluence/ir.ts'
import { safeUrl } from '../confluence/urls.ts'
import { type Json, jsonOf, listOf, stringOf } from './client.ts'
import { notionId } from './ids.ts'
import { linkTo, type Note, pageReference, textOf } from './model.ts'
import { richText } from './rich-text.ts'

export interface PropertyContext {
  readonly note: Note
  /** The name of a person, as far as the connection may read it. */
  person(value: unknown): string
  /** The title of a page that the reading knows of. */
  titleOf(id: string): string | undefined
  /** Takes a file of Notion into the import, and gives what stands for it. */
  hosted(propertyId: string, name: string, url: string, index: number): string
  /**
   * Whether values that Notion computes from other pages are copied. Who may see
   * those pages is not known, so they are not without the word of an administrator.
   */
  readonly computed: boolean
}

const joined = (parts: ReadonlyArray<readonly Inline[]>): Inline[] =>
  parts.filter((part) => part.length).flatMap((part, index) => [...(index ? [textOf(', ')] : []), ...part])

const words = (value: string): Inline[] => (value ? [textOf(value)] : [])

/** What the words say, without their marks. */
export const shownText = (inlines: readonly Inline[]): string => inlines.map((inline) => {
  switch (inline.t) {
    case 'text':
    case 'status':
    case 'date':
    case 'math': return inline.v
    case 'break': return '\n'
    case 'image': return inline.alt
    case 'note': return ''
    default: return shownText(inline.c)
  }
}).join('')

const dates = (value: unknown): Inline[] => {
  const { start, end } = jsonOf(value)
  const day = (date: string): Inline => ({ t: 'date', v: date.slice(0, 10) })
  return stringOf(start) ? [day(stringOf(start)), ...(stringOf(end) ? [textOf(' – '), day(stringOf(end))] : [])] : []
}

const address = (value: string): Inline[] => {
  const url = value ? safeUrl(value) : null
  return url ? [linkTo(url, [textOf(value)])] : words(value)
}

const computed = (value: Json, context: PropertyContext, depth: number): Inline[] => {
  const type = stringOf(value.type)
  const data = value[type]
  if (type === 'string') return words(stringOf(data))
  if (type === 'number') return words(typeof data === 'number' ? String(data) : '')
  if (type === 'boolean') return words(typeof data === 'boolean' ? (data ? '☑' : '☐') : '')
  if (type === 'date') return dates(data)
  if (type === 'array' && depth === 0) return joined(listOf(data).map((part) => propertyValue(part, context, depth + 1)))
  return []
}

export const propertyValue = (property: Json, context: PropertyContext, depth = 0): Inline[] => {
  const type = stringOf(property.type)
  const value = property[type]
  switch (type) {
    case 'title':
    case 'rich_text': return richText(value, context.note)
    case 'number': return words(typeof value === 'number' ? String(value) : '')
    case 'select':
    case 'status': return words(stringOf(jsonOf(value).name))
    case 'multi_select': return words(listOf(value).map((option) => stringOf(option.name)).filter(Boolean).join(', '))
    case 'date': return dates(value)
    case 'checkbox': return words(value === true ? '☑' : '☐')
    case 'url': return address(stringOf(value))
    case 'email': {
      const mail = stringOf(value)
      const url = mail ? safeUrl(`mailto:${mail}`) : null
      return url ? [linkTo(url, [textOf(mail)])] : words(mail)
    }
    case 'phone_number': return words(stringOf(value))
    case 'people': return words(listOf(value).map((person) => context.person(person)).filter(Boolean).join(', '))
    case 'created_by':
    case 'last_edited_by': return words(context.person(value))
    case 'created_time':
    case 'last_edited_time': return dates({ start: value })
    case 'unique_id': {
      const { prefix, number } = jsonOf(value)
      return typeof number === 'number' ? words(stringOf(prefix) ? `${stringOf(prefix)}-${number}` : String(number)) : []
    }
    case 'verification': return words(stringOf(jsonOf(value).state))
    case 'place': return words([stringOf(jsonOf(value).name), stringOf(jsonOf(value).address)].filter(Boolean).join(', '))
    case 'files':
      return joined(listOf(value).map((file, index) => {
        const source = stringOf(file.type)
        const link = stringOf(jsonOf(file[source]).url)
        const name = stringOf(file.name) || `file-${index + 1}`
        if (source !== 'external' && link) return [linkTo(context.hosted(stringOf(property.id), name, link, index), [textOf(name)])]
        const url = link ? safeUrl(link) : null
        return url ? [linkTo(url, [textOf(name)])] : words(name)
      }))
    case 'relation':
      return joined(listOf(value).map((related) => {
        const id = notionId(related.id)
        return id ? [linkTo(pageReference(id), [textOf(context.titleOf(id) ?? 'Related page')])] : []
      }))
    case 'formula':
    case 'rollup': {
      if (context.computed) return computed(jsonOf(value), context, depth)
      context.note('lossy', 'notion-computed-omitted', 'Formulas and rollups are computed from other pages, so their values are not copied.')
      return []
    }
    case 'button': return []
    default: {
      const name = type.replace(/[^\w -]/g, '').slice(0, 60) || 'unknown'
      context.note('unsupported', 'notion-property-unknown', `A kind of property that this importer does not know is left out: ${name}`)
      return []
    }
  }
}
