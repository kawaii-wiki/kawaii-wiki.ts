/** A form is a view that asks for the values of a new row. Server and web app share what it may ask for. */
import type { AppError } from '../errors.ts'
import { validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { type BaseProperty, TITLE_PROPERTY } from './model.ts'

/**
 * What a form can ask for. Not people, pages or relations: to choose one, whoever fills the form in
 * would have to be shown what there is to choose from.
 */
export const FORM_PROPERTY_TYPES = [
  'text', 'long_text', 'number', 'select', 'status', 'multi_select', 'date', 'checkbox', 'url', 'email', 'phone', 'file',
] as const

/** Who may send a form: whoever can see the page of its Base, or whoever has its public link. */
export const FORM_AUDIENCES = ['members', 'public'] as const
export type FormAudience = (typeof FORM_AUDIENCES)[number]
export const isFormAudience = (value: unknown): value is FormAudience => (FORM_AUDIENCES as readonly unknown[]).includes(value)

export const FORM_LIMITS = {
  fields: 50, title: 200, label: 200, help: 1_000, description: 2_000, thanks: 500,
  /** A long text is shorter in a form than in a cell, because anyone who has the link can send one. */
  longText: 10_000,
  /** The title of the row that a form makes. */
  rowTitle: 200,
  /** How many answers a form takes before it closes, unless whoever opens it says another number. */
  answers: 500,
  mostAnswers: 10_000,
} as const

export interface FormField {
  /** A property of the Base, or `title`. */
  readonly property: string
  /** What the form asks. Without one, the name of the property. */
  readonly label?: string
  readonly help?: string
  readonly required?: boolean
}

export interface FormConfig {
  readonly title?: string
  readonly description?: string
  /** Said after an answer was taken. */
  readonly thanks?: string
  /** In the order they are asked. The title is asked first when it is not among them. */
  readonly fields: readonly FormField[]
  /** A person property that notes who answered. Only answers of people who are signed in are noted. */
  readonly respondent?: string
}

/** Whether a form of this audience may ask for a property. Uploading is only for those who are signed in. */
export const canAsk = ({ id, type }: Pick<BaseProperty, 'id' | 'type'>, audience: FormAudience = 'members'): boolean =>
  id === TITLE_PROPERTY.id || ((FORM_PROPERTY_TYPES as readonly string[]).includes(type) && (audience === 'members' || type !== 'file'))

/** The fields in the order they are asked, with the title, which every row needs. */
export const askedFields = ({ fields }: FormConfig): readonly FormField[] =>
  fields.some(({ property }) => property === TITLE_PROPERTY.id) ? fields : [{ property: TITLE_PROPERTY.id }, ...fields]

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOf = (value: unknown, limit: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined

const fieldOf = (input: unknown, properties: readonly BaseProperty[]): FormField | null => {
  if (!isObject(input)) return null
  const property = [TITLE_PROPERTY, ...properties].find(({ id }) => id === input.property)
  if (!property || !canAsk(property)) return null
  const label = textOf(input.label, FORM_LIMITS.label)
  const help = textOf(input.help, FORM_LIMITS.help)
  return {
    property: property.id,
    ...(label ? { label } : {}),
    ...(help ? { help } : {}),
    // A row without a title is none.
    ...(input.required === true && property.id !== TITLE_PROPERTY.id ? { required: true } : {}),
  }
}

const formOf = (input: Record<string, unknown>, fields: readonly FormField[], properties: readonly BaseProperty[]): FormConfig => {
  const title = textOf(input.title, FORM_LIMITS.title)
  const description = textOf(input.description, FORM_LIMITS.description)
  const thanks = textOf(input.thanks, FORM_LIMITS.thanks)
  const respondent = properties.find(({ id, type }) => id === input.respondent && type === 'person')?.id
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(thanks ? { thanks } : {}),
    fields,
    ...(respondent ? { respondent } : {}),
  }
}

/** Checks the settings of a form from outside. */
export const parseForm = (input: unknown, properties: readonly BaseProperty[]): Result<FormConfig, AppError> => {
  const refused = err(validationError('The form names a property that it cannot ask for', 'config'))
  if (!isObject(input)) return err(validationError('The settings of the view are malformed', 'config'))
  const given = input.fields ?? []
  if (!Array.isArray(given) || given.length > FORM_LIMITS.fields) return err(validationError(`A form has at most ${FORM_LIMITS.fields} fields`, 'config'))
  const fields = given.map((field) => fieldOf(field, properties))
  if (!fields.every((field) => field !== null) || new Set(fields.map((field) => field!.property)).size !== fields.length) return refused
  if (input.respondent !== undefined && input.respondent !== null && !properties.some(({ id, type }) => id === input.respondent && type === 'person')) return refused
  return ok(formOf(input, fields as FormField[], properties))
}

/** Reads stored settings. Fields whose property is gone, or is of another type now, are left out. */
export const readForm = (stored: unknown, properties: readonly BaseProperty[]): FormConfig => {
  if (!isObject(stored)) return { fields: [] }
  const fields = (Array.isArray(stored.fields) ? stored.fields : []).flatMap((field) => fieldOf(field, properties) ?? [])
  return formOf(stored, fields.filter(({ property }, index) => fields.findIndex((other) => other.property === property) === index), properties)
}
