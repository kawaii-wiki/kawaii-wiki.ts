/** How the parts of a Base are called and written out in the reader's language. */
import {
  type AggregateFunction,
  type BaseProperty,
  type DateInterval,
  type DateValue,
  type DateWindow,
  type Filter,
  type FormulaErrorCode,
  type FormulaType,
  type Json,
  type PropertyConfig,
  type RollupFunction,
  type ViewConfig,
  PROPERTY_TYPES,
  TITLE_PROPERTY,
  instantOf,
  isPropertyType,
  kindOf,
  optionsOf,
  queryable,
} from '@kawaii-wiki/core'
import type { BaseReferences, BaseRowView, BaseView } from './api'
import { activeLocale, formatDateTime, t, type MessageKey } from './i18n'

export const typeLabels: Readonly<Record<(typeof PROPERTY_TYPES)[number], MessageKey>> = {
  text: 'baseTypeText', long_text: 'baseTypeLongText', number: 'baseTypeNumber', select: 'baseTypeSelect', status: 'baseTypeStatus',
  multi_select: 'baseTypeMultiSelect', date: 'baseTypeDate', person: 'baseTypePerson', file: 'baseTypeFile', page: 'baseTypePage',
  checkbox: 'baseTypeCheckbox', url: 'baseTypeUrl', email: 'baseTypeEmail', phone: 'baseTypePhone',
  relation: 'baseTypeRelation', formula: 'baseTypeFormula', rollup: 'baseTypeRollup', button: 'baseTypeButton',
  created_at: 'baseTypeCreatedAt', created_by: 'baseTypeCreatedBy', updated_at: 'baseTypeUpdatedAt', updated_by: 'baseTypeUpdatedBy',
}
export const typeLabel = (type: string): string => isPropertyType(type) ? t(typeLabels[type]) : t('baseTypeUnknown')

export const rollupLabels: Readonly<Record<RollupFunction, MessageKey>> = {
  original: 'baseRollupOriginal', list: 'baseRollupList', count: 'baseCountAll', count_values: 'baseCountFilled', count_unique: 'baseCountUnique',
  count_empty: 'baseCountEmpty', percent_empty: 'baseShareEmpty', percent_not_empty: 'baseShareFilled',
  sum: 'baseSum', average: 'baseAverage', median: 'baseMedian', min: 'baseMin', max: 'baseMax', range: 'baseRange',
  earliest: 'baseEarliest', latest: 'baseLatest', date_range: 'baseRollupDateRange', checked: 'baseChecked', unchecked: 'baseUnchecked', percent_checked: 'baseShareChecked',
}

/** Why a formula or a rollup has no value in a cell. */
export const formulaErrorLabels: Readonly<Record<FormulaErrorCode, MessageKey>> = {
  divide_by_zero: 'baseErrorDivideByZero', invalid_number: 'baseErrorInvalidNumber', invalid_date: 'baseErrorInvalidDate', type: 'baseErrorType',
  missing_reference: 'baseErrorMissingReference', cycle: 'baseErrorCycle', limit: 'baseErrorLimit', unsupported: 'baseErrorUnsupported',
}

export const formulaTypeLabel = (type: FormulaType | 'unit' | 'list' | 'numbers'): string => {
  if (type === 'list' || type.startsWith('list:')) return t('baseResultList')
  const labels = { number: 'baseResultNumber', numbers: 'baseResultNumber', text: 'baseResultText', checkbox: 'baseResultCheckbox', date: 'baseResultDate', unit: 'baseResultUnit' } as const
  return t(labels[type as keyof typeof labels] ?? 'baseResultAny')
}

/** The value of a formula or a rollup, whatever it came to. */
/** A rollup that is a share is a number from 0 to 1 and is shown as a percentage, like a total of a view. */
const isShare = (property: BaseProperty): boolean => property.config.rollup?.function.startsWith('percent_') ?? false
const shareText = (value: number): string => `${numberText(Math.round(value * 1_000) / 10)}%`

const computedLabel = (value: Json): string => {
  if (value === null) return ''
  if (Array.isArray(value)) return (value as readonly Json[]).map(computedLabel).join(', ')
  if (typeof value === 'number') return numberText(value)
  if (typeof value === 'boolean') return value ? t('baseYes') : ''
  return typeof value === 'object' ? dateValueText(value as unknown as DateValue) : String(value)
}

