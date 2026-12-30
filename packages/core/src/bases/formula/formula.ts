/**
 * A formula from its text to the value of a cell: the type check that the editor
 * and the server share, the way a formula is stored, and the interpreter.
 */
import { applyFunction, FORMULA_FUNCTIONS, type FormulaFunction, type Parameter } from './functions.ts'
import { type BinaryOperator, type FormulaNode, type SyntaxCode, FormulaSyntaxError, parseFormula, quoted } from './parse.ts'
import {
  type FormulaType, type FormulaValue, type StepBudget,
  FormulaError, FORMULA_LIMITS, isEmptyValue, isListType, itemType, listOf,
} from './types.ts'
import { bounded, compareValues, dateUnit, finite, sameValue, textOf } from './values.ts'

/** A property as a formula may name it. `type` is null for one a formula cannot read. */
export interface FormulaProperty {
  readonly id: string
  readonly name: string
  readonly type: FormulaType | null
}

export type DiagnosticCode = SyntaxCode | 'unknown_function' | 'arguments' | 'unknown_property' | 'unusable_property' | 'type' | 'unit'

/** What is wrong with a formula, and where. The editor words it in the reader's language. */
export interface FormulaDiagnostic {
  readonly code: DiagnosticCode
  readonly from: number
  readonly to: number
  readonly name?: string
  readonly expected?: string
  readonly found?: FormulaType
}

export interface CheckedFormula {
  /** With the `+` between texts told apart from the `+` between numbers. */
  readonly tree: FormulaNode | null
  readonly type: FormulaType
  /** The properties the formula reads. */
  readonly refs: readonly string[]
  readonly diagnostics: readonly FormulaDiagnostic[]
}

// ── Types ────────────────────────────────────────────────────────────────────

const fits = (wanted: Parameter, type: FormulaType): boolean => {
  if (type === 'any' || wanted === 'any') return true
  if (wanted === 'list') return isListType(type)
  if (wanted === 'numbers') return type === 'number' || type === 'list:number' || type === 'list:any'
  return type === (wanted === 'unit' ? 'text' : wanted)
}

/** The type of a value that may be either of two, or null when they cannot be mixed. */
const unify = (one: FormulaType, other: FormulaType): FormulaType | null => {
  if (one === other || other === 'any') return one
  if (one === 'any') return other
  if (!isListType(one) || !isListType(other)) return null
  return listOf(itemType(one) === 'any' ? other : itemType(other) === 'any' ? one : 'any')
}

