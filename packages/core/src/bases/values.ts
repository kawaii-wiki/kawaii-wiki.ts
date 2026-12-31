import { type AppError, validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { instantOf, isDateTime, isDay, isTimeZone } from './dates.ts'
import {
  type BaseProperty,
  type ButtonAction,
  type ButtonConfig,
  type DateValue,
  type Json,
  type PropertyConfig,
  type RelationConfig,
  type RollupConfig,
  type SelectOption,
  BUTTON_LIMITS,
  BUTTON_TOKENS,
  NUMBER_FORMATS,
  OPTION_COLORS,
  RELATION_ROLES,
  STATUS_GROUPS,
  canLimit,
  isEditableType,
  readAccess,
} from './model.ts'
import type { StoredFormula } from './formula/formula.ts'
import type { FormulaType } from './formula/types.ts'
import { isRollupFunction } from './rollup.ts'

export const VALUE_LIMITS = {
  text: 2_000,
  longText: 50_000,
  items: 100,
  options: 200,
  optionName: 100,
  propertyName: 100,
} as const

/** What a value or a setting may turn out not to be. The web app has a translation for each. */
export const EXPECTATIONS = [
  'text',
  'at most 2,000 characters',
  'at most 50,000 characters',
  'a web address that starts with https:// or http://',
  'an email address',
  'a phone number',
  'a number',
  'yes or no',
  'one of its options',
  'some of its options',
  'at most 100 entries',
  'a single entry',
  'a list of ids',
  'a date such as 2026-12-29, or a date and time with a time zone',
  'an end of the same kind as the start',
  'an end that is not before the start',
  'settings',
  'options with an id',
  'options that differ',
  'at most 200 options',
  'option names of 1 to 100 characters',
  '0 to 10 decimal places',
  'the names of people, each used by one person only',
  'the paths or titles of pages',
  'files that are chosen in the wiki',
] as const
export type Expectation = (typeof EXPECTATIONS)[number]

const refusal = (property: Pick<BaseProperty, 'name'>, expected: Expectation): AppError =>
  validationError(`"${property.name}" needs ${expected}`, property.name)

const invalid = (property: Pick<BaseProperty, 'name'>, expected: Expectation): Result<never, AppError> => err(refusal(property, expected))

/** What `parseValue` found missing. */
export const expectationFor = (property: Pick<BaseProperty, 'name'>, error: AppError): Expectation =>
  EXPECTATIONS.find((expected) => error.message === `"${property.name}" needs ${expected}`) ?? 'text'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isEmptyInput = (value: unknown): boolean =>
  value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^[+\d][\d\s().#*-]{2,39}$/
const ID = /^[\w.:-]{1,100}$/

const parseText = (property: BaseProperty, input: unknown, limit: number): Result<Json, AppError> => {
  if (typeof input !== 'string') return invalid(property, 'text')
  const text = input.replace(/\r\n?/g, '\n').trim()
  if (text.length > limit) return invalid(property, limit === VALUE_LIMITS.text ? 'at most 2,000 characters' : 'at most 50,000 characters')
  return ok(text || null)
}

const parseUrl = (property: BaseProperty, input: unknown): Result<Json, AppError> => {
  const text = parseText(property, input, VALUE_LIMITS.text)
  if (!text.ok || text.value === null) return text
  try {
    const url = new URL(text.value as string)
    if (url.protocol === 'http:' || url.protocol === 'https:') return text
  } catch {
    // Not a URL.
  }
  return invalid(property, 'a web address that starts with https:// or http://')
}

const parsePattern = (property: BaseProperty, input: unknown, pattern: RegExp, expected: Expectation): Result<Json, AppError> => {
  const text = parseText(property, input, VALUE_LIMITS.text)
  return !text.ok || text.value === null || pattern.test(text.value as string) ? text : invalid(property, expected)
}

const parseIds = (property: BaseProperty, input: unknown, multiple: boolean, known: (id: string) => boolean, expected: Expectation): Result<Json, AppError> => {
  const ids = Array.isArray(input) ? input : [input]
  if (!ids.every((id): id is string => typeof id === 'string' && ID.test(id) && known(id))) return invalid(property, expected)
  const unique = [...new Set(ids)]
  const limit = limitOfIds(property, unique.length, multiple)
  return limit ? invalid(property, limit) : ok(unique)
}

const limitOfIds = (property: BaseProperty, count: number, multiple: boolean): Expectation | null => {
  // A relation can hold more through its other side. Taking links out has to work then, so whoever
  // adds to it checks the limits, with `relationLimit`.
  if (property.type === 'relation') return null
  if (count > VALUE_LIMITS.items) return 'at most 100 entries'
  return !multiple && count > 1 ? 'a single entry' : null
}

/** Why this many linked rows are too many to add to, or null. */
export const relationLimit = (property: Pick<BaseProperty, 'name' | 'config'>, count: number): AppError | null => {
  if (count > VALUE_LIMITS.items) return refusal(property, 'at most 100 entries')
  return property.config.multiple === false && count > 1 ? refusal(property, 'a single entry') : null
}

const parseDate = (property: BaseProperty, input: unknown): Result<Json, AppError> => {
  const value = typeof input === 'string' ? { start: input } : input
  const expected = 'a date such as 2026-12-29, or a date and time with a time zone'
  if (!isObject(value) || typeof value.start !== 'string') return invalid(property, expected)
  const { start, end, timeZone } = value
  const withTime = isDateTime(start)
  if (!withTime && !isDay(start)) return invalid(property, expected)
  if (withTime && (typeof timeZone !== 'string' || !isTimeZone(timeZone))) return invalid(property, expected)
  const date: { start: string; end?: string; timeZone?: string } = { start }
  if (withTime) date.timeZone = timeZone as string
  if (!isEmptyInput(end)) {
    if (typeof end !== 'string' || !(withTime ? isDateTime(end) : isDay(end))) return invalid(property, 'an end of the same kind as the start')
    const zone = date.timeZone ?? 'UTC'
    if (instantOf(end, zone) < instantOf(start, zone)) return invalid(property, 'an end that is not before the start')
    if (end !== start) date.end = end
  }
  return ok(date as unknown as Json)
}

export const optionsOf = (property: Pick<BaseProperty, 'config'>): readonly SelectOption[] => property.config.options ?? []

/** Checks a value and brings it into its one canonical form. An empty value becomes `null`. */
export const parseValue = (property: BaseProperty, input: unknown): Result<Json, AppError> => {
  if (property.type !== 'relation' && !isEditableType(property.type)) {
    return err(validationError(`"${property.name}" cannot be edited`, property.name))
  }
  if (property.type === 'checkbox') return typeof input === 'boolean' ? ok(input || null) : isEmptyInput(input) ? ok(null) : invalid(property, 'yes or no')
  if (isEmptyInput(input)) return ok(null)
  const isOption = (id: string): boolean => optionsOf(property).some((option) => option.id === id)
  switch (property.type) {
    case 'text': return parseText(property, input, VALUE_LIMITS.text)
    case 'long_text': return parseText(property, input, VALUE_LIMITS.longText)
    case 'number': return typeof input === 'number' && Number.isFinite(input) ? ok(input === 0 ? 0 : input) : invalid(property, 'a number')
    case 'select':
    case 'status': return typeof input === 'string' && isOption(input) ? ok(input) : invalid(property, 'one of its options')
    case 'multi_select': return parseIds(property, input, true, isOption, 'some of its options')
    case 'date': return parseDate(property, input)
    case 'person':
    case 'file':
    case 'page': return parseIds(property, input, property.config.multiple ?? true, () => true, 'a list of ids')
    case 'url': return parseUrl(property, input)
    case 'email': return parsePattern(property, input, EMAIL, 'an email address')
    case 'phone': return parsePattern(property, input, PHONE, 'a phone number')
    case 'relation': return parseIds(property, input, property.config.multiple ?? true, () => true, 'a list of ids')
  }
}

const parseOption = (property: { name: string }, type: string, input: unknown): Result<SelectOption, AppError> => {
  if (!isObject(input) || typeof input.id !== 'string' || !ID.test(input.id)) return invalid(property, 'options with an id')
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > VALUE_LIMITS.optionName) return invalid(property, 'option names of 1 to 100 characters')
  const color = OPTION_COLORS.find((item) => item === input.color) ?? 'gray'
  if (type !== 'status') return ok({ id: input.id, name, color })
  return ok({ id: input.id, name, color, group: STATUS_GROUPS.find((item) => item === input.group) ?? 'todo' })
}

export const defaultConfig = (type: string, newId: () => string): PropertyConfig => {
  if (type === 'select' || type === 'multi_select') return { options: [] }
  if (type === 'number') return { numberFormat: 'plain' }
  if (type !== 'status') return {}
  const options: SelectOption[] = [
    { id: newId(), name: 'Not started', color: 'gray', group: 'todo' },
    { id: newId(), name: 'In progress', color: 'blue', group: 'doing' },
    { id: newId(), name: 'Done', color: 'green', group: 'done' },
  ]
  return { options, default: options[0]!.id }
}

const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)

