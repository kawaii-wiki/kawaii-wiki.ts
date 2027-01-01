/**
 * What the columns and cells of a Base become in a Notion data source, and how
 * a value that was sent is compared with the value that Notion gives back.
 * What does not carry over is told as a remark, before anything is written.
 * https://developers.notion.com/reference/property-object
 */
import {
  type BaseProperty, type DateValue, type Json, type SelectOption, computedText, instantOf, optionsOf,
} from '@kawaii-wiki/core'
import { CURRENCIES, nameIn } from '../migration/notion/schema.ts'
import { MARKER_COLUMN } from '../migration/notion/sent.ts'

/** A query of Notion gives 10,000 rows at most, and every row sent has to be found again. */
export const MAX_ROWS = 9_999

const TEXT_PIECE = 2_000
const TEXT_PIECES = 100
const LIST = 100
const MAX_URL = 2_000
const MAX_SHORT = 200

export type NotionKind =
  | 'title' | 'rich_text' | 'number' | 'select' | 'status' | 'multi_select' | 'date' | 'people' | 'checkbox'
  | 'url' | 'email' | 'phone_number' | 'relation'

export type RemarkCode =
  /** The column goes as text, because: */
  | 'people-unknown' | 'files-as-names' | 'links-as-text' | 'relation-target-not-sent'
  /** The column loses something: */
  | 'computed-values' | 'record-values' | 'button-omitted' | 'relation-one-way' | 'options-renamed' | 'unknown-type'
  /** Cells lose something: */
  | 'values-cut' | 'values-errors'
  /** About a database that is there already, and about who can see what was sent. */
  | 'column-not-added' | 'limited-columns' | 'pictures-left-out'

export interface Remark {
  readonly code: RemarkCode
  readonly column?: string
  readonly count?: number
  readonly names?: readonly string[]
}

export interface Column {
  /** The id of the property here; `title` for the titles of the rows. */
  readonly property: string
  /** Its name in Notion. */
  readonly name: string
  readonly kind: NotionKind
  /** The configuration of the property in Notion, to make the column with. */
  readonly config: Record<string, unknown>
  /** For a relation: the Base whose database holds the linked rows. */
  readonly target?: string
  /** The names of the options in Notion, by their id here. */
  readonly options?: ReadonlyMap<string, string>
}

export interface SendRow {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly createdAt: number
  readonly createdBy: string | null
  readonly updatedAt: number
  readonly updatedBy: string | null
  readonly values: Readonly<Record<string, Json>>
  readonly errors?: Readonly<Record<string, string>>
}

export interface Lookups {
  readonly user: (id: string) => string | undefined
  /** The account of Notion of somebody here. */
  readonly notionUser: (id: string) => string | undefined
  /** A linked page that the sender may read. */
  readonly page: (id: string) => { readonly title: string; readonly path: string } | undefined
  readonly file: (id: string) => string | undefined
  /** The public address of this wiki. */
  readonly origin: string
}

export interface Cell {
  /** The value as Notion takes it, or null when the cell is empty. A relation holds the ids of rows here. */
  readonly value: Record<string, unknown> | null
  /** Part of it does not fit what Notion takes. */
  readonly cut: boolean
}

const STATUS_NAMES = { todo: 'To-do', doing: 'In progress', done: 'Complete' } as const

const currencyFormat = (code: string | undefined): string | undefined =>
  Object.entries(CURRENCIES).find(([, known]) => known === code)?.[0]

const numberFormatOf = ({ config }: BaseProperty): string => {
  if (config.numberFormat === 'comma') return 'number_with_commas'
  if (config.numberFormat === 'percent') return 'percent'
  if (config.numberFormat === 'currency') return currencyFormat(config.currency) ?? 'number'
  return 'number'
}

/** Notion takes no comma in the name of an option, and no two names that differ by case alone. */
const optionNames = (options: readonly SelectOption[]): { names: Map<string, string>; renamed: number } => {
  const taken = new Set<string>()
  const names = new Map<string, string>()
  let renamed = 0
  for (const option of options) {
    const wanted = option.name.replaceAll(',', '，')
    let name = wanted
    for (let number = 2; taken.has(name.toLowerCase()); number += 1) name = `${wanted.slice(0, 95)} ${number}`
    if (name !== option.name) renamed += 1
    taken.add(name.toLowerCase())
    names.set(option.id, name)
  }
  return { names, renamed }
}

export interface PlanContext {
  /** Whether the database of another Base, or of this one, is there to link to. */
  readonly linkable: (baseId: string) => boolean
  readonly baseName: (baseId: string) => string | undefined
  /** The names of the people of a column who have no account in the Notion workspace. */
  readonly unknownPeople: (propertyId: string) => readonly string[]
}

const computedKind = (property: BaseProperty): NotionKind => {
  const result = property.config.formula?.result ?? property.config.rollup?.result
  return result === 'number' || result === 'checkbox' || result === 'date' ? result : 'rich_text'
}