const check = (tree: FormulaNode, lookup: (ref: string) => FormulaProperty | undefined): CheckedFormula => {
  const diagnostics: FormulaDiagnostic[] = []
  const refs = new Set<string>()
  const report = (node: FormulaNode, code: DiagnosticCode, details: Partial<FormulaDiagnostic> = {}): 'any' => {
    diagnostics.push({ code, from: node.from, to: node.to, ...details })
    return 'any'
  }
  const expect = (node: FormulaNode, type: FormulaType, wanted: Parameter): void => {
    if (!fits(wanted, type)) report(node, 'type', { expected: wanted, found: type })
  }

  const visit = (node: FormulaNode): [FormulaNode, FormulaType] => {
    switch (node.type) {
      case 'literal':
        return [node, typeof node.value === 'number' ? 'number' : typeof node.value === 'boolean' ? 'checkbox' : node.value === '' ? 'any' : 'text']
      case 'property': {
        const property = lookup(node.ref)
        if (!property) return [node, report(node, 'unknown_property', { name: node.ref })]
        refs.add(property.id)
        return [node, property.type ?? report(node, 'unusable_property', { name: property.name })]
      }
      case 'unary': {
        const [argument, type] = visit(node.argument)
        const wanted = node.operator === '-' ? 'number' : 'checkbox'
        expect(node.argument, type, wanted)
        return [{ ...node, argument }, wanted]
      }
      case 'binary': return visitBinary(node)
      case 'conditional': {
        const [test, testType] = visit(node.test)
        expect(node.test, testType, 'checkbox')
        const [yes, one] = visit(node.yes)
        const [otherwise, other] = visit(node.otherwise)
        const type = unify(one, other) ?? report(node.otherwise, 'type', { expected: one, found: other })
        return [{ ...node, test, yes, otherwise }, type]
      }
      case 'call': return visitCall(node)
    }
  }

  const visitBinary = (node: FormulaNode & { readonly type: 'binary' }): [FormulaNode, FormulaType] => {
    const [left, one] = visit(node.left)
    const [right, other] = visit(node.right)
    const made = (type: FormulaType, operator: BinaryOperator | '&' = node.operator as BinaryOperator): [FormulaNode, FormulaType] =>
      [{ ...node, operator, left, right }, type]
    const both = (wanted: Parameter): void => {
      expect(node.left, one, wanted)
      expect(node.right, other, wanted)
    }
    switch (node.operator) {
      case '&&': case '||':
        both('checkbox')
        return made('checkbox')
      case '==': case '!=': return made('checkbox')
      case '<': case '<=': case '>': case '>=': {
        for (const [part, type] of [[node.left, one], [node.right, other]] as const) {
          if (!['number', 'text', 'date', 'any'].includes(type)) report(part, 'type', { expected: 'number', found: type })
        }
        if (unify(one, other) === null) report(node.right, 'type', { expected: one, found: other })
        return made('checkbox')
      }
      case '+': {
        if (one === 'text' || other === 'text') return made('text', '&')
        both('number')
        return made(one === 'number' || other === 'number' ? 'number' : 'any')
      }
      default:
        both('number')
        return made('number')
    }
  }

  const visitCall = (node: FormulaNode & { readonly type: 'call' }): [FormulaNode, FormulaType] => {
    const definition = FORMULA_FUNCTIONS.get(node.name.toLowerCase())
    const visited = node.args.map(visit)
    const made = { ...node, args: visited.map(([argument]) => argument) }
    const types = visited.map(([, type]) => type)
    if (!definition) return [made, report(node, 'unknown_function', { name: node.name })]
    const least = definition.params.length - (definition.optional ?? 0)
    const most = definition.rest ? FORMULA_LIMITS.arguments : definition.params.length
    if (types.length < least || types.length > most) return [made, report(node, 'arguments', { name: definition.name, expected: definition.signature })]
    const branches = (values: readonly number[]): FormulaType => values.reduce<FormulaType>((type, at) => {
      return unify(type, types[at]!) ?? report(node.args[at]!, 'type', { expected: type, found: types[at]! })
    }, 'any')
    if (definition.name === 'if') {
      expect(node.args[0]!, types[0]!, 'checkbox')
      return [made, branches([1, 2])]
    }
    if (definition.name === 'ifs') {
      const values: number[] = []
      for (let at = 0; at < types.length; at += 2) {
        if (at + 1 === types.length) values.push(at)
        else {
          expect(node.args[at]!, types[at]!, 'checkbox')
          values.push(at + 1)
        }
      }
      return [made, branches(values)]
    }
    types.forEach((type, at) => {
      const wanted = definition.params[at] ?? definition.rest!
      expect(node.args[at]!, type, wanted)
      const argument = node.args[at]!
      if (wanted === 'unit' && argument.type === 'literal' && typeof argument.value === 'string' && !dateUnit(argument.value)) {
        report(argument, 'unit', { name: argument.value })
      }
    })
    return [made, typeof definition.returns === 'function' ? definition.returns(types) : definition.returns]
  }

  const [checkedTree, type] = visit(tree)
  return { tree: checkedTree, type, refs: [...refs], diagnostics }
}

const byName = (properties: readonly FormulaProperty[]): ((name: string) => FormulaProperty | undefined) =>
  (name) => properties.find((property) => property.name === name)

/** Everything that is wrong with a formula as somebody wrote it, and the type of its value. */
export const checkFormula = (source: string, properties: readonly FormulaProperty[]): CheckedFormula => {
  try {
    return check(parseFormula(source), byName(properties))
  } catch (error) {
    if (!(error instanceof FormulaSyntaxError)) throw error
    return { tree: null, type: 'any', refs: [], diagnostics: [{ code: error.code, from: error.from, to: error.to }] }
  }
}

// ── Storing ──────────────────────────────────────────────────────────────────

export const FORMULA_VERSION = 1

/** Properties are written as ids, so that a renamed property keeps its place in the formula. */
export interface StoredFormula {
  readonly version: number
  readonly expression: string
  /** What each property was called, to name one that is gone. */
  readonly names: Readonly<Record<string, string>>
  readonly result: FormulaType
}

