/**
 * The properties and views of a data source, and the values of its rows, as
 * the platform takes them for a Base. What has no counterpart in this wiki is
 * named, and kept as Notion describes it.
 * https://developers.notion.com/reference/property-object
 * https://developers.notion.com/reference/view
 */
import { fromNotionFormula, fromNotionPropertyType, fromNotionRollup } from '@kawaii-wiki/core'
import type { MigrationIssue, SourceCell, SourceOpaque, SourceOption, SourcePerson, SourceProperty, SourceView } from '../adapter.ts'
import { type Json, jsonOf, listOf, stringOf } from './client.ts'
import { externalIdOf, notionId } from './ids.ts'
import type { Note } from './model.ts'
import { MARKER_COLUMN } from './sent.ts'
import { plainText } from './rich-text.ts'

/** What a database is called in the job: one for each of its data sources. */
export const baseIdOf = (id: string): string => `notion-base:${id}`

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

// Prefixed, so that no id of Notion can be taken for something else.
export const propertyKey = (id: string): string => `id:${decoded(id)}`
const optionKey = (option: Json): string => `option:${stringOf(option.id) || stringOf(option.name)}`

const MAX_NAME = 100
const MAX_OPAQUE = 4_000
export const MAX_PROPERTIES = 200
const MAX_OPTIONS = 200
const TITLE = 'title'

const COLORS = new Set(['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'])
const STATUS_GROUPS = ['todo', 'doing', 'done'] as const

export const CURRENCIES: Readonly<Record<string, string>> = {
  dollar: 'USD', australian_dollar: 'AUD', canadian_dollar: 'CAD', singapore_dollar: 'SGD', hong_kong_dollar: 'HKD', new_zealand_dollar: 'NZD',
  euro: 'EUR', pound: 'GBP', yen: 'JPY', yuan: 'CNY', won: 'KRW', ruble: 'RUB', rupee: 'INR', real: 'BRL', lira: 'TRY', rupiah: 'IDR',
  franc: 'CHF', krona: 'SEK', norwegian_krone: 'NOK', danish_krone: 'DKK', mexican_peso: 'MXN', chilean_peso: 'CLP', philippine_peso: 'PHP',
  colombian_peso: 'COP', argentine_peso: 'ARS', uruguayan_peso: 'UYU', peruvian_sol: 'PEN', rand: 'ZAR', new_taiwan_dollar: 'TWD',
  zloty: 'PLN', baht: 'THB', forint: 'HUF', koruna: 'CZK', shekel: 'ILS', dirham: 'AED', riyal: 'SAR', ringgit: 'MYR', leu: 'RON',
}

const numberFormat = (format: string, name: string, note: Note): Pick<SourceProperty, 'numberFormat' | 'currency'> => {
  if (format === '' || format === 'number') return { numberFormat: 'plain' }
  if (format === 'number_with_commas') return { numberFormat: 'comma' }
  if (format === 'percent') return { numberFormat: 'percent' }
  if (Object.hasOwn(CURRENCIES, format)) return { numberFormat: 'currency', currency: CURRENCIES[format] }
  note('lossy', 'notion-number-format', `The number format of “${name}” has no counterpart here.`, name)
  return { numberFormat: 'plain' }
}