const FORMULA_TYPE = /^(list:)?(number|text|checkbox|date|any)$/
const isFormulaType = (value: unknown): value is FormulaType => typeof value === 'string' && FORMULA_TYPE.test(value)

const relationOf = (input: unknown): RelationConfig | null => {
  if (!isObject(input) || !isId(input.base)) return null
  const role = RELATION_ROLES.find((item) => item === input.role)
  return {
    base: input.base,
    ...(isId(input.inverse) ? { inverse: input.inverse } : {}),
    ...(isId(input.inverseOf) ? { inverseOf: input.inverseOf } : {}),
    ...(role ? { role } : {}),
  }
}

const buttonActionOf = (input: unknown): ButtonAction | null => {
  if (!isObject(input)) return null
  if (input.type === 'set') {
    if (!isId(input.property)) return null
    const token = BUTTON_TOKENS.find((item) => item === input.token)
    if (input.token !== undefined && !token) return null
    return { type: 'set', property: input.property, value: token ? null : (input.value ?? null) as Json, ...(token ? { token } : {}) }
  }
  if (input.type !== 'add_row' || !isId(input.base)) return null
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, BUTTON_LIMITS.title) : ''
  return {
    type: 'add_row', base: input.base,
    ...(isId(input.template) ? { template: input.template } : {}),
    ...(title ? { title } : {}),
    ...(isId(input.link) ? { link: input.link } : {}),
  }
}