const propertySpans = (tree: FormulaNode): (FormulaNode & { readonly type: 'property' })[] => {
  switch (tree.type) {
    case 'property': return [tree]
    case 'unary': return propertySpans(tree.argument)
    case 'binary': return [...propertySpans(tree.left), ...propertySpans(tree.right)]
    case 'conditional': return [...propertySpans(tree.test), ...propertySpans(tree.yes), ...propertySpans(tree.otherwise)]
    case 'call': return tree.args.flatMap(propertySpans)
    default: return []
  }
}

const rewrite = (source: string, tree: FormulaNode, name: (ref: string) => string): string => propertySpans(tree)
  .sort((one, other) => other.from - one.from)
  .reduce((text, { from, to, ref }) => `${text.slice(0, from)}${quoted(name(ref))}${text.slice(to)}`, source)

export const bindFormula = (
  source: string, properties: readonly FormulaProperty[],
): { readonly ok: true; readonly formula: StoredFormula } | { readonly ok: false; readonly diagnostics: readonly FormulaDiagnostic[] } => {
  const checked = checkFormula(source, properties)
  if (checked.diagnostics.length || !checked.tree) return { ok: false, diagnostics: checked.diagnostics }
  const find = byName(properties)
  const names: Record<string, string> = {}
  const expression = rewrite(source, checked.tree, (name) => {
    const { id } = find(name)!
    names[id] = name
    return id
  })
  return { ok: true, formula: { version: FORMULA_VERSION, expression, names, result: checked.type } }
}

/** Reading a stored formula is the same work every time, and many are read at once. The last ones are kept. */
const parsed = new Map<string, FormulaNode>()
const parseStored = (expression: string): FormulaNode => {
  let tree = parsed.get(expression)
  if (!tree) {
    tree = parseFormula(expression, FORMULA_LIMITS.stored)
    if (parsed.size >= 1_000) parsed.delete(parsed.keys().next().value!)
    parsed.set(expression, tree)
  }
  return tree
}

/** The ids of the properties that a stored formula names, whether they still exist or not. */
export const formulaRefs = (stored: StoredFormula): readonly string[] => {
  if (stored.version !== FORMULA_VERSION) return []
  try {
    return [...new Set(propertySpans(parseStored(stored.expression)).map(({ ref }) => ref))]
  } catch {
    return []
  }
}

/** The formula as its editor reads it: with the names the properties have now. */
export const showFormula = (stored: StoredFormula, properties: readonly Pick<FormulaProperty, 'id' | 'name'>[]): string => {
  if (stored.version !== FORMULA_VERSION) return stored.expression
  try {
    return rewrite(stored.expression, parseStored(stored.expression), (id) =>
      properties.find((property) => property.id === id)?.name ?? stored.names[id] ?? id)
  } catch {
    return stored.expression
  }
}

// ── Running ──────────────────────────────────────────────────────────────────

export interface EvaluationContext {
  readonly now: number
  readonly budget: StepBudget
  /** The value of a property of the row. Throws a `FormulaError` when it has none. */
  readonly property: (id: string) => FormulaValue
}

export interface CompiledFormula {
  readonly type: FormulaType
  readonly refs: readonly string[]
  /** Throws a `FormulaError` for a cell without a value, and `BudgetExhausted` when the request has run long enough. */
  readonly run: (context: EvaluationContext) => FormulaValue
}

const truth = (value: FormulaValue): boolean => {
  if (value === null || value === '') return false
  if (typeof value !== 'boolean') throw new FormulaError('type')
  return value
}

const numberOf = (value: FormulaValue): number | null => {
  if (value === null || value === '') return null
  if (typeof value !== 'number') throw new FormulaError('type')
  return value
}

const arithmetic = (operator: BinaryOperator, one: FormulaValue, other: FormulaValue): FormulaValue => {
  const a = numberOf(one)
  const b = numberOf(other)
  if (a === null || b === null) return null
  if ((operator === '/' || operator === '%') && b === 0) throw new FormulaError('divide_by_zero')
  switch (operator) {
    case '+': return finite(a + b)
    case '-': return finite(a - b)
    case '*': return finite(a * b)
    case '/': return finite(a / b)
    case '%': return finite(a % b)
    default: return finite(a ** b)
  }
}