const operatorLabels: Readonly<Record<string, MessageKey>> = {
  is: 'baseOpIs', is_not: 'baseOpIsNot', contains: 'baseOpContains', not_contains: 'baseOpNotContains', starts_with: 'baseOpStartsWith', ends_with: 'baseOpEndsWith',
  empty: 'baseOpEmpty', not_empty: 'baseOpNotEmpty', gt: 'baseOpGt', gte: 'baseOpGte', lt: 'baseOpLt', lte: 'baseOpLte',
  any_of: 'baseOpAnyOf', none_of: 'baseOpNoneOf', all_of: 'baseOpAllOf',
  before: 'baseOpBefore', after: 'baseOpAfter', on_or_before: 'baseOpOnOrBefore', on_or_after: 'baseOpOnOrAfter', between: 'baseOpBetween', within: 'baseOpWithin',
}
export const operatorLabel = (operator: string): string => operatorLabels[operator] ? t(operatorLabels[operator]) : operator

export const windowLabels: Readonly<Record<DateWindow, MessageKey>> = {
  today: 'baseToday', yesterday: 'baseYesterday', tomorrow: 'baseTomorrow', this_week: 'baseThisWeek', last_week: 'baseLastWeek', next_week: 'baseNextWeek',
  this_month: 'baseThisMonth', last_month: 'baseLastMonth', next_month: 'baseNextMonth',
  past_7_days: 'basePast7Days', past_30_days: 'basePast30Days', next_7_days: 'baseNext7Days', next_30_days: 'baseNext30Days',
}

export const aggregateLabels: Readonly<Record<AggregateFunction, MessageKey>> = {
  count: 'baseCountAll', count_values: 'baseCountFilled', count_unique: 'baseCountUnique', count_empty: 'baseCountEmpty',
  percent_empty: 'baseShareEmpty', percent_not_empty: 'baseShareFilled',
  sum: 'baseSum', average: 'baseAverage', median: 'baseMedian', min: 'baseMin', max: 'baseMax', range: 'baseRange',
  earliest: 'baseEarliest', latest: 'baseLatest', checked: 'baseChecked', unchecked: 'baseUnchecked', percent_checked: 'baseShareChecked',
}

/**
 * Saves one value for an editor. `expected` is the value the editor was opened on, so that a change
 * by somebody else is noticed. Answers why it did not work, or null.
 */
export type SaveValue = (value: Json, expected: Json, references?: BaseReferences) => Promise<string | null>

export const titleProperty = (): BaseProperty => ({ ...TITLE_PROPERTY, name: t('baseTitle') })

/** Properties in the order of the view, first those it lists, then the others as in the Base. */
export const orderedColumns = (properties: readonly BaseProperty[], config: ViewConfig): { property: BaseProperty; hidden: boolean; width?: number }[] => {
  const listed = config.columns ?? []
  const known = new Map(properties.map((property) => [property.id, property]))
  const first = listed.flatMap(({ property, hidden, width }) => {
    const found = known.get(property)
    return found ? [{ property: found, hidden: hidden === true, ...(width === undefined ? {} : { width }) }] : []
  })
  return [...first, ...properties.filter(({ id }) => !listed.some(({ property }) => property === id)).map((property) => ({ property, hidden: false }))]
}

export const canGroupBoard = (type: string): boolean => ['select', 'status', 'person', 'checkbox'].includes(type)

const numberFormats = new Map<string, Intl.NumberFormat>()
export const numberText = (value: number, { numberFormat = 'plain', currency = 'JPY', precision }: PropertyConfig = {}): string => {
  const digits = precision === undefined ? { maximumFractionDigits: 10 } : { minimumFractionDigits: precision, maximumFractionDigits: precision }
  const key = JSON.stringify([activeLocale(), numberFormat, currency, precision])
  let format = numberFormats.get(key)
  if (!format) {
    format = new Intl.NumberFormat(activeLocale(), numberFormat === 'currency'
      ? { style: 'currency', currency, ...(precision === undefined ? {} : digits) }
      : { useGrouping: numberFormat === 'comma', ...digits })
    numberFormats.set(key, format)
  }
  return numberFormat === 'percent' ? `${format.format(value)}%` : format.format(value)
}

