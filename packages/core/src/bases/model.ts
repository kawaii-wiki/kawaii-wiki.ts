/**
 * The vocabulary of a Base, a table whose rows are pages. Server and web app
 * share it, so a value means the same in the editor, the API and the database.
 */
import type { StoredFormula } from './formula/formula.ts'
import type { FormulaErrorCode, FormulaType } from './formula/types.ts'
import type { RollupFunction } from './rollup.ts'

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** Types whose value a person enters. */
export const EDITABLE_PROPERTY_TYPES = [
  'text', 'long_text', 'number', 'select', 'status', 'multi_select', 'date',
  'person', 'file', 'page', 'checkbox', 'url', 'email', 'phone',
] as const

/** Types whose value follows from the row itself. */
export const DERIVED_PROPERTY_TYPES = ['created_at', 'created_by', 'updated_at', 'updated_by'] as const

/** Links rows of one Base to rows of another. It is edited, but its value is not kept in a cell. */
export const LINK_PROPERTY_TYPES = ['relation'] as const

/** Types whose value is worked out when it is read, from what the reader may see. */
export const COMPUTED_PROPERTY_TYPES = ['formula', 'rollup'] as const

/** Types that hold no value: they do something to their row when they are pressed. */
export const ACTION_PROPERTY_TYPES = ['button'] as const

export const PROPERTY_TYPES = [
  ...EDITABLE_PROPERTY_TYPES, ...LINK_PROPERTY_TYPES, ...COMPUTED_PROPERTY_TYPES, ...ACTION_PROPERTY_TYPES, ...DERIVED_PROPERTY_TYPES,
] as const

export type EditablePropertyType = (typeof EDITABLE_PROPERTY_TYPES)[number]
export type DerivedPropertyType = (typeof DERIVED_PROPERTY_TYPES)[number]
export type ComputedPropertyType = (typeof COMPUTED_PROPERTY_TYPES)[number]
export type ActionPropertyType = (typeof ACTION_PROPERTY_TYPES)[number]
export type PropertyType = (typeof PROPERTY_TYPES)[number]

export const isEditableType = (type: string): type is EditablePropertyType =>
  (EDITABLE_PROPERTY_TYPES as readonly string[]).includes(type)
export const isDerivedType = (type: string): type is DerivedPropertyType =>
  (DERIVED_PROPERTY_TYPES as readonly string[]).includes(type)
export const isComputedType = (type: string): type is ComputedPropertyType =>
  (COMPUTED_PROPERTY_TYPES as readonly string[]).includes(type)
export const isActionType = (type: string): type is ActionPropertyType =>
  (ACTION_PROPERTY_TYPES as readonly string[]).includes(type)
export const isPropertyType = (type: string): type is PropertyType => (PROPERTY_TYPES as readonly string[]).includes(type)
/**
 * Every page says who made and changed it, so a column that repeats that cannot be limited. Nor can one
 * of files: they are attachments of the row's page, which whoever can see the page finds among its files.
 */
export const canLimit = ({ type }: { readonly type: string }): boolean => !isDerivedType(type) && type !== 'file'

/**
 * The limit as it is stored. Anything that is not a list of ids is left out, so that a limit that
 * cannot be read hides the column rather than showing it.
 */
export const readAccess = (input: unknown): PropertyAccess => {
  const list = (value: unknown): string[] => Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, ACCESS_LIMITS.subjects)
    : []
  const given = typeof input === 'object' && input !== null ? input as { readonly users?: unknown; readonly groups?: unknown } : {}
  return { users: list(given.users), groups: list(given.groups) }
}

export const OPTION_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'] as const
export type OptionColor = (typeof OPTION_COLORS)[number]

export const STATUS_GROUPS = ['todo', 'doing', 'done'] as const
export type StatusGroup = (typeof STATUS_GROUPS)[number]

export interface SelectOption {
  /** Values refer to this, so an option can be renamed, recoloured and reordered. */
  readonly id: string
  readonly name: string
  readonly color: OptionColor
  /** For `status`: which of the three stages the option belongs to. */
  readonly group?: StatusGroup
}