const run = (tree: FormulaNode, context: EvaluationContext): FormulaValue => {
  let steps: number = FORMULA_LIMITS.cellSteps
  const spend = (value: FormulaValue): FormulaValue => {
    const cost = 1 + (typeof value === 'string' || Array.isArray(value) ? Math.floor(value.length / 100) : 0)
    context.budget.spend(cost)
    steps -= cost
    if (steps < 0) throw new FormulaError('limit')
    return value
  }

  const evaluate = (node: FormulaNode): FormulaValue => spend(value(node))

  const value = (node: FormulaNode): FormulaValue => {
    switch (node.type) {
      case 'literal': return node.value
      case 'property': return bounded(context.property(node.ref))
      case 'unary': {
        const argument = evaluate(node.argument)
        if (node.operator === '!') return !truth(argument)
        const number = numberOf(argument)
        return number === null ? null : finite(-number)
      }
      case 'conditional': return truth(evaluate(node.test)) ? evaluate(node.yes) : evaluate(node.otherwise)
      case 'binary': {
        if (node.operator === '&&') return truth(evaluate(node.left)) && truth(evaluate(node.right))
        if (node.operator === '||') return truth(evaluate(node.left)) || truth(evaluate(node.right))
        const one = evaluate(node.left)
        const other = evaluate(node.right)
        switch (node.operator) {
          case '&': return bounded(textOf(one) + textOf(other))
          case '==': return sameValue(one, other)
          case '!=': return !sameValue(one, other)
          case '<': case '<=': case '>': case '>=': {
            if (isEmptyValue(one) || isEmptyValue(other)) return false
            const order = compareValues(one, other)
            return node.operator === '<' ? order < 0 : node.operator === '<=' ? order <= 0 : node.operator === '>' ? order > 0 : order >= 0
          }
          case '+': return typeof one === 'string' || typeof other === 'string' ? bounded(textOf(one) + textOf(other)) : arithmetic('+', one, other)
          default: return arithmetic(node.operator, one, other)
        }
      }
      case 'call': return call(node)
    }
  }

  const call = (node: FormulaNode & { readonly type: 'call' }): FormulaValue => {
    const definition: FormulaFunction | undefined = FORMULA_FUNCTIONS.get(node.name.toLowerCase())
    const { args } = node
    if (!definition) throw new FormulaError('unsupported')
    switch (definition.name) {
      case 'if': return truth(evaluate(args[0]!)) ? evaluate(args[1]!) : evaluate(args[2]!)
      case 'ifs': {
        for (let at = 0; at < args.length; at += 2) {
          if (at + 1 === args.length) return evaluate(args[at]!)
          if (truth(evaluate(args[at]!))) return evaluate(args[at + 1]!)
        }
        return null
      }
      case 'and': return args.every((argument) => truth(evaluate(argument)))
      case 'or': return args.some((argument) => truth(evaluate(argument)))
      case 'empty':
        try {
          return isEmptyValue(evaluate(args[0]!))
        } catch (error) {
          if (error instanceof FormulaError) return true
          throw error
        }
      default: return applyFunction(definition, args.map(evaluate), context)
    }
  }

  const result = evaluate(tree)
  return result === '' ? null : result
}

const fails = (code: 'unsupported'): CompiledFormula => ({
  type: 'any', refs: [], run: () => { throw new FormulaError(code) },
})

/** A stored formula, ready to run for many rows. `lookup` names what the properties are now. */
export const compileFormula = (stored: StoredFormula, lookup: (id: string) => FormulaProperty | undefined): CompiledFormula => {
  if (stored.version !== FORMULA_VERSION) return fails('unsupported')
  let checked: CheckedFormula
  try {
    checked = check(parseStored(stored.expression), lookup)
  } catch (error) {
    if (!(error instanceof FormulaSyntaxError)) throw error
    return fails('unsupported')
  }
  const tree = checked.tree!
  const missing = checked.diagnostics.some(({ code }) => code === 'unknown_property')
  return {
    type: checked.type,
    refs: checked.refs,
    run: (context) => {
      // Even a branch that is not taken names a property that is gone, so the whole formula says so.
      if (missing) throw new FormulaError('missing_reference')
      return run(tree, context)
    },
  }
}
