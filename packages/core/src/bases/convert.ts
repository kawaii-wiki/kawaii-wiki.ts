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
const isOptionType = (type: string): boolean => type === 'select' || type === 'status' || type === 'multi_select'

const toInput = (from: BaseProperty, to: BaseProperty, value: Json, names: ValueNames): unknown => {
  const text = valueText(from, value, names)
  const sameItems = ['person', 'file', 'page'].includes(to.type) && from.type === to.type
  if (sameItems || (from.type === 'date' && to.type === 'date')) return value
  switch (to.type) {
    case 'number': {
      if (typeof value === 'boolean') return 1
      const digits = text.normalize('NFKC').replace(/[\s,¥$€£%]/g, '')
      return digits !== '' && Number.isFinite(Number(digits)) ? Number(digits) : undefined
    }
    case 'checkbox': return typeof value === 'number' ? value !== 0 : typeof value === 'boolean' ? value : TRUE_WORDS.has(text.trim().toLowerCase())
    case 'date': {
      const [, year, month, day] = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(text) ?? []
      return year ? `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}` : undefined
    }
    default: return text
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
      input = toInput(from, { ...from, type: to.type, config: parsed.value }, value, names)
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