/** Names of properties are unique in a Base and have a limit. */
export const nameIn = (wanted: string, taken: Set<string>): string => {
  const base = wanted.trim().slice(0, MAX_NAME) || 'Property'
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base.slice(0, MAX_NAME - 5)} ${number}`
    if (!taken.has(name)) {
      taken.add(name)
      return name
    }
  }
}

const optionsOf = (value: unknown, group: (id: string) => string | undefined): SourceOption[] =>
  listOf(value).slice(0, MAX_OPTIONS).map((option) => {
    const color = stringOf(option.color)
    const stage = group(stringOf(option.id))
    return {
      key: optionKey(option), name: stringOf(option.name), color: COLORS.has(color) ? color : 'gray',
      ...(stage ? { group: stage } : {}),
    }
  })

/** A property by what a view or a formula calls it. */
interface Reference {
  /** Its key, or `title` for the title of the page. */
  readonly key: string
  readonly type: string
  /** By the name of an option, its key; and by the name of a status group, the keys of its options. */
  readonly options: ReadonlyMap<string, string>
  readonly groups: ReadonlyMap<string, readonly string[]>
}

export interface NotionSchema {
  readonly properties: readonly SourceProperty[]
  readonly opaque: readonly SourceOpaque[]
  /** By id or name. */
  find(reference: string): Reference | undefined
  /** The keys of the properties that hold when a row was made and changed. */
  readonly timestamps: ReadonlyMap<string, string>
}

const opaqueOf = (key: string, name: string, type: string, config: unknown): SourceOpaque =>
  ({ kind: 'property', key, name, type, config: JSON.stringify(config ?? null).slice(0, MAX_OPAQUE) })

const REFERENCE = /\{\{notion:block_property:([^:}]+)(?::[^}]*)?\}\}/g
const PROP = /\bprop\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g

/** A formula with the names of this wiki in `prop()`, or nothing when it uses what a formula here cannot. */
const formulaOf = (
  expression: string, byId: ReadonlyMap<string, string>, byName: ReadonlyMap<string, string>,
): { readonly expression?: string; readonly source: string } => {
  const source = expression.slice(0, MAX_OPAQUE)
  // Far longer than a formula of either side can be.
  if (expression.length > MAX_OPAQUE) return { source }
  const quoted = (name: string): string => `prop(${JSON.stringify(name)})`
  const named = expression
    .replace(PROP, (whole, name: string) => {
      const known = byName.get(name.replace(/\\(.)/g, '$1'))
      return known === undefined ? whole : quoted(known)
    })
    .replace(REFERENCE, (whole, id: string) => {
      const known = byId.get(decoded(id))
      return known === undefined ? whole : quoted(known)
    })
  if (named.includes('{{notion:')) return { source }
  const properties = [...new Set([...byName.values(), 'Title'])].map((name) => ({ id: name, name, type: 'any' as const }))
  const checked = fromNotionFormula(named, properties)
  return { source, ...(checked.expression === null ? {} : { expression: checked.expression }) }
}

export const schemaOf = (dataSource: Json, settings: { readonly allPagesOpen: boolean }, note: Note): NotionSchema => {
  const all = Object.entries(jsonOf(dataSource.properties)).map(([name, value]) => ({ name, ...jsonOf(value) }) as Json & { name: string })
  const taken = new Set<string>()
  const names = new Map<string, string>()
  const named = all.map((property) => {
    const isTitle = stringOf(property.type) === TITLE
    const name = isTitle ? property.name : nameIn(property.name, taken)
    names.set(property.name, name)
    return { property, name, isTitle }
  })
  // The title of a page is "Title" in a formula here, unless a property has that name.
  const title = named.find(({ isTitle }) => isTitle)
  if (title) names.set(title.property.name, taken.has('Title') ? title.name : 'Title')
  const byId = new Map(all.map((property) => [decoded(stringOf(property.id)), names.get(property.name)!]))

  const references = new Map<string, Reference>()
  const properties: SourceProperty[] = []
  const opaque: SourceOpaque[] = []
  for (const { property, name, isTitle } of named) {
    const type = stringOf(property.type)
    // The column that says which row of this wiki a row is, in a database that was sent from here.
    if (name === MARKER_COLUMN && type === 'rich_text') continue
    const id = stringOf(property.id)
    const key = isTitle ? TITLE : propertyKey(id)
    const config = jsonOf(property[type])
    const options = new Map(listOf(config.options).map((option) => [stringOf(option.name), optionKey(option)]))
    const groups = new Map(listOf(config.groups).map((group) => [
      stringOf(group.name),
      (Array.isArray(group.option_ids) ? group.option_ids : []).map((optionId) => `option:${stringOf(optionId)}`),
    ]))
    // A filter can name who made or changed a row only by an account of Notion, which a text does not hold.
    const kind = type === 'created_by' || type === 'last_edited_by' ? 'record' : fromNotionPropertyType(type) ?? 'text'
    const reference: Reference = { key, type: isTitle ? TITLE : kind, options, groups }
    references.set(decoded(id), reference)
    references.set(property.name, reference)
    if (isTitle) continue

    const add = (made: Omit<SourceProperty, 'key' | 'name'>): void => {
      if (properties.length < MAX_PROPERTIES) properties.push({ key, name, ...made })
      else note('lossy', 'notion-properties-cut', `Only the first ${MAX_PROPERTIES} properties of a database fit a Base.`)
    }
    const stageOf = (optionId: string): string | undefined => {
      const index = listOf(config.groups).findIndex((group) => Array.isArray(group.option_ids) && group.option_ids.includes(optionId))
      return index < 0 ? undefined : STATUS_GROUPS[Math.min(index, 2)]
    }
    switch (type) {
      case 'rich_text': add({ type: 'long_text' }); break
      case 'number': add({ type: 'number', ...numberFormat(stringOf(config.format), name, note) }); break
      case 'select':
      case 'multi_select': add({ type, options: optionsOf(config.options, () => undefined) }); break
      case 'status': add({ type, options: optionsOf(config.options, stageOf) }); break
      case 'date': add({ type: 'date' }); break
      case 'people': add({ type: 'person' }); break
      case 'files': add({ type: 'file' }); break
      case 'checkbox': add({ type: 'checkbox' }); break
      case 'url':
      case 'email': add({ type }); break
      case 'phone_number': add({ type: 'phone' }); break
      // The wiki's own record of a row is that of the import, so what Notion recorded is a value of its own.
      case 'created_time':
      case 'last_edited_time':
      case 'created_by':
      case 'last_edited_by':
        note('lossy', 'notion-record-property',
          'Who made and changed a row, and when, comes as values of their own; the wiki records the import.')
        add({ type: type.endsWith('_time') ? 'date' : 'text' })
        break
      case 'unique_id':
      case 'verification':
      case 'place':
        note('lossy', 'notion-property-as-text', `“${name}” is a kind of property that this wiki does not have; it comes as text.`, name)
        add({ type: 'text' })
        break
      case 'formula': {
        const formula = formulaOf(stringOf(config.expression), byId, names)
        add({ type: 'formula', formula, ...(settings.allPagesOpen ? { values: true } : {}) })
        break
      }
      case 'relation': {
        const target = notionId(config.data_source_id)
        if (!target) {
          opaque.push(opaqueOf(key, name, type, config))
          note('unsupported', 'notion-property-unknown', `A relation without a database that can be told is left out: ${name}`, name)
          break
        }
        const inverse = stringOf(jsonOf(config.dual_property).synced_property_id)
        add({ type: 'relation', relation: { base: baseIdOf(target), sourceId: target, ...(inverse ? { inverse: propertyKey(inverse) } : {}) } })
        break
      }
      case 'rollup': {
        const calculation = stringOf(config.function)
        const relation = stringOf(config.relation_property_id)
        const target = stringOf(config.rollup_property_id)
        const known = fromNotionRollup(calculation)
        add({
          type: 'rollup',
          rollup: {
            relation: propertyKey(relation), target: target === TITLE ? TITLE : propertyKey(target),
            ...(known ? { function: known } : {}), source: JSON.stringify(config).slice(0, MAX_OPAQUE),
          },
          ...(settings.allPagesOpen ? { values: true } : {}),
        })
        break
      }
      default: {
        const kind = type.replace(/[^\w -]/g, '').slice(0, 60) || 'unknown'
        opaque.push(opaqueOf(key, name, kind, config))
        note('unsupported', 'notion-property-unknown', `A kind of property that this wiki does not have is left out: ${kind} (${name})`, name)
      }
    }
  }
  const timestamps = new Map(named.flatMap(({ property }) => {
    const type = stringOf(property.type)
    return type === 'created_time' || type === 'last_edited_time' ? [[type, propertyKey(stringOf(property.id))] as const] : []
  }))
  return { properties, opaque, timestamps, find: (reference) => references.get(decoded(reference)) ?? references.get(reference) }
}

// --- values of rows -------------------------------------------------------

export interface CellContext {
  person(user: unknown): SourcePerson | undefined
  /** Takes a file of Notion into the import, and gives what it is called in the job. */
  hosted(propertyId: string, name: string, url: string, index: number): string
  /** What the source shows for a value, as text. */
  text(property: Json): string
  /** Whether values that Notion computes from other pages may be copied. */
  readonly computed: boolean
}

const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/** A date as Bases keep it: a day, or a minute of the clock of a time zone. */
/** Room for the list of columns in a remark, which is cut at 1,000 characters. */
const COLUMNS_SHOWN = 800

/** What a database holds, to be read before it is imported: its rows and the kind of each column. */
export const columnsIssue = (
  rows: number, titleColumn: string, properties: readonly { readonly name: string; readonly type: string }[],
): MigrationIssue => {
  const listed: string[] = []
  let length = 0
  for (const { name, type } of properties) {
    const entry = `${name} (${type})`
    if (length + entry.length > COLUMNS_SHOWN) break
    listed.push(entry)
    length += entry.length + 2
  }
  if (listed.length < properties.length) listed.push(`+${properties.length - listed.length}`)
  return {
    severity: 'info', code: 'base-columns',
    message: `${rows} rows. Title: ${titleColumn.slice(0, 80)}. Columns: ${listed.join(', ')}.`,
  }
}

export const dateValueOf = (value: unknown): SourceCell | null => {
  const { start, end, time_zone: zone } = jsonOf(value)
  const from = stringOf(start)
  if (!from) return null
  const to = stringOf(end)
  const timeZone = stringOf(zone)
  const isTime = MINUTE.test(from)
  const part = (date: string): string => {
    if (!isTime) return date.slice(0, 10)
    if (!MINUTE.test(date)) return `${date.slice(0, 10)}T00:00`
    if (timeZone) return date.slice(0, 16)
    const instant = new Date(date)
    return Number.isNaN(instant.getTime()) ? date.slice(0, 16) : instant.toISOString().slice(0, 16)
  }
  return { start: part(from), ...(to ? { end: part(to) } : {}), ...(isTime ? { timeZone: timeZone || 'UTC' } : {}) }
}

/** The value of a cell; `null` when it is empty, `undefined` when it does not come. */
export const cellOf = (property: Json, context: CellContext): SourceCell | null | undefined => {
  const type = stringOf(property.type)
  const value = property[type]
  switch (type) {
    case 'rich_text': return plainText(value) || null
    case 'number': return typeof value === 'number' ? value : null
    case 'select':
    case 'status': return value ? optionKey(jsonOf(value)) : null
    case 'multi_select': return listOf(value).length ? listOf(value).map(optionKey) : null
    case 'date': return dateValueOf(value)
    case 'checkbox': return value === true ? true : null
    case 'url':
    case 'email':
    case 'phone_number': return stringOf(value) || null
    case 'people': {
      const people = listOf(value).flatMap((user) => context.person(user) ?? [])
      return people.length ? people : null
    }
    case 'files': {
      const files = listOf(value).flatMap((file, index) => {
        const source = stringOf(file.type)
        const link = stringOf(jsonOf(file[source]).url)
        return source !== 'external' && link
          ? [context.hosted(stringOf(property.id), stringOf(file.name) || `file-${index + 1}`, link, index)]
          : []
      })
      return files.length ? files : null
    }
    case 'relation': {
      const ids = listOf(value).flatMap((related) => {
        const id = notionId(related.id)
        return id ? [externalIdOf(id)] : []
      })
      return ids.length ? ids : null
    }
    case 'created_time':
    case 'last_edited_time': return dateValueOf({ start: value })
    case 'unique_id':
    case 'verification':
    case 'place':
    case 'created_by':
    case 'last_edited_by': return context.text(property) || null
    case 'formula':
    case 'rollup': return context.computed ? context.text(property) || null : undefined
    default: return undefined
  }
}

// --- views ----------------------------------------------------------------

const VIEW_TYPES = new Set(['table', 'board', 'list', 'gallery', 'calendar', 'timeline', 'chart'])
const CHARTS = new Set(['column', 'bar', 'line'])

const WINDOWS: Readonly<Record<string, readonly [window: string, exact: boolean]>> = {
  today: ['today', true], tomorrow: ['tomorrow', true], yesterday: ['yesterday', true], this_week: ['this_week', true],
  past_week: ['past_7_days', true], past_month: ['past_30_days', false], next_week: ['next_7_days', true], next_month: ['next_30_days', false],
}

const SAME: Readonly<Record<string, string>> = {
  equals: 'is', does_not_equal: 'is_not', contains: 'contains', does_not_contain: 'not_contains', starts_with: 'starts_with',
  ends_with: 'ends_with', greater_than: 'gt', greater_than_or_equal_to: 'gte', less_than: 'lt', less_than_or_equal_to: 'lte',
  before: 'before', after: 'after', on_or_before: 'on_or_before', on_or_after: 'on_or_after',
}
const TEXT = new Set(['equals', 'does_not_equal', 'contains', 'does_not_contain', 'starts_with', 'ends_with'])
const NUMBER = new Set(['equals', 'does_not_equal', 'greater_than', 'greater_than_or_equal_to', 'less_than', 'less_than_or_equal_to'])
const DAYS = new Set(['equals', 'before', 'after', 'on_or_before', 'on_or_after'])
const TEXT_TYPES = new Set([TITLE, 'long_text', 'text', 'url', 'email', 'phone'])
const DATE_TYPES = new Set(['date', 'created_at', 'updated_at'])
const LIST_TYPES = new Set(['multi_select', 'person', 'file', 'relation', 'created_by', 'updated_by'])

interface Lost {
  readonly names: Set<string>
}

type Condition = Record<string, unknown>

/** One condition of a filter in the words of this wiki, or null when it has no counterpart. */
const conditionOf = (reference: Reference, kind: string, test: Json, lost: Lost): Condition | null => {
  const [operator, value] = Object.entries(test)[0] ?? []
  if (operator === undefined) return null
  const of = (name: string, wanted?: unknown): Condition => ({ property: reference.key, operator: name, ...(wanted === undefined ? {} : { value: wanted }) })
  if (operator === 'is_empty') return of('empty')
  if (operator === 'is_not_empty') return of('not_empty')
  // What a formula comes to is compared as that kind of value.
  const type = reference.type === 'formula'
    ? ({ string: 'text', number: 'number', checkbox: 'checkbox', date: 'date' } as Record<string, string>)[kind] ?? 'text'
    : reference.type

  if (type === 'checkbox') {
    if (typeof value !== 'boolean') return null
    return operator === 'equals' ? of('is', value) : operator === 'does_not_equal' ? of('is', !value) : null
  }
  if (type === 'number') return NUMBER.has(operator) && typeof value === 'number' ? of(SAME[operator]!, value) : null
  if (TEXT_TYPES.has(type)) return TEXT.has(operator) && typeof value === 'string' && value ? of(SAME[operator]!, value) : null
  if (DATE_TYPES.has(type)) {
    const relative = WINDOWS[operator] ?? (operator === 'equals' ? WINDOWS[stringOf(value)] : undefined)
    if (relative) {
      if (!relative[1]) lost.names.add('period')
      return of('within', relative[0])
    }
    return DAYS.has(operator) && /^\d{4}-\d{2}-\d{2}/.test(stringOf(value)) ? of(SAME[operator]!, stringOf(value).slice(0, 10)) : null
  }
  const values = (Array.isArray(value) ? value : [value]).map(stringOf)
  if (type === 'select' || type === 'status') {
    const isGroup = operator.startsWith('group_')
    const keys = values.flatMap((name) => (isGroup ? reference.groups.get(name) ?? [''] : [reference.options.get(name) ?? '']))
    if (!keys.length || keys.includes('')) return null
    const many = keys.length > 1
    if (operator === 'equals' || operator === 'group_equals') return of(many ? 'any_of' : 'is', many ? keys : keys[0])
    if (operator === 'does_not_equal' || operator === 'group_does_not_equal') return of(many ? 'none_of' : 'is_not', many ? keys : keys[0])
    return null
  }
  if (LIST_TYPES.has(type)) {
    const items: unknown[] = values.map((item) => {
      if (type === 'multi_select') return reference.options.get(item)
      if (item === 'me') return 'me'
      const id = notionId(item)
      if (!id) return undefined
      return type === 'relation' ? externalIdOf(id) : { key: id }
    })
    if (!items.length || items.includes(undefined)) return null
    const many = items.length > 1
    if (operator === 'contains') return of(many ? 'any_of' : 'contains', many ? items : items[0])
    if (operator === 'does_not_contain') return of(many ? 'none_of' : 'not_contains', many ? items : items[0])
    return operator === 'contains_all' ? of('all_of', items) : null
  }
  return null
}

/** The filter of a view, or null when a part of it cannot be said here. */
const filterOf = (node: unknown, schema: NotionSchema, lost: Lost, depth = 0): Condition | null => {
  const filter = jsonOf(node)
  if (depth > 4) return null
  for (const joiner of ['and', 'or'] as const) {
    if (!Array.isArray(filter[joiner])) continue
    const parts = (filter[joiner] as unknown[]).map((part) => filterOf(part, schema, lost, depth + 1))
    return parts.every((part) => part !== null) ? { [joiner]: parts } : null
  }
  const timestamp = stringOf(filter.timestamp)
  if (timestamp) {
    const key = schema.timestamps.get(timestamp)
    return key
      ? conditionOf({ key, type: 'date', options: new Map(), groups: new Map() }, 'date', jsonOf(filter[timestamp]), lost)
      : null
  }
  const reference = schema.find(stringOf(filter.property))
  const kind = Object.keys(filter).find((name) => name !== 'property' && name !== 'type')
  if (!reference || !kind) return null
  if (kind === 'formula') {
    const [inner, test] = Object.entries(jsonOf(filter.formula))[0] ?? []
    return inner ? conditionOf(reference, inner, jsonOf(test), lost) : null
  }
  return kind === 'rollup' ? null : conditionOf(reference, kind, jsonOf(filter[kind]), lost)
}

/** A saved view, or what it is when this wiki has no view like it. */
export const viewOf = (view: Json, schema: NotionSchema): { readonly view: SourceView } | { readonly opaque: SourceOpaque } => {
  const id = notionId(view.id) ?? stringOf(view.id)
  const name = stringOf(view.name) || stringOf(view.type) || 'View'
  const type = stringOf(view.type)
  const configuration = jsonOf(view.configuration)
  const chart = stringOf(configuration.chart_type)
  if (!VIEW_TYPES.has(type) || (type === 'chart' && !CHARTS.has(chart))) {
    const kind = type === 'chart' ? `chart ${chart}` : type.replace(/[^\w -]/g, '').slice(0, 60) || 'unknown'
    return { opaque: { kind: 'view', key: `view:${id}`, name, type: kind, config: JSON.stringify(configuration).slice(0, MAX_OPAQUE) } }
  }

  const lost: Lost = { names: new Set() }
  const config: Record<string, unknown> = {}
  const keyOf = (reference: unknown, part: string): string | undefined => {
    const found = schema.find(stringOf(reference))
    if (!found) lost.names.add(part)
    return found?.key
  }

  // Quick filters narrow the rows further, on top of the filter.
  const quick = Object.entries(jsonOf(view.quick_filters)).flatMap(([property, test]) => {
    const tests = Object.keys(jsonOf(test))
    return tests.length ? [{ property, ...jsonOf(test) }] : []
  })
  const conditions = [...(view.filter ? [view.filter] : []), ...quick]
  if (conditions.length) {
    const filter = filterOf(conditions.length > 1 ? { and: conditions } : conditions[0], schema, lost)
    if (filter) config.filter = filter
    else lost.names.add('filter')
  }

  const sorts = listOf(view.sorts).flatMap((sort) => {
    const timestamp = stringOf(sort.timestamp)
    const key = timestamp ? schema.timestamps.get(timestamp) : schema.find(stringOf(sort.property))?.key
    if (!key) lost.names.add('sorts')
    return key ? [{ property: key, direction: sort.direction === 'descending' ? 'desc' : 'asc' }] : []
  })
  if (sorts.length) config.sorts = sorts

  const columns = listOf(configuration.properties).flatMap((column) => {
    const key = keyOf(column.property_id, 'columns')
    if (!key) return []
    return [{
      property: key,
      ...(column.visible === false ? { hidden: true } : {}),
      ...(typeof column.width === 'number' ? { width: column.width } : {}),
    }]
  })
  if (columns.length) config.columns = columns

  const groupBy = [configuration.group_by, configuration.sub_group_by, type === 'chart' ? configuration.x_axis : undefined]
    .flatMap((group) => {
      const property = jsonOf(group).property_id
      const key = property ? keyOf(property, 'groupBy') : undefined
      return key ? [key] : []
    })
  if (groupBy.length) config.groupBy = [...new Set(groupBy)].slice(0, 2)

  if (configuration.date_property_id) config.date = keyOf(configuration.date_property_id, 'date')
  if (configuration.end_date_property_id) config.endDate = keyOf(configuration.end_date_property_id, 'endDate')
  const cover = jsonOf(configuration.cover)
  if (cover.type === 'property') config.cover = keyOf(cover.property_id, 'cover')
  else if (type === 'gallery' && cover.type) lost.names.add('cover')
  if (type === 'chart') {
    config.chart = chart
    const measure = stringOf(jsonOf(configuration.y_axis).aggregator)
    if (measure && measure !== 'count') lost.names.add('chart')
  }

  return {
    view: {
      key: `view:${id}`, name, type,
      config: Object.fromEntries(Object.entries(config).filter(([, part]) => part !== undefined)),
      ...(lost.names.size ? { lost: [...lost.names] } : {}),
    },
  }
}

export const issuesOfViews = (views: readonly SourceView[], opaque: readonly SourceOpaque[]): MigrationIssue[] => [
  ...views.flatMap(({ name, lost }) => (lost?.length
    ? [{ severity: 'lossy' as const, code: 'view-partial', message: `The view “${name}” comes without part of its settings: ${lost.join(', ')}`, position: name }]
    : [])),
  ...opaque.filter(({ kind }) => kind === 'view').map(({ name, type }) => ({
    severity: 'unsupported' as const, code: 'notion-view-unsupported', message: `The view “${name}” is of a kind that this wiki does not have: ${type}`, position: name,
  })),
]
