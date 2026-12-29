/**
 * The vocabulary of a Base, a table whose rows are pages. Server and web app
 * share it, so a value means the same in the editor, the API and the database.
 */

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }

/** Types whose value a person enters. */
export const EDITABLE_PROPERTY_TYPES = [
  'text', 'long_text', 'number', 'select', 'status', 'multi_select', 'date',
  'person', 'file', 'page', 'checkbox', 'url', 'email', 'phone',
] as const

/** Types whose value follows from the row itself. */
export const DERIVED_PROPERTY_TYPES = ['created_at', 'created_by', 'updated_at', 'updated_by'] as const

export const PROPERTY_TYPES = [...EDITABLE_PROPERTY_TYPES, ...DERIVED_PROPERTY_TYPES] as const

export type EditablePropertyType = (typeof EDITABLE_PROPERTY_TYPES)[number]
export type DerivedPropertyType = (typeof DERIVED_PROPERTY_TYPES)[number]
export type PropertyType = (typeof PROPERTY_TYPES)[number]

export const isEditableType = (type: string): type is EditablePropertyType =>
  (EDITABLE_PROPERTY_TYPES as readonly string[]).includes(type)
export const isDerivedType = (type: string): type is DerivedPropertyType =>
  (DERIVED_PROPERTY_TYPES as readonly string[]).includes(type)
export const isPropertyType = (type: string): type is PropertyType => isEditableType(type) || isDerivedType(type)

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
}

export interface BaseProperty {
  readonly id: string
  readonly name: string
  /** A type this version does not know is kept with its values, and cannot be edited. */
  readonly type: string
  readonly config: PropertyConfig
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
