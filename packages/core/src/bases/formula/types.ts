/**
 * What a formula works with. It is shared by the parser, the type check, the
 * interpreter, rollups and the editor, so that all of them mean the same.
 */

/** Hard bounds: a formula is read and run for every row, for whoever asks. */
export const FORMULA_LIMITS = {
  source: 4_000,
  stored: 20_000,
  nodes: 400,
  nesting: 32,
  arguments: 50,
  text: 10_000,
  list: 1_000,
  /** Steps for one cell. A request has a budget of its own for all of them. */
  cellSteps: 20_000,
} as const

export type ScalarType = 'number' | 'text' | 'checkbox' | 'date' | 'any'
export type FormulaType = ScalarType | `list:${ScalarType}`

export const isListType = (type: FormulaType): type is `list:${ScalarType}` => type.startsWith('list:')
export const itemType = (type: FormulaType): ScalarType => isListType(type) ? type.slice(5) as ScalarType : type
export const listOf = (type: FormulaType): FormulaType => `list:${itemType(type)}`

/** A point or a range in time. A day without a time of day is midnight UTC of that day. */
export interface FormulaDate {
  readonly start: number
  readonly end?: number
  readonly timed: boolean
  readonly zone: string
}

export type FormulaValue = null | number | string | boolean | FormulaDate | readonly FormulaValue[]

export const isDateValue = (value: FormulaValue): value is FormulaDate => typeof value === 'object' && value !== null && !Array.isArray(value)

export const isEmptyValue = (value: FormulaValue): boolean =>
  value === null || value === '' || (Array.isArray(value) && value.length === 0)

/**
 * Why a cell has no value. The codes say nothing about any row, so they are safe
 * to show to everybody who sees the row.
 */
export const FORMULA_ERRORS = [
  'divide_by_zero', 'invalid_number', 'invalid_date', 'type', 'missing_reference', 'cycle', 'limit', 'unsupported',
] as const
export type FormulaErrorCode = (typeof FORMULA_ERRORS)[number]

export class FormulaError extends Error {
  readonly code: FormulaErrorCode
  constructor(code: FormulaErrorCode) {
    super(code)
    this.code = code
  }
}

/** Every value of a request is charged to one budget. Running out of it ends the request, not only a cell. */
export class BudgetExhausted extends Error {}

export class StepBudget {
  private left: number
  constructor(steps: number) {
    this.left = steps
  }

  spend(steps: number): void {
    this.left -= steps
    if (this.left < 0) throw new BudgetExhausted('the budget of this request is used up')
  }
}