const dayText = (day: string): string =>
  new Intl.DateTimeFormat(activeLocale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
/** What a group of dates is called: the day it starts on stands for all of its days. */
const intervalText = (start: string, interval: DateInterval): string => {
  if (interval === 'day') return dayText(start)
  if (interval === 'week') return t('baseWeekOf', { day: dayText(start) })
  const options: Intl.DateTimeFormatOptions = interval === 'month' ? { year: 'numeric', month: 'long' } : { year: 'numeric' }
  return new Intl.DateTimeFormat(activeLocale(), { ...options, timeZone: 'UTC' }).format(new Date(`${start}T00:00:00Z`))
}
const pointText = (point: string, timeZone: string | undefined): string =>
  point.length === 10 || !timeZone ? dayText(point.slice(0, 10)) : new Intl.DateTimeFormat(activeLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(instantOf(point, timeZone))
/** A time is shown on the reader's clock; a day is the same day for everybody. */
export const dateValueText = ({ start, end, timeZone }: DateValue): string =>
  end ? `${pointText(start, timeZone)} – ${pointText(end, timeZone)}` : pointText(start, timeZone)

/** A cell as a date. Right after its column changed its type, it can still hold what it held before. */
export const dateOf = (value: Json): DateValue | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as { readonly start?: unknown }).start === 'string'
    ? value as unknown as DateValue
    : null

/** The value of a property that follows from the row itself, or the stored one. */
export const valueIn = (row: BaseRowView, property: BaseProperty): Json => {
  switch (property.type) {
    case 'title': return row.title
    case 'created_at': return row.createdAt
    case 'updated_at': return row.updatedAt
    case 'created_by': return row.createdBy === null ? null : [row.createdBy]
    case 'updated_by': return row.updatedBy === null ? null : [row.updatedBy]
    default: return row.values[property.id] ?? null
  }
}

export interface ValueItem {
  readonly id: string
  readonly text: string
  readonly color?: string
  readonly href?: string
  /** What the id led to is gone, or hidden from the reader. */
  readonly missing?: boolean
}

/** The parts of a value that refers to options, people, pages or files. */
export const itemsIn = (property: BaseProperty, value: Json, references: BaseReferences): ValueItem[] => {
  if (value === null || value === undefined) return []
  const ids = Array.isArray(value) ? value as readonly string[] : [value as string]
  switch (property.type) {
    case 'select': case 'status': case 'multi_select':
      return ids.flatMap((id) => {
        const option = optionsOf(property).find((item) => item.id === id)
        return option ? [{ id, text: option.name, color: option.color }] : []
      })
    case 'person': case 'created_by': case 'updated_by':
      return ids.map((id) => references.users[id] ? { id, text: references.users[id].name } : { id, text: t('baseUnknownPerson'), missing: true })
    case 'page':
    case 'relation':
      return ids.map((id) => {
        const page = references.pages[id]
        return page ? { id, text: page.icon ? `${page.icon} ${page.title}` : page.title, href: `/${page.path}` } : { id, text: t('baseUnknownPage'), missing: true }
      })
    case 'file':
      return ids.map((id) => {
        const file = references.files[id]
        return file ? { id, text: file.name, href: file.url } : { id, text: t('baseUnknownFile'), missing: true }
      })
    default: return []
  }
}

/** A value as one line of text: for labels, and for everything that is not a list of items. */
export const valueLabel = (property: BaseProperty, value: Json, references: BaseReferences): string => {
  if (value === null || value === undefined || value === '') return ''
  switch (property.type) {
    case 'number': return typeof value === 'number' ? numberText(value, property.config) : String(value)
    case 'date': {
      const date = dateOf(value)
      return date ? dateValueText(date) : String(value)
    }
    case 'created_at': case 'updated_at': return formatDateTime(value as number)
    case 'checkbox': return value ? t('baseYes') : ''
    case 'formula': case 'rollup': return isShare(property) && typeof value === 'number' ? shareText(value) : computedLabel(value)
    default: {
      const items = itemsIn(property, value, references)
      return items.length ? items.map(({ text }) => text).join(', ') : typeof value === 'string' ? value : Array.isArray(value) ? '' : JSON.stringify(value)
    }
  }
}

export const aggregateText = (property: BaseProperty, name: AggregateFunction, value: number | string | null): string => {
  if (value === null) return '–'
  if (typeof value === 'string') return dayText(value)
  if (name.startsWith('percent_') || (isShare(property) && ['sum', 'average', 'median', 'min', 'max', 'range'].includes(name))) return shareText(value)
  if (['average', 'median'].includes(name) && property.config.precision === undefined) return numberText(Math.round(value * 100) / 100, property.config)
  return ['sum', 'average', 'median', 'min', 'max', 'range'].includes(name) ? numberText(value, property.config) : numberText(value, { numberFormat: 'comma' })
}

export const groupText = (property: BaseProperty, key: string | null, references: BaseReferences, interval: DateInterval = 'day'): string => {
  // A formula or a rollup groups as what it comes to.
  const { type } = queryable(property)
  if (type === 'checkbox') return key === 'true' ? t('baseChecked') : t('baseUnchecked')
  if (key === null) return t('baseNoValue', { name: property.name })
  if (kindOf(type) === 'date') return intervalText(key, interval)
  if (isShare(property)) return shareText(Number(key))
  return itemsIn(property, [key], references)[0]?.text ?? key
}

/** What a row needs so that it belongs to a group, or undefined when that cannot be set. */
export const valueForGroup = (property: BaseProperty, key: string | null): Json | undefined => {
  switch (property.type) {
    case 'select': case 'status': return key
    case 'multi_select': case 'person': return key === null ? null : [key]
    case 'checkbox': return key === 'true' ? true : null
    default: return undefined
  }
}

/** The value of a row that leaves one group for another. Of several people, only the one of the old group is replaced. */
export const valueAfterMove = (property: BaseProperty, value: Json, from: string | null, to: string | null): Json | undefined => {
  if (!['multi_select', 'person'].includes(property.type) || property.config.multiple === false) return valueForGroup(property, to)
  const others = (Array.isArray(value) ? value as readonly string[] : []).filter((id) => id !== from && id !== to)
  const next = to === null ? others : [...others, to]
  return next.length ? next : null
}

export const conditionsIn = (filter: Filter | undefined): number =>
  !filter ? 0 : 'and' in filter ? filter.and.reduce((sum, part) => sum + conditionsIn(part), 0) : 'or' in filter ? filter.or.reduce((sum, part) => sum + conditionsIn(part), 0) : 1

const toBase64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64Url = (text: string): string =>
  new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0)))

