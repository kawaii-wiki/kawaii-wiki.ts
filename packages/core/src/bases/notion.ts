/**
 * How the columns and formulas of a Notion database map onto a Base. What has no
 * counterpart is named, so that an import can say what it could not bring along.
 */
import { checkFormula, type FormulaDiagnostic, type FormulaProperty } from './formula/formula.ts'
import { FORMULA_FUNCTIONS } from './formula/functions.ts'
import { wordsIn } from './formula/parse.ts'
import type { PropertyType } from './model.ts'
import type { RollupFunction } from './rollup.ts'

/** The `type` of a property in the Notion API. */
const PROPERTY_TYPES: Readonly<Record<string, PropertyType | 'title'>> = {
  title: 'title', rich_text: 'long_text', number: 'number', select: 'select', status: 'status', multi_select: 'multi_select', date: 'date',
  people: 'person', files: 'file', checkbox: 'checkbox', url: 'url', email: 'email', phone_number: 'phone', created_time: 'created_at',
  created_by: 'created_by', last_edited_time: 'updated_at', last_edited_by: 'updated_by', formula: 'formula', relation: 'relation', rollup: 'rollup',
}

export const fromNotionPropertyType = (type: string): PropertyType | 'title' | null =>
  Object.hasOwn(PROPERTY_TYPES, type) ? PROPERTY_TYPES[type]! : null

/** The `function` of a rollup in the Notion API. */
const ROLLUPS: Readonly<Record<string, RollupFunction>> = {
  show_original: 'original', show_unique: 'list', unique: 'count_unique', count: 'count', count_values: 'count_values',
  empty: 'count_empty', not_empty: 'count_values', percent_empty: 'percent_empty', percent_not_empty: 'percent_not_empty',
  sum: 'sum', average: 'average', median: 'median', min: 'min', max: 'max', range: 'range',
  earliest_date: 'earliest', latest_date: 'latest', date_range: 'date_range',
  checked: 'checked', unchecked: 'unchecked', percent_checked: 'percent_checked',
}

export const fromNotionRollup = (name: string): RollupFunction | null => Object.hasOwn(ROLLUPS, name) ? ROLLUPS[name]! : null

/** Words of the formula language that are not names of functions. */
const KEYWORDS = new Set(['prop', 'true', 'false', 'and', 'or', 'not'])

export interface NotionFormula {
  /** The formula as it can be written into a Base, or null when something has no counterpart. */
  readonly expression: string | null
  /** The functions and variables of Notion that a formula here does not have. */
  readonly unsupported: readonly string[]
  readonly diagnostics: readonly FormulaDiagnostic[]
}

/** A formula as Notion shows it, checked against the properties of the Base it is to go into. */
export const fromNotionFormula = (expression: string, properties: readonly FormulaProperty[]): NotionFormula => {
  let words: string[]
  try {
    words = wordsIn(expression)
  } catch {
    const { diagnostics } = checkFormula(expression, properties)
    return { expression: null, unsupported: [], diagnostics }
  }
  const unsupported = [...new Set(words.filter((word) => !KEYWORDS.has(word.toLowerCase()) && !FORMULA_FUNCTIONS.has(word.toLowerCase())))]
  if (unsupported.length) return { expression: null, unsupported, diagnostics: [] }
  const { diagnostics } = checkFormula(expression, properties)
  return { expression: diagnostics.length ? null : expression, unsupported, diagnostics }
}