const buttonOf = (input: unknown): ButtonConfig | null => {
  if (!isObject(input) || !Array.isArray(input.actions) || !input.actions.length || input.actions.length > BUTTON_LIMITS.actions) return null
  const actions = input.actions.map(buttonActionOf)
  return actions.every((action) => action !== null) ? { actions } : null
}

const formulaOf = (input: unknown): StoredFormula | null => {
  if (!isObject(input) || !Number.isInteger(input.version) || typeof input.expression !== 'string' || !isObject(input.names) || !isFormulaType(input.result)) return null
  const names = Object.entries(input.names).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return { version: input.version as number, expression: input.expression, names: Object.fromEntries(names), result: input.result }
}

const rollupOf = (input: unknown): RollupConfig | null =>
  isObject(input) && isId(input.relation) && isId(input.target) && isRollupFunction(input.function) && isFormulaType(input.result)
    ? { relation: input.relation, target: input.target, function: input.function, result: input.result }
    : null

/** Checks the settings of a property and drops what its type does not use. */
export const parseConfig = (property: Omit<BaseProperty, 'config'>, input: unknown): Result<PropertyConfig, AppError> => {
  if (!isObject(input)) return invalid(property, 'settings')
  const { type } = property
  const config: { -readonly [Key in keyof PropertyConfig]: PropertyConfig[Key] } = {}
  if (type === 'select' || type === 'status' || type === 'multi_select') {
    const options = input.options ?? []
    if (!Array.isArray(options) || options.length > VALUE_LIMITS.options) return invalid(property, 'at most 200 options')
    const parsed: SelectOption[] = []
    for (const candidate of options) {
      const option = parseOption(property, type, candidate)
      if (!option.ok) return option
      if (parsed.some(({ id, name }) => id === option.value.id || name === option.value.name)) return invalid(property, 'options that differ')
      parsed.push(option.value)
    }
    config.options = parsed
  }
  if (type === 'number') {
    config.numberFormat = NUMBER_FORMATS.find((item) => item === input.numberFormat) ?? 'plain'
    if (config.numberFormat === 'currency') {
      config.currency = typeof input.currency === 'string' && /^[A-Z]{3}$/.test(input.currency) ? input.currency : 'JPY'
    }
    if (input.precision !== undefined && input.precision !== null) {
      if (!Number.isInteger(input.precision) || (input.precision as number) < 0 || (input.precision as number) > 10) return invalid(property, '0 to 10 decimal places')
      config.precision = input.precision as number
    }
  }
  if (type === 'date' && input.withTime === true) config.withTime = true
  if ((type === 'person' || type === 'file' || type === 'page' || type === 'relation') && input.multiple === false) config.multiple = false
  if (type === 'relation') {
    const relation = relationOf(input.relation)
    if (!relation) return invalid(property, 'settings')
    config.relation = relation
  }
  if (type === 'formula') {
    const formula = formulaOf(input.formula)
    if (!formula) return invalid(property, 'settings')
    config.formula = formula
  }
  if (type === 'rollup') {
    const rollup = rollupOf(input.rollup)
    if (!rollup) return invalid(property, 'settings')
    config.rollup = rollup
  }
  if (type === 'button') {
    const button = buttonOf(input.button)
    if (!button) return invalid(property, 'settings')
    config.button = button
  }
  // Kept whatever else the settings say: a change of type or a restore must not show a limited column.
  if (input.access !== undefined && input.access !== null && canLimit(property)) config.access = readAccess(input.access)
  if (!isEmptyInput(input.default) && isEditableType(type)) {
    const value = parseValue({ ...property, config }, input.default)
    if (!value.ok) return value
    if (value.value !== null) config.default = value.value
  }
  return ok(config)
}

