/** What the mapping of a Notion database onto a Base keeps, and what it names as lost. */
import { describe, expect, test } from 'bun:test'
import type { FormulaProperty } from './formula/formula.ts'
import { fromNotionFormula, fromNotionPropertyType, fromNotionRollup } from './notion.ts'

const properties: FormulaProperty[] = [
  { id: 'a', name: 'Price', type: 'number' },
  { id: 'b', name: 'Tags', type: 'list:text' },
  { id: 'c', name: 'Due', type: 'date' },
  { id: 'd', name: 'Done', type: 'checkbox' },
]

describe('Notion import mapping', () => {
  test('property types of the Notion API', () => {
    expect(['title', 'rich_text', 'number', 'select', 'status', 'multi_select', 'date', 'people', 'files', 'checkbox', 'url', 'email', 'phone_number'].map(fromNotionPropertyType))
      .toEqual(['title', 'long_text', 'number', 'select', 'status', 'multi_select', 'date', 'person', 'file', 'checkbox', 'url', 'email', 'phone'])
    expect(['created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'formula', 'relation', 'rollup'].map(fromNotionPropertyType))
      .toEqual(['created_at', 'created_by', 'updated_at', 'updated_by', 'formula', 'relation', 'rollup'])
    expect([fromNotionPropertyType('button'), fromNotionPropertyType('unique_id'), fromNotionPropertyType('constructor')]).toEqual([null, null, null])
  })

  test('rollup calculations of the Notion API', () => {
    expect(['show_original', 'show_unique', 'count', 'count_values', 'unique', 'empty', 'not_empty', 'sum', 'average', 'median', 'min', 'max', 'range', 'earliest_date', 'latest_date', 'date_range', 'checked', 'unchecked', 'percent_checked', 'percent_empty', 'percent_not_empty'].map(fromNotionRollup))
      .toEqual(['original', 'list', 'count', 'count_values', 'count_unique', 'count_empty', 'count_values', 'sum', 'average', 'median', 'min', 'max', 'range', 'earliest', 'latest', 'date_range', 'checked', 'unchecked', 'percent_checked', 'percent_empty', 'percent_not_empty'])
    expect([fromNotionRollup('count_per_group'), fromNotionRollup('percent_unchecked'), fromNotionRollup('toString')]).toEqual([null, null, null])
  })

  test('formulas whose functions exist here are kept as they are', () => {
    for (const expression of [
      'prop("Price") * 1.1',
      'if(prop("Done"), "Done", "Open")',
      'prop("Price") > 100 and not prop("Done") ? "big" : "small"',
      'ifs(prop("Price") > 100, "a", "b")',
      'prop("Tags").length()',
      'prop("Tags").join(", ").upper()',
      'dateBetween(prop("Due"), today(), "days")',
      'dateSubtract(prop("Due"), 1, "weeks")',
      'round(prop("Price") ^ 2, 2)',
    ]) expect(fromNotionFormula(expression, properties)).toEqual({ expression, unsupported: [], diagnostics: [] })
  })

  test('what has no counterpart is named', () => {
    expect(fromNotionFormula('prop("Tags").map(current.upper())', properties)).toEqual({ expression: null, unsupported: ['map', 'current'], diagnostics: [] })
    expect(fromNotionFormula('let(x, 1, x + 1)', properties).unsupported).toEqual(['let', 'x'])
    expect(fromNotionFormula('replaceAll(prop("Tags"), "a+", "b")', properties).unsupported).toEqual(['replaceAll'])
    expect(fromNotionFormula('formatDate(prop("Due"), "YYYY")', properties).unsupported).toEqual(['formatDate'])
    // A word inside a text is only text.
    expect(fromNotionFormula('"map"', properties).unsupported).toEqual([])
  })

  test('a formula of a column that is not there is reported, not guessed', () => {
    expect(fromNotionFormula('prop("Cost") + 1', properties).diagnostics.map(({ code }) => code)).toEqual(['unknown_property'])
    expect(fromNotionFormula('"open', properties).expression).toBeNull()
  })
})
