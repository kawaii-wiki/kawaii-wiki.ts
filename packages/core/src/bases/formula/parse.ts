/**
 * Reads a formula into a tree. The language is interpreted from this tree only:
 * nothing in a formula is ever handed to JavaScript or to a database.
 */
import { FORMULA_LIMITS } from './types.ts'

export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '^' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||'

interface Span {
  readonly from: number
  readonly to: number
}

export type FormulaNode = Span & (
  | { readonly type: 'literal'; readonly value: number | string | boolean }
  /** `from` and `to` are the quoted name, so that it can be rewritten in place. */
  | { readonly type: 'property'; readonly ref: string }
  | { readonly type: 'call'; readonly name: string; readonly args: readonly FormulaNode[] }
  | { readonly type: 'unary'; readonly operator: '-' | '!'; readonly argument: FormulaNode }
  /** `&` is `+` between texts. The type check decides which of the two is meant. */
  | { readonly type: 'binary'; readonly operator: BinaryOperator | '&'; readonly left: FormulaNode; readonly right: FormulaNode }
  | { readonly type: 'conditional'; readonly test: FormulaNode; readonly yes: FormulaNode; readonly otherwise: FormulaNode }
)

export type SyntaxCode = 'syntax' | 'too_long' | 'too_complex'

export class FormulaSyntaxError extends Error {
  readonly code: SyntaxCode
  readonly from: number
  readonly to: number
  constructor(code: SyntaxCode, from: number, to: number) {
    super(code)
    this.code = code
    this.from = from
    this.to = to
  }
}

interface Token extends Span {
  readonly kind: 'number' | 'string' | 'name' | 'symbol' | 'end'
  readonly text: string
  readonly value?: number | string
}

const SYMBOLS = ['==', '!=', '<=', '>=', '&&', '||', '+', '-', '*', '/', '%', '^', '<', '>', '!', '?', ':', '(', ')', ',', '.'] as const
const SPACE = /\s+/y
const NUMBER = /\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', '"': '"', "'": "'", '\\': '\\' }

const match = (pattern: RegExp, source: string, at: number): string | null => {
  pattern.lastIndex = at
  return pattern.exec(source)?.[0] ?? null
}

const tokenize = (source: string): Token[] => {
  const tokens: Token[] = []
  let at = 0
  while (at < source.length) {
    const space = match(SPACE, source, at)
    if (space !== null) {
      at += space.length
      continue
    }
    const from = at
    const first = source[at]!
    if (first === '"' || first === "'") {
      let value = ''
      for (at += 1; at < source.length && source[at] !== first; at += 1) {
        if (source[at] === '\\') {
          const escaped = ESCAPES[source[at + 1] ?? '']
          if (escaped === undefined) throw new FormulaSyntaxError('syntax', at, at + 2)
          value += escaped
          at += 1
        } else value += source[at]
      }
      if (at >= source.length) throw new FormulaSyntaxError('syntax', from, source.length)
      at += 1
      tokens.push({ kind: 'string', text: source.slice(from, at), value, from, to: at })
      continue
    }
    const number = match(NUMBER, source, at)
    if (number !== null) {
      at += number.length
      const value = Number(number)
      if (!Number.isFinite(value)) throw new FormulaSyntaxError('syntax', from, at)
      tokens.push({ kind: 'number', text: number, value, from, to: at })
      continue
    }
    const name = match(NAME, source, at)
    if (name !== null) {
      at += name.length
      tokens.push({ kind: 'name', text: name, from, to: at })
      continue
    }
    const symbol = SYMBOLS.find((candidate) => source.startsWith(candidate, at))
    if (!symbol) throw new FormulaSyntaxError('syntax', from, from + 1)
    at += symbol.length
    tokens.push({ kind: 'symbol', text: symbol, from, to: at })
  }
  tokens.push({ kind: 'end', text: '', from: source.length, to: source.length })
  return tokens
}

/** The words of a formula that are not inside quotes. */
export const wordsIn = (source: string): string[] => tokenize(source).filter(({ kind }) => kind === 'name').map(({ text }) => text)

/** From the loosest to the tightest. Each level is read from left to right. */
const LEVELS: readonly Readonly<Record<string, BinaryOperator>>[] = [
  { '||': '||', or: '||' },
  { '&&': '&&', and: '&&' },
  { '==': '==', '!=': '!=' },
  { '<': '<', '<=': '<=', '>': '>', '>=': '>=' },
  { '+': '+', '-': '-' },
  { '*': '*', '/': '/', '%': '%' },
]