/** The address of a view on its page. Settings that are not saved travel along, so a link shows the same rows. */
export const viewLink = (path: string, view: Pick<BaseView, 'id'>, draft: ViewConfig | null): string => {
  const query = new URLSearchParams({ view: view.id, ...(draft ? { settings: toBase64Url(JSON.stringify(draft)) } : {}) })
  return `/${path}?${query}`
}
export const settingsFromLink = (settings: unknown): ViewConfig | null => {
  if (typeof settings !== 'string' || settings.length > 20_000) return null
  try {
    const parsed = JSON.parse(fromBase64Url(settings)) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as ViewConfig : null
  } catch {
    return null
  }
}

/** `crypto.randomUUID` is missing on pages that are not served over HTTPS, such as a wiki in a local network. */
export const newId = (): string =>
  [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** Named in the reader's language, because the names become content of the Base. */
export const starterProperties = (): { name: string; type: string; config?: unknown }[] => [
  { name: t('baseTypeStatus'), type: 'status', config: statusConfig() },
  { name: t('baseStarterAssignee'), type: 'person' },
  { name: t('baseStarterDue'), type: 'date' },
]
export const statusConfig = (): PropertyConfig => {
  const [todo, doing, done] = [newId(), newId(), newId()]
  return {
    options: [
      { id: todo, name: t('baseStatusTodo'), color: 'gray', group: 'todo' },
      { id: doing, name: t('baseStatusDoing'), color: 'blue', group: 'doing' },
      { id: done, name: t('baseStatusDone'), color: 'green', group: 'done' },
    ],
    default: todo,
  }
}