/** The columns of the data source that a Base becomes, the title first. */
export const planColumns = (properties: readonly BaseProperty[], context: PlanContext): { columns: Column[]; remarks: Remark[] } => {
  const taken = new Set([MARKER_COLUMN])
  const remarks: Remark[] = []
  const titleName = properties.some(({ name }) => name === 'Name') ? 'Title' : 'Name'
  const columns: Column[] = [{ property: 'title', name: nameIn(titleName, taken), kind: 'title', config: {} }]

  for (const property of properties) {
    const column = property.name
    const remark = (code: RemarkCode, extra: Partial<Remark> = {}): void => void remarks.push({ code, column, ...extra })
    if (property.type === 'button') {
      remark('button-omitted')
      continue
    }
    const add = (kind: NotionKind, config: Record<string, unknown> = {}, extra: Partial<Column> = {}): void =>
      void columns.push({ property: property.id, name: nameIn(property.name, taken), kind, config, ...extra })

    switch (property.type) {
      case 'text':
      case 'long_text': add('rich_text'); break
      case 'number': add('number', { format: numberFormatOf(property) }); break
      case 'select':
      case 'status':
      case 'multi_select': {
        const { names, renamed } = optionNames(optionsOf(property))
        if (renamed) remark('options-renamed', { count: renamed })
        const options = optionsOf(property).map((option) => ({
          name: names.get(option.id)!, color: option.color,
          ...(property.type === 'status' ? { group: STATUS_NAMES[option.group ?? 'todo'] } : {}),
        }))
        add(property.type, { options }, { options: names })
        break
      }
      case 'date': add('date'); break
      case 'checkbox': add('checkbox'); break
      case 'url': add('url'); break
      case 'email': add('email'); break
      case 'phone': add('phone_number'); break
      case 'person': {
        const unknown = context.unknownPeople(property.id)
        if (unknown.length) {
          remark('people-unknown', { names: unknown.slice(0, 10), count: unknown.length })
          add('rich_text')
        } else {
          add('people')
        }
        break
      }
      case 'file': remark('files-as-names'); add('rich_text'); break
      case 'page': remark('links-as-text'); add('rich_text'); break
      case 'relation': {
        const target = property.config.relation?.base ?? ''
        if (!context.linkable(target)) {
          const name = context.baseName(target)
          remark('relation-target-not-sent', name ? { names: [name] } : {})
          add('rich_text')
          break
        }
        if (property.config.relation?.inverse || property.config.relation?.inverseOf) remark('relation-one-way')
        add('relation', {}, { target })
        break
      }
      case 'formula':
      case 'rollup': remark('computed-values'); add(computedKind(property)); break
      case 'created_at':
      case 'updated_at': remark('record-values'); add('date'); break
      case 'created_by':
      case 'updated_by': remark('record-values'); add('rich_text'); break
      default: remark('unknown-type'); add('rich_text')
    }
  }
  const limited = properties.filter((property) => property.limited || property.config.access).map(({ name }) => name)
  if (limited.length) remarks.push({ code: 'limited-columns', names: limited })
  return { columns, remarks }
}

interface Piece {
  readonly text: string
  readonly url?: string
}

/** Rich text of Notion: pieces of 2,000 characters at most, and 100 of them. */
export const richText = (pieces: readonly Piece[]): { items: Array<Record<string, unknown>>; cut: boolean } => {
  const items: Array<Record<string, unknown>> = []
  for (const { text, url } of pieces) {
    for (let from = 0; from < text.length;) {
      let to = Math.min(from + TEXT_PIECE, text.length)
      // Not between the two halves of one character.
      if (to < text.length && text.charCodeAt(to - 1) >= 0xd800 && text.charCodeAt(to - 1) <= 0xdbff) to -= 1
      if (items.length === TEXT_PIECES) return { items, cut: true }
      items.push({ type: 'text', text: { content: text.slice(from, to), ...(url ? { link: { url } } : {}) } })
      from = to
    }
  }
  return { items, cut: false }
}

const EMPTY: Cell = { value: null, cut: false }

const textCell = (pieces: readonly Piece[]): Cell => {
  const { items, cut } = richText(pieces)
  return items.length ? { value: { rich_text: items }, cut } : EMPTY
}

const listed = <T>(all: readonly T[]): { items: T[]; cut: boolean } => ({ items: all.slice(0, LIST), cut: all.length > LIST })

export const notionDate = ({ start, end, timeZone }: DateValue): Record<string, unknown> => {
  const clock = (value: string): string => (value.length === 10 ? value : timeZone === 'UTC' ? `${value}:00Z` : `${value}:00`)
  return {
    start: clock(start),
    ...(end ? { end: clock(end) } : {}),
    ...(timeZone && timeZone !== 'UTC' && start.length > 10 ? { time_zone: timeZone } : {}),
  }
}

const instant = (value: number): Record<string, unknown> => ({ start: `${new Date(value).toISOString().slice(0, 16)}:00Z` })

/** Text with a link to the page of the wiki, for links to pages that do not go as relations. */
const linkPieces = (ids: readonly string[], lookups: Lookups): Piece[] =>
  ids.flatMap((id) => lookups.page(id) ?? []).flatMap((page, index) => [
    ...(index ? [{ text: ', ' }] : []),
    { text: page.title, url: `${lookups.origin}/${page.path.split('/').map(encodeURIComponent).join('/')}` },
  ])

