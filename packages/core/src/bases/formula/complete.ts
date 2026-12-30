/** What the editor of a formula offers at the cursor. */
import type { FormulaProperty } from './formula.ts'
import { FORMULA_FUNCTIONS } from './functions.ts'
import { quoted } from './parse.ts'

export interface Completion {
  readonly kind: 'function' | 'property'
  readonly label: string
  readonly insert: string
  /** Where the cursor goes, counted from the start of `insert`. */
  readonly cursor: number
}

export interface Completions {
  /** The part of the source that a choice replaces. */
  readonly from: number
  readonly to: number
  readonly options: readonly Completion[]
}

const OPEN_NAME = /prop\(\s*(["'])((?:\\.|(?!\1)[^\\])*)$/i
const WORD = /[A-Za-z_][A-Za-z0-9_]*$/

export const completeFormula = (source: string, cursor: number, properties: readonly FormulaProperty[]): Completions => {
  const before = source.slice(0, cursor)
  const usable = properties.filter((property) => property.type !== null)
  const inName = OPEN_NAME.exec(before)
  if (inName) {
    const typed = inName[2]!.toLowerCase()
    const rest = /^(?:\\.|[^"'\\)])*["']?\)?/.exec(source.slice(cursor))![0]
    const from = before.length - inName[2]!.length - 1
    return {
      from,
      to: cursor + rest.length,
      options: usable.filter(({ name }) => name.toLowerCase().includes(typed)).map(({ name }) => {
        const insert = `${quoted(name)})`
        return { kind: 'property' as const, label: name, insert, cursor: insert.length }
      }),
    }
  }
  const word = WORD.exec(before)?.[0] ?? ''
  const typed = word.toLowerCase()
  const functions = [...FORMULA_FUNCTIONS.values()].filter(({ name }) => name.toLowerCase().startsWith(typed))
  return {
    from: cursor - word.length,
    to: cursor,
    options: [
      ...usable.filter(({ name }) => name.toLowerCase().includes(typed)).map(({ name }) => {
        const insert = `prop(${quoted(name)})`
        return { kind: 'property' as const, label: name, insert, cursor: insert.length }
      }),
      ...functions.map(({ name, signature, params }) => ({
        kind: 'function' as const, label: signature, insert: `${name}()`, cursor: name.length + (params.length ? 1 : 2),
      })),
    ],
  }
}
