/**
 * Buttons: a property without values that does something to its row when it is pressed.
 *
 * A button does nothing that the person who presses it could not do by hand. Its settings only say what
 * to do; every permission is checked again, with the rights of that person, each time it is pressed.
 */
import {
  type AppError,
  type BaseProperty,
  type ButtonAction,
  type Json,
  type Principal,
  can,
  dayOf,
  forbidden,
  isEditableType,
  notFound,
  parseConfig,
  validationError,
  wallClockOf,
} from '@kawaii-wiki/core'
import type { BaseRowEntry, BaseTemplateRecord } from '../repositories/bases.ts'
import type { OpenBase } from './bases.ts'

/** Stands for the path of a row that is not written yet. No page can have it, so no rule about a single page speaks of it. */
const UNWRITTEN = '\u0000'

/** Whether a button can write into a property. What it writes is typed or chosen when the button is made. */
export const canBeSet = ({ type }: Pick<BaseProperty, 'type'>): boolean => isEditableType(type) && type !== 'file' && type !== 'page'

export interface ButtonDependencies {
  /** `null` when there is no Base that they can see. */
  readonly find: (principal: Principal | null, baseId: string) => Promise<OpenBase | null>
  readonly templates: (baseId: string) => Promise<BaseTemplateRecord[]>
  /** Checks values as a row would take them, and refuses those that it would not. */
  readonly check: (principal: Principal | null, properties: readonly BaseProperty[], values: Readonly<Record<string, unknown>>) => Promise<readonly { readonly property: BaseProperty; readonly value: Json }[]>
  readonly refuse: (error: AppError) => never
}

/** Whether a property of another Base can link a new row there back to a row of this one. */
const leadsBack = (property: BaseProperty | undefined, baseId: string): boolean =>
  property?.type === 'relation' && property.config.relation?.base === baseId

/** The settings of a button, checked against what the one who makes it may see. */
export const configureButton = async (
  { find, templates, check, refuse }: ButtonDependencies,
  principal: Principal | null, opened: OpenBase, draft: Pick<BaseProperty, 'id' | 'name' | 'type'>, input: unknown,
): Promise<BaseProperty> => {
  const parsed = parseConfig(draft, input ?? {})
  if (!parsed.ok) return refuse(parsed.error)
  const actions: ButtonAction[] = []
  for (const action of parsed.value.button!.actions) {
    if (action.type === 'set') {
      const property = opened.properties.find(({ id }) => id === action.property)
      if (!property || !canBeSet(property)) refuse(validationError('A button can only set values that are typed or chosen', draft.name))
      if (action.token) {
        const fits = action.token === 'me' ? property!.type === 'person' : property!.type === 'date'
        if (!fits) refuse(validationError('A button can only set values that are typed or chosen', draft.name))
        actions.push(action)
        continue
      }
      const [checked] = await check(principal, opened.properties, { [property!.id]: action.value })
      actions.push({ ...action, value: checked!.value })
      continue
    }
    const target = await find(principal, action.base) ?? refuse(validationError('The Base of a button action was not found', draft.name))
    if (action.template !== undefined && !(target.canEdit && (await templates(action.base)).some(({ id }) => id === action.template))) {
      refuse(validationError('The template of a button action was not found', draft.name))
    }
    if (action.link !== undefined && !leadsBack(target.properties.find(({ id }) => id === action.link), opened.base.id)) {
      refuse(validationError('A button can only link a new row through a relation with this Base', draft.name))
    }
    actions.push(action)
  }
  return { ...draft, config: { button: { actions } } }
}

export interface PressedButton {
  /** Values that are written into the row of the button. */
  readonly values: Readonly<Record<string, unknown>>
  /** Rows that are created, in order. */
  readonly rows: readonly { readonly base: string; readonly title: string; readonly template?: string; readonly values: Readonly<Record<string, unknown>> }[]
}

/**
 * What pressing a button would do now, after everything that it needs was checked, so that a button that
 * one may only half use does nothing at all.
 */
export const planPress = async (
  { find, templates, check, refuse }: ButtonDependencies,
  principal: Principal | null, opened: OpenBase, entry: BaseRowEntry, button: BaseProperty, timeZone: string,
): Promise<PressedButton> => {
  const gone = validationError('This button refers to something that is not there any more; change its settings', button.name)
  const editsRow = can(principal, 'page:update', { path: entry.path })
  const now = Date.now()
  const values: Record<string, unknown> = {}
  const rows: PressedButton['rows'][number][] = []
  for (const action of button.config.button?.actions ?? []) {
    if (action.type === 'set') {
      const property = opened.properties.find(({ id }) => id === action.property)
      if (!property || !canBeSet(property)) refuse(gone)
      if (!editsRow) refuse(forbidden())
      values[property!.id] = action.token === 'me' ? [principal!.id]
        : action.token === 'today' ? { start: dayOf(now, timeZone) }
        : action.token === 'now' ? { start: wallClockOf(now, timeZone), timeZone }
        : action.value
      continue
    }
    const target = await find(principal, action.base) ?? refuse(gone)
    if (target.base.lifecycle !== 'active' || !target.canEdit || !can(principal, 'page:create', { path: `${target.home.path}/${UNWRITTEN}` })) refuse(forbidden())
    const template = action.template === undefined ? undefined : (await templates(action.base)).find(({ id }) => id === action.template) ?? refuse(gone)
    const link = action.link === undefined ? undefined : target.properties.find(({ id }) => id === action.link)
    if (action.link !== undefined) {
      if (!leadsBack(link, opened.base.id)) refuse(gone)
      // The row of the button shows the link too, so whoever makes it has to be able to edit that row.
      if ((link!.config.relation!.inverse || link!.config.relation!.inverseOf) && !editsRow) refuse(forbidden())
    }
    rows.push({
      base: action.base,
      title: action.title || template?.title || button.name,
      ...(action.template === undefined ? {} : { template: action.template }),
      values: link ? { [link.id]: [entry.id] } : {},
    })
  }
  if (!button.config.button?.actions.length) refuse(notFound('Property not found'))
  if (Object.keys(values).length) await check(principal, opened.properties, values)
  return { values, rows }
}