/** `longest` is larger for a stored formula, whose names are written as ids. */
export const parseFormula = (source: string, longest: number = FORMULA_LIMITS.source): FormulaNode => {
  if (source.length > longest) throw new FormulaSyntaxError('too_long', longest, source.length)
  const tokens = tokenize(source)
  let next = 0
  let nodes = 0
  let nesting = 0

  const peek = (): Token => tokens[next]!
  const take = (): Token => tokens[next++]!
  const is = (text: string): boolean => peek().kind === 'symbol' && peek().text === text
  const expect = (text: string): Token => {
    if (!is(text)) throw new FormulaSyntaxError('syntax', peek().from, peek().to)
    return take()
  }
  const node = <T extends FormulaNode>(made: T): T => {
    nodes += 1
    if (nodes > FORMULA_LIMITS.nodes) throw new FormulaSyntaxError('too_complex', made.from, made.to)
    return made
  }
  const nested = <T>(read: () => T): T => {
    nesting += 1
    if (nesting > FORMULA_LIMITS.nesting) throw new FormulaSyntaxError('too_complex', peek().from, peek().to)
    const result = read()
    nesting -= 1
    return result
  }

  const expression = (): FormulaNode => nested(() => {
    const test = binary(0)
    if (!is('?')) return test
    take()
    const yes = expression()
    expect(':')
    const otherwise = expression()
    return node({ type: 'conditional', test, yes, otherwise, from: test.from, to: otherwise.to })
  })

  const binary = (level: number): FormulaNode => {
    if (level === LEVELS.length) return unary()
    let left = binary(level + 1)
    for (;;) {
      const token = peek()
      const key = token.kind === 'name' ? token.text.toLowerCase() : token.kind === 'symbol' ? token.text : ''
      if (!Object.hasOwn(LEVELS[level]!, key)) return left
      const operator = LEVELS[level]![key]!
      take()
      const right = binary(level + 1)
      left = node({ type: 'binary', operator, left, right, from: left.from, to: right.to })
    }
  }

  const unary = (): FormulaNode => {
    const token = peek()
    const operator = is('-') ? '-' : is('!') || (token.kind === 'name' && token.text.toLowerCase() === 'not') ? '!' : null
    if (!operator) return power()
    take()
    const argument = nested(unary)
    return node({ type: 'unary', operator, argument, from: token.from, to: argument.to })
  }

  const power = (): FormulaNode => {
    const left = postfix()
    if (!is('^')) return left
    take()
    const right = nested(unary)
    return node({ type: 'binary', operator: '^', left, right, from: left.from, to: right.to })
  }

  const argumentsAfter = (first: readonly FormulaNode[]): { args: FormulaNode[]; to: number } => {
    expect('(')
    const args = [...first]
    while (!is(')')) {
      args.push(expression())
      if (args.length > FORMULA_LIMITS.arguments) throw new FormulaSyntaxError('too_complex', peek().from, peek().to)
      if (!is(',')) break
      take()
    }
    return { args, to: expect(')').to }
  }

  const postfix = (): FormulaNode => {
    let value = primary()
    let chained = 0
    while (is('.')) {
      take()
      const name = take()
      if (name.kind !== 'name') throw new FormulaSyntaxError('syntax', name.from, name.to)
      const { args, to } = argumentsAfter([value])
      value = node({ type: 'call', name: name.text, args, from: name.from, to })
      chained += 1
      if (chained > FORMULA_LIMITS.nesting) throw new FormulaSyntaxError('too_complex', name.from, to)
    }
    return value
  }

  const primary = (): FormulaNode => {
    const token = take()
    if (token.kind === 'number' || token.kind === 'string') return node({ type: 'literal', value: token.value!, from: token.from, to: token.to })
    if (token.kind === 'symbol' && token.text === '(') {
      const inner = expression()
      expect(')')
      return inner
    }
    if (token.kind !== 'name') throw new FormulaSyntaxError('syntax', token.from, token.to)
    const lower = token.text.toLowerCase()
    if (lower === 'true' || lower === 'false') {
      if (!is('(')) return node({ type: 'literal', value: lower === 'true', from: token.from, to: token.to })
    }
    if (lower === 'prop') {
      expect('(')
      const name = take()
      if (name.kind !== 'string') throw new FormulaSyntaxError('syntax', name.from, name.to)
      expect(')')
      return node({ type: 'property', ref: name.value as string, from: name.from, to: name.to })
    }
    const { args, to } = argumentsAfter([])
    return node({ type: 'call', name: token.text, args, from: token.from, to })
  }

  const tree = expression()
  if (peek().kind !== 'end') throw new FormulaSyntaxError('syntax', peek().from, peek().to)
  return tree
}

/** A name as it is written inside a formula. */
export const quoted = (name: string): string => `"${name.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`
