/** Automations of a Base: what happens by itself when a row is added or changed. */
import type { AppError } from '../errors.ts'
import { validationError } from '../errors.ts'
import { err, ok, type Result } from '../result.ts'
import { type BaseProperty, type ButtonAction, type Json, isEditableType } from './model.ts'
import { parseConfig, parseValue } from './values.ts'

export type AutomationTrigger =
  | { readonly type: 'row_added' }
  /** When a property of a row gets another value, or with `value` when it gets that one. */
  | { readonly type: 'row_changed'; readonly property: string; readonly value?: Json }

/** What a button can do, and telling the webhooks of the site. */
export type AutomationAction = ButtonAction | { readonly type: 'webhook' }

export interface AutomationConfig {
  readonly trigger: AutomationTrigger
  readonly actions: readonly AutomationAction[]
}

export const AUTOMATION_LIMITS = {
  /** Automations of one Base. */
  perBase: 20,
  name: 200,
  /** How many automations can set off one another, one after the other. */
  chain: 5,
  /** How many runs one change by a person can lead to, altogether. */
  runsPerChange: 50,
  /** Runs that are listed. */
  runs: 50,
} as const

/** Whether a property can be watched for changes. */
export const canTrigger = ({ type }: Pick<BaseProperty, 'type'>): boolean => isEditableType(type) || type === 'relation'

/** Whether a trigger can name the value that the property has to get. */
export const canMatchValue = ({ type }: Pick<BaseProperty, 'type'>): boolean =>
  ['text', 'number', 'select', 'status', 'multi_select', 'checkbox'].includes(type)

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseTrigger = (input: unknown, properties: readonly BaseProperty[]): Result<AutomationTrigger, AppError> => {
  const refused = err(validationError('The automation watches something that it cannot watch', 'trigger'))
  if (!isObject(input)) return refused
  if (input.type === 'row_added') return ok({ type: 'row_added' })
  if (input.type !== 'row_changed') return refused
  const property = properties.find(({ id }) => id === input.property)
  if (!property || !canTrigger(property)) return refused
  if (input.value === undefined || input.value === null || input.value === '') return ok({ type: 'row_changed', property: property.id })
  if (!canMatchValue(property)) return refused
  // A box that is not checked holds no value, so what it is waited to become is kept as said.
  if (property.type === 'checkbox') return typeof input.value === 'boolean' ? ok({ type: 'row_changed', property: property.id, value: input.value }) : refused
  // A list matches a value that is among its entries, so one entry is named.
  const single = property.type === 'multi_select' ? { ...property, type: 'select' as const } : property
  const value = parseValue(single, input.value)
  if (!value.ok) return value
  return value.value === null ? refused : ok({ type: 'row_changed', property: property.id, value: value.value })
}

/** Checks the form of the settings. Whether the actions fit the Bases is checked by the server, with the rights of whoever saves them. */
export const parseAutomation = (input: unknown, properties: readonly BaseProperty[]): Result<AutomationConfig, AppError> => {
  if (!isObject(input)) return err(validationError('The settings of the automation are malformed', 'config'))
  const trigger = parseTrigger(input.trigger, properties)
  if (!trigger.ok) return trigger
  const refused = err(validationError('An automation has 1 to 10 actions', 'actions'))
  const actions = input.actions
  if (!Array.isArray(actions) || !actions.length || actions.length > 10) return refused
  const webhooks = actions.filter((action) => isObject(action) && action.type === 'webhook').length
  if (webhooks > 1) return refused
  const rest = actions.filter((action) => !(isObject(action) && action.type === 'webhook'))
  // The other actions are those of a button.
  const parsed = rest.length ? parseConfig({ id: 'automation', name: 'Automation', type: 'button' }, { button: { actions: rest } }) : null
  if (parsed && !parsed.ok) return err(validationError('The settings of the automation are malformed', 'actions'))
  const writes = [...(parsed?.value.button?.actions ?? [])]
  return ok({
    trigger: trigger.value,
    actions: actions.map((action) => isObject(action) && action.type === 'webhook' ? { type: 'webhook' as const } : writes.shift()!),
  })
}

const same = (one: Json | undefined, other: Json | undefined): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null)

/** Whether a change of a row is what an automation waits for. `changed` holds the new values of the properties that changed. */
export const triggers = (trigger: AutomationTrigger, kind: 'added' | 'changed', changed: Readonly<Record<string, Json>>): boolean => {
  if (trigger.type === 'row_added') return kind === 'added'
  if (kind !== 'changed' || !(trigger.property in changed)) return false
  if (trigger.value === undefined) return true
  const value = changed[trigger.property]
  if (typeof trigger.value === 'boolean') return Boolean(value) === trigger.value
  return Array.isArray(value) ? value.some((item) => same(item as Json, trigger.value)) : same(value, trigger.value)
}