export const cellOf = (column: Column, property: BaseProperty | undefined, row: SendRow, lookups: Lookups): Cell => {
  if (column.kind === 'title') {
    const { items, cut } = richText([{ text: row.title }])
    return { value: { title: items }, cut }
  }
  if (!property) return EMPTY
  const type = property.type
  if (type === 'created_at' || type === 'updated_at') {
    return { value: { date: instant(type === 'created_at' ? row.createdAt : row.updatedAt) }, cut: false }
  }
  if (type === 'created_by' || type === 'updated_by') {
    const id = type === 'created_by' ? row.createdBy : row.updatedBy
    return textCell([{ text: (id && lookups.user(id)) || '' }])
  }
  const value = row.values[property.id]
  if (value === undefined || value === null) return EMPTY
  const ids = (Array.isArray(value) ? value : [value]) as string[]

  switch (column.kind) {
    case 'rich_text': {
      if (type === 'person') return textCell([{ text: ids.map((id) => lookups.user(id) ?? '').filter(Boolean).join(', ') }])
      if (type === 'file') return textCell([{ text: ids.map((id) => lookups.file(id) ?? '').filter(Boolean).join(', ') }])
      if (type === 'page' || type === 'relation') return textCell(linkPieces(ids, lookups))
      if (type === 'formula' || type === 'rollup') return textCell([{ text: computedText(value) }])
      return textCell([{ text: typeof value === 'string' ? value : JSON.stringify(value) }])
    }
    case 'number': return typeof value === 'number' ? { value: { number: value }, cut: false } : EMPTY
    case 'checkbox': return { value: { checkbox: value === true }, cut: false }
    case 'select':
    case 'status': {
      const name = column.options?.get(ids[0]!)
      return name ? { value: { [column.kind]: { name } }, cut: false } : EMPTY
    }
    case 'multi_select': {
      const { items, cut } = listed(ids.flatMap((id) => column.options?.get(id) ?? []))
      return items.length ? { value: { multi_select: items.map((name) => ({ name })) }, cut } : EMPTY
    }
    case 'date': return typeof value === 'object' && !Array.isArray(value)
      ? { value: { date: notionDate(value as unknown as DateValue) }, cut: false }
      : EMPTY
    case 'people': {
      const { items, cut } = listed(ids.flatMap((id) => lookups.notionUser(id) ?? []))
      return items.length ? { value: { people: items.map((id) => ({ object: 'user', id })) }, cut } : EMPTY
    }
    case 'relation': {
      // Only rows that the sender may read.
      const { items, cut } = listed(ids.filter((id) => lookups.page(id)))
      return items.length ? { value: { relation: items.map((id) => ({ id })) }, cut } : EMPTY
    }
    case 'url':
    case 'email':
    case 'phone_number': {
      const text = typeof value === 'string' ? value : ''
      const max = column.kind === 'url' ? MAX_URL : MAX_SHORT
      if (!text) return EMPTY
      // Half an address is a wrong one.
      return text.length > max ? { value: null, cut: true } : { value: { [column.kind]: text }, cut: false }
    }
  }
}

const asList = (value: unknown): Array<Record<string, any>> => (Array.isArray(value) ? value as Array<Record<string, any>> : [])

const moment = (text: unknown, zone: unknown): string => {
  if (typeof text !== 'string' || !text) return ''
  if (text.length === 10) return text
  if (typeof zone === 'string' && zone && !/(Z|[+-]\d\d:\d\d)$/.test(text)) {
    return new Date(instantOf(text.slice(0, 16), zone)).toISOString().slice(0, 16)
  }
  const at = new Date(text)
  return Number.isNaN(at.getTime()) ? text : at.toISOString().slice(0, 16)
}

const bare = (id: unknown): string => String(id ?? '').replaceAll('-', '').toLowerCase()

/** One form of a value, whether it is about to be sent or was read back. `null` is an empty cell. */
export const canonical = (kind: NotionKind, value: Record<string, unknown> | null | undefined): string => {
  const data = value?.[kind] as any
  switch (kind) {
    case 'title':
    case 'rich_text': return asList(data).map((item) => item.text?.content ?? item.plain_text ?? '').join('')
    case 'number': return typeof data === 'number' ? String(data) : ''
    case 'checkbox': return data === true ? 'true' : 'false'
    case 'select':
    case 'status': return data?.name ?? ''
    case 'multi_select': return asList(data).map((option) => String(option.name)).sort().join('\n')
    case 'date': {
      const start = moment(data?.start, data?.time_zone)
      const end = moment(data?.end, data?.time_zone)
      return start ? `${start}${end ? `/${end}` : ''}` : ''
    }
    case 'people':
    case 'relation': return asList(data).map((item) => bare(item.id)).sort().join(' ')
    case 'url':
    case 'email':
    case 'phone_number': return typeof data === 'string' ? data : ''
  }
}