/** Names for the ids that a value refers to. */
export interface ValueNames {
  readonly person?: (id: string) => string | undefined
  readonly file?: (id: string) => string | undefined
  readonly page?: (id: string) => string | undefined
}

export const dateText = ({ start, end, timeZone }: DateValue): string =>
  `${end ? `${start}/${end}` : start}${timeZone ? ` ${timeZone}` : ''}`

/** The value of a formula or a rollup as plain text. */
export const computedText = (value: Json): string => {
  if (value === null) return ''
  if (Array.isArray(value)) return (value as readonly Json[]).map(computedText).join(', ')
  return typeof value === 'object' ? dateText(value as unknown as DateValue) : String(value)
}

/** A value as plain text: for search, CSV and conversion. The same everywhere, whatever the reader's language is. */
export const valueText = (property: BaseProperty, value: Json | undefined, names: ValueNames = {}): string => {
  if (value === null || value === undefined) return ''
  const list = Array.isArray(value) ? value as readonly string[] : [value as string]
  switch (property.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      return list.map((id) => optionsOf(property).find((option) => option.id === id)?.name ?? '').filter(Boolean).join(', ')
    case 'person':
    case 'created_by':
    case 'updated_by':
      return list.map((id) => names.person?.(id) ?? id).join(', ')
    case 'file':
    case 'page':
      return list.map((id) => names[property.type as 'file' | 'page']?.(id) ?? id).join(', ')
    case 'relation': return list.map((id) => names.page?.(id) ?? id).join(', ')
    case 'formula':
    case 'rollup': return computedText(value)
    case 'date': return dateText(value as unknown as DateValue)
    case 'created_at':
    case 'updated_at': return new Date(value as number).toISOString()
    case 'checkbox': return value ? 'true' : ''
    default: return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : JSON.stringify(value)
  }
}
