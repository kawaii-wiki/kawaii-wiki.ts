/**
 * Who may see a limited column, and what goes with it.
 *
 * A column can be limited to people and groups. Whoever manages the space of the Base's page sees it
 * too. What is worked out from a limited column, or would show it, is limited with it: the other side of
 * a two-way relation, formulas and rollups that read it, and buttons that write it. A reader who is not
 * to see a column is served as if the Base did not have it.
 */
import {
  type BaseProperty,
  type Principal,
  type PropertyAccess,
  type PropertyConfig,
  TITLE_PROPERTY,
  formulaRefs,
  managesSpaceAt,
  readAccess,
  spaceKeyOf,
} from '@kawaii-wiki/core'
import type { BasePropertyRecord, BaseRepository } from '../repositories/bases.ts'
import { toProperty } from './base-compute.ts'

/** `homePath` is the path of the page of the Base, or null when there is none to tell who manages it. */
export const passesLimit = (principal: Principal | null, homePath: string | null, access: PropertyAccess): boolean => {
  if (!principal) return false
  const { users, groups } = readAccess(access)
  return users.includes(principal.id) || groups.some((group) => principal.groups?.includes(group))
    || (homePath !== null && managesSpaceAt(principal, homePath))
}

/** The settings with this limit in the place of the one they had. */
export const withAccess = (config: PropertyConfig, access: PropertyAccess | undefined): PropertyConfig => {
  const { access: _, ...settings } = config
  return access ? { ...settings, access } : settings
}

/** The limit of what stands for two: only those whom both name. */
export const bothLimits = (one: PropertyAccess | undefined, other: PropertyAccess | undefined): PropertyAccess | undefined => {
  if (!one || !other) return one ?? other
  return { users: one.users.filter((id) => other.users.includes(id)), groups: one.groups.filter((key) => other.groups.includes(key)) }
}

type Reference = readonly [baseId: string, propertyId: string]

/** What a property is worked out from, shows or writes, besides what it holds itself. */
const readsOf = (baseId: string, { type, config }: BaseProperty, own: ReadonlyMap<string, BaseProperty>): Reference[] => {
  if (type === 'relation') {
    const other = config.relation?.inverse ?? config.relation?.inverseOf
    return other ? [[config.relation!.base, other]] : []
  }
  if (type === 'formula') {
    return config.formula ? formulaRefs(config.formula).filter((id) => id !== TITLE_PROPERTY.id).map((id) => [baseId, id]) : []
  }
  if (type === 'rollup') {
    const rollup = config.rollup
    const through = rollup && own.get(rollup.relation)?.config.relation
    if (!rollup) return []
    return [[baseId, rollup.relation], ...(through && rollup.target !== TITLE_PROPERTY.id ? [[through.base, rollup.target] as const] : [])]
  }
  if (type !== 'button') return []
  return (config.button?.actions ?? []).flatMap((action): Reference[] => {
    if (action.type === 'set') return [[baseId, action.property]]
    return action.link === undefined ? [] : [[action.base, action.link]]
  })
}

export type LimitSource = Pick<BaseRepository, 'find' | 'findPages' | 'listProperties'>

/** One property and everything that it leads to, however far, each with the Base that it is in. */
const readerOfBases = (baseId: string, properties: readonly BaseProperty[], repository: LimitSource) => {
  const byBase = new Map<string, Promise<ReadonlyMap<string, BaseProperty>>>()
  const mapOf = (list: readonly BaseProperty[]) => new Map(list.map((property) => [property.id, property]))
  byBase.set(baseId, Promise.resolve(mapOf(properties)))
  const propertiesOf = (id: string): Promise<ReadonlyMap<string, BaseProperty>> => {
    let known = byBase.get(id)
    if (!known) {
      known = repository.listProperties(id).then((records: BasePropertyRecord[]) => mapOf(records.map(toProperty)))
      byBase.set(id, known)
    }
    return known
  }

  return async (propertyId: string): Promise<{ readonly base: string; readonly property: BaseProperty }[]> => {
    const seen = new Set<string>()
    const open: Reference[] = [[baseId, propertyId]]
    const reached: { readonly base: string; readonly property: BaseProperty }[] = []
    while (open.length) {
      const [base, id] = open.pop()!
      const key = `${base}/${id}`
      if (seen.has(key)) continue
      seen.add(key)
      const own = await propertiesOf(base)
      const property = own.get(id)
      if (!property) continue
      reached.push({ base, property })
      open.push(...readsOf(base, property, own))
    }
    return reached
  }
}

/**
 * The properties of a Base that this reader is not to see because of a limit: their own, or that of
 * something they build on. `properties` are those of the Base as they are, or are about to be. With
 * nobody as the reader, these are all that are limited in any way.
 */