export const NUMBER_FORMATS = ['plain', 'comma', 'percent', 'currency'] as const
export type NumberFormat = (typeof NUMBER_FORMATS)[number]

export interface PropertyConfig {
  readonly options?: readonly SelectOption[]
  readonly numberFormat?: NumberFormat
  readonly currency?: string
  readonly precision?: number
  /** For `date`: new values carry a time of day. */
  readonly withTime?: boolean
  /** For `person`, `file` and `page`: more than one is allowed. */
  readonly multiple?: boolean
  /** The value of a new row. */
  readonly default?: Json
  readonly relation?: RelationConfig
  readonly formula?: StoredFormula
  readonly rollup?: RollupConfig
  readonly button?: ButtonConfig
  /** Who may see this column. Without it, everyone who may see the row. */
  readonly access?: PropertyAccess
}

/**
 * The people and groups that may see a limited column. Whoever manages the space of the Base's page
 * sees it too. An empty list leaves it to them.
 */
export interface PropertyAccess {
  readonly users: readonly string[]
  /** The keys of groups. */
  readonly groups: readonly string[]
}

export const ACCESS_LIMITS = { subjects: 100 } as const

export interface RelationConfig {
  /** The Base whose rows are linked. */
  readonly base: string
  /** The property of that Base which shows the same links from the other side. */
  readonly inverse?: string
  /** Set on the side that only shows the links: the property that stores them. */
  readonly inverseOf?: string
  /** What the two sides of a two-way relation of a Base with itself mean. */
  readonly role?: RelationRole
}

/**
 * `subitems`: the storing side names the one parent of a row, the other side its sub-items.
 * `dependencies`: the storing side names what a row waits for, the other side what waits for it.
 * Neither may lead back to the row it started from.
 */
export const RELATION_ROLES = ['subitems', 'dependencies'] as const
export type RelationRole = (typeof RELATION_ROLES)[number]

/** Values of a button that are only known when it is pressed. */
export const BUTTON_TOKENS = ['today', 'now', 'me'] as const
export type ButtonToken = (typeof BUTTON_TOKENS)[number]

export type ButtonAction =
  /** Writes a value into the row of the button. `null` empties the cell. */
  | { readonly type: 'set'; readonly property: string; readonly value: Json; readonly token?: ButtonToken }
  /** Creates a row, from a template of its Base if one is named. */
  | {
    readonly type: 'add_row'
    readonly base: string
    readonly template?: string
    readonly title?: string
    /** A relation of that Base to this one, which the new row is linked to the row of the button through. */
    readonly link?: string
  }

export interface ButtonConfig {
  readonly actions: readonly ButtonAction[]
}

export const BUTTON_LIMITS = { actions: 10, title: 200 } as const

export interface RollupConfig {
  /** A relation of the same Base. */
  readonly relation: string
  /** The property of the related Base, or `title`. */
  readonly target: string
  readonly function: RollupFunction
  /** What the rollup came to when it was saved. */
  readonly result: FormulaType
}

/** Why a cell of a computed property has no value, by property id. */
export type CellErrors = Readonly<Record<string, FormulaErrorCode>>

export interface BaseProperty {
  readonly id: string
  readonly name: string
  /** A type this version does not know is kept with its values, and cannot be edited. */
  readonly type: string
  readonly config: PropertyConfig
  /** Told to readers, not kept: only some see this property, by its own limit or that of one it shows. */
  readonly limited?: boolean
}

/** `2026-12-29`, or a wall-clock time in a named time zone: `2026-12-29T09:30` with `Asia/Tokyo`. */
export interface DateValue {
  readonly start: string
  readonly end?: string
  readonly timeZone?: string
}

/** A row as queries see it. `values` holds only what is not empty. */
export interface BaseRow {
  readonly id: string
  readonly title: string
  readonly position: string
  readonly createdAt: number
  readonly createdBy: string | null
  readonly updatedAt: number
  readonly updatedBy: string | null
  readonly values: Readonly<Record<string, Json>>
}

/** The title of the row's page. It is always there and is not a stored property. */
export const TITLE_PROPERTY: BaseProperty = { id: 'title', name: 'Title', type: 'title', config: {} }
