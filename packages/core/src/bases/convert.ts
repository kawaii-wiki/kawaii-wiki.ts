/** Changing the type of a property: what becomes of its values. */
import { type AppError, validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { type BaseProperty, type Json, type PropertyConfig, type SelectOption, isEditableType } from './model.ts'
import { VALUE_LIMITS, defaultConfig, optionsOf, parseConfig, parseValue, valueText, type ValueNames } from './values.ts'

export interface CellValue {
  readonly rowId: string
  readonly value: Json
}

export interface ConversionFailure {
  readonly rowId: string
  /** What the cell says now, and would lose. */
  readonly text: string
}

export interface Conversion {
  readonly config: PropertyConfig
  readonly values: readonly CellValue[]
  readonly failures: readonly ConversionFailure[]
}

const TRUE_WORDS = new Set(['true', 'yes', '1', 'x', '✓', 'はい', '済'])
const FALSE_WORDS = new Set(['', 'false', 'no', '0', 'いいえ', '未'])
/** A number as people write it, with a currency or percent sign and commas between thousands. */
const NUMBER = /^[+-]?[¥$€£]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:e[+-]?\d+)?[%円]?$/i
/** A day alone, or a date as `dateText` writes it: a start, perhaps `/end`, perhaps a time zone. */
const DAY = /^(\d{4})(?:-|\/|\.|年)(\d{1,2})(?:-|\/|\.|月)(\d{1,2})日?$/
const WRITTEN_DATE = /^(\d{4}-\d{2}-\d{2}(?:T[^\s/]+)?)(?:\/(\d{4}-\d{2}-\d{2}(?:T[^\s/]+)?))?(?: (\S+))?$/
const isOptionType = (type: string): boolean => type === 'select' || type === 'status' || type === 'multi_select'
const isReferenceType = (type: string): boolean => type === 'person' || type === 'file' || type === 'page'

/** What a name in a text stands for, for a type that refers to something. */
export interface ValueFinder {
  readonly person?: (name: string) => string | undefined
  readonly page?: (name: string) => string | undefined
}

/** The value for the new type, or `undefined` when the new type cannot hold all that the cell says. */
const toInput = (from: BaseProperty, to: BaseProperty, value: Json, names: ValueNames, find: ValueFinder): unknown => {
  const text = valueText(from, value, names)
  if (from.type === to.type && (isReferenceType(to.type) || to.type === 'date')) return value
  switch (to.type) {
    case 'number': {
      if (typeof value === 'boolean') return 1
      const written = text.normalize('NFKC').trim()
      const digits = written.replace(/[,¥$€£%円]/g, '')
      return NUMBER.test(written) && /\d/.test(digits) && Number.isFinite(Number(digits)) ? Number(digits) : undefined
    }
    case 'checkbox': {
      if (typeof value === 'boolean') return value
      const word = text.normalize('NFKC').trim().toLowerCase()
      return TRUE_WORDS.has(word) ? true : FALSE_WORDS.has(word) ? false : undefined
    }
    case 'date': {
      const written = text.normalize('NFKC').trim()
      const [, year, month, day] = DAY.exec(written) ?? []
      if (year) return `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`
      const [, start, end, timeZone] = WRITTEN_DATE.exec(written) ?? []
      return start ? { start, ...(end ? { end } : {}), ...(timeZone ? { timeZone } : {}) } : undefined
    }
    case 'person':
    case 'page':
    case 'file': {
      // A text is not an id: each name has to lead to one person or page. Files are chosen in the wiki.
      const found = text.split(',').map((name) => name.trim()).filter(Boolean)
        .map((name) => to.type === 'file' ? undefined : find[to.type as 'person' | 'page']?.(name))
      return found.every((id) => id !== undefined) ? found : undefined
    }
    default: {
      // An id without a name must not take the name's place.
      const nameOf = isReferenceType(from.type) ? names[from.type as 'person' | 'file' | 'page'] : undefined
      return nameOf && (value as string[]).some((id) => nameOf(id) === undefined) ? undefined : text
    }
  }
}