export const limitedProperties = async (
  principal: Principal | null, baseId: string, properties: readonly BaseProperty[], repository: LimitSource,
): Promise<Set<string>> => {
  const reach = readerOfBases(baseId, properties, repository)
  const homes = new Map<string, Promise<string | null>>()
  const homeOf = (id: string): Promise<string | null> => {
    let known = homes.get(id)
    if (!known) {
      known = repository.find(id).then(async (base) => base ? (await repository.findPages([base.pageId]))[0]?.path ?? null : null)
      homes.set(id, known)
    }
    return known
  }

  const found = new Set<string>()
  for (const { id } of properties) {
    for (const { base, property } of await reach(id)) {
      const { access } = property.config
      if (!access || passesLimit(principal, principal ? await homeOf(base) : null, access)) continue
      found.add(id)
      break
    }
  }
  return found
}

/**
 * The names of the limited properties that this one shows, whose limits hold for it too, and of the
 * properties of the Base that show it, which are limited with it.
 */
export const limitLinks = async (
  baseId: string, propertyId: string, properties: readonly BaseProperty[], repository: LimitSource,
): Promise<{ readonly shows: string[]; readonly shownIn: string[] }> => {
  const reach = readerOfBases(baseId, properties, repository)
  const itself = (base: string, id: string): boolean => base === baseId && id === propertyId
  const shows = (await reach(propertyId)).filter(({ base, property }) => property.config.access && !itself(base, property.id)).map(({ property }) => property.name)
  const shownIn: string[] = []
  for (const { id, name } of properties) {
    if (id !== propertyId && (await reach(id)).some(({ base, property }) => itself(base, property.id))) shownIn.push(name)
  }
  return { shows, shownIn }
}

/**
 * Whether a move of pages would take columns that the mover cannot see to where others see them. Whoever
 * manages a space sees the limited columns of its Bases, so a Base that goes to another space changes who
 * that is, and a row that leaves its Base loses what it holds.
 */
export const movesUnseenColumns = async (
  principal: Principal | null,
  moves: readonly { readonly page: { readonly id: string; readonly path: string }; readonly newPath: string }[],
  parted: readonly { readonly baseId: string }[],
  repository: LimitSource & Pick<BaseRepository, 'list'>,
): Promise<boolean> => {
  const leaving = new Set(moves.filter(({ page, newPath }) => spaceKeyOf(page.path) !== spaceKeyOf(newPath)).map(({ page }) => page.id))
  if (!leaving.size && !parted.length) return false
  const left = new Set(parted.map(({ baseId }) => baseId))
  for (const { id } of (await repository.list()).filter(({ id, pageId }) => leaving.has(pageId) || left.has(id))) {
    const properties = (await repository.listProperties(id)).map(toProperty)
    if ((await limitedProperties(principal, id, properties, repository)).size) return true
  }
  return false
}

/** Stands where something of a limited column was. */
export const RESTRICTED = '[restricted]'

type Data = Readonly<Record<string, unknown>>

/**
 * The details of a change without anything that a limited column holds, or that it is set or filtered to.
 * Which columns changed stays, and who may see one, so that the audit log still says what happened.
 */
export const withoutLimited = (action: string, data: Data, properties: readonly BaseProperty[], limited: ReadonlySet<string>): Data => {
  const names = new Set(properties.filter(({ id }) => limited.has(id)).map(({ name }) => name))
  const mentions = (value: unknown): boolean => {
    const text = JSON.stringify(value) ?? ''
    return [...limited].some((id) => text.includes(id))
  }
  const swap = (keys: readonly string[], replace: (value: unknown) => unknown): Data =>
    ({ ...data, ...Object.fromEntries(keys.flatMap((key) => data[key] === undefined ? [] : [[key, replace(data[key])]])) })

  // The values of a row are listed by the names of their columns.
  if (action.startsWith('base.row.')) {
    return swap(['values', 'before', 'after'], (value) =>
      Object.fromEntries(Object.entries(value as Data).map(([name, held]) => [name, names.has(name) ? RESTRICTED : held])))
  }
  if (action.startsWith('base.property.')) {
    const own = limited.has(data.propertyId as string)
    return swap(['before', 'after'], (value) => {
      const side = value as { readonly config?: { readonly access?: unknown } }
      if (side.config === undefined || !(own || mentions(side.config))) return side
      const { access } = side.config
      return { ...side, config: RESTRICTED, ...(access ? { access } : {}) }
    })
  }
  if (action.startsWith('base.view.')) {
    return swap(['before', 'after'], (value) => {
      const view = value as { readonly config?: unknown }
      return mentions(view.config) ? { ...view, config: RESTRICTED } : view
    })
  }
  // An arrangement of the row page names columns by their ids: limited ones are left out of it.
  if (action === 'base.update') {
    return swap(['after'], (value) => {
      const side = value as { readonly rowLayout?: readonly { readonly property: string }[] }
      return side.rowLayout ? { ...side, rowLayout: side.rowLayout.filter(({ property }) => !limited.has(property)) } : side
    })
  }
  return swap(['trigger', 'actions'], (value) => mentions(value) ? RESTRICTED : value)
}