/** New settings for the same type: options are told apart by id, so a new name keeps the cells, and a missing option empties them. */
const refit = (from: BaseProperty, to: BaseProperty, cells: readonly CellValue[], names: ValueNames): Conversion => {
  const values: CellValue[] = []
  const failures: ConversionFailure[] = []
  for (const { rowId, value } of cells) {
    if (value === null) continue
    if (parseValue(to, value).ok) {
      values.push({ rowId, value })
      continue
    }
    failures.push({ rowId, text: valueText(from, value, names).slice(0, 200) })
    const kept = Array.isArray(value) ? (value as string[]).filter((item) => parseValue(to, [item]).ok) : []
    const rest = to.config.multiple === false ? kept.slice(0, 1) : kept
    if (rest.length) values.push({ rowId, value: rest })
  }
  return { config: to.config, values, failures }
}

/**
 * Works out the whole change without making it: the new settings, the converted cells, and the cells
 * whose content the new type cannot hold. Texts become new options when the new type has options.
 */
export const planConversion = (
  from: BaseProperty,
  to: { readonly type: string; readonly config?: unknown },
  cells: readonly CellValue[],
  newId: () => string,
  names: ValueNames = {},
  find: ValueFinder = {},
): Result<Conversion, AppError> => {
  if (!isEditableType(to.type) || !isEditableType(from.type)) return err(validationError(`"${from.name}" cannot be changed to this type`, 'type'))
  const inherited = isOptionType(to.type) && isOptionType(from.type)
    ? { options: optionsOf(from).map((option) => to.type === 'status' ? { ...option, group: option.group ?? 'todo' } : option) }
    : defaultConfig(to.type, newId)
  const parsed = parseConfig({ id: from.id, name: from.name, type: to.type }, to.config ?? inherited)
  if (!parsed.ok) return parsed
  if (from.type === to.type) return ok(refit(from, { ...from, config: parsed.value }, cells, names))
  const options: SelectOption[] = [...(parsed.value.options ?? [])]
  const optionFor = (name: string): string | null => {
    const known = options.find((option) => option.name === name)
    if (known) return known.id
    if (options.length >= VALUE_LIMITS.options || name.length > VALUE_LIMITS.optionName) return null
    options.push({ id: newId(), name, color: 'gray', ...(to.type === 'status' ? { group: 'todo' as const } : {}) })
    return options.at(-1)!.id
  }

  const values: CellValue[] = []
  const failures: ConversionFailure[] = []
  for (const { rowId, value } of cells) {
    if (value === null) continue
    let input: unknown
    if (isOptionType(to.type)) {
      const texts = isOptionType(from.type)
        ? (Array.isArray(value) ? value as string[] : [value as string]).map((id) => valueText(from, id))
        : to.type === 'multi_select' ? valueText(from, value, names).split(',') : [valueText(from, value, names)]
      const ids = texts.map((text) => text.trim()).filter(Boolean).map(optionFor)
      input = ids.includes(null) || (to.type !== 'multi_select' && ids.length > 1) ? undefined : to.type === 'multi_select' ? ids : ids[0] ?? null
    } else {
      input = toInput(from, { ...from, type: to.type, config: parsed.value }, value, names, find)
    }
    const target: BaseProperty = { ...from, type: to.type, config: { ...parsed.value, ...(isOptionType(to.type) ? { options } : {}) } }
    const converted = input === undefined ? null : parseValue(target, input)
    if (converted?.ok && (converted.value !== null || to.type === 'checkbox')) {
      if (converted.value !== null) values.push({ rowId, value: converted.value })
    } else {
      failures.push({ rowId, text: valueText(from, value, names).slice(0, 200) })
    }
  }
  return ok({ config: { ...parsed.value, ...(isOptionType(to.type) ? { options } : {}) }, values, failures })
}
