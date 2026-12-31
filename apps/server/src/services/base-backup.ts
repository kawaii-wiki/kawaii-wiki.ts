/**
 * Bases in a backup of the site. Ids are kept, because the text of a page names the view that it
 * shows by its id. Pages are named by their path, because a restored page can get another id.
 */
import {
  type AppError,
  type AutomationConfig,
  type BaseProperty,
  type Json,
  type Principal,
  type PropertyConfig,
  type Result,
  AUTOMATION_LIMITS,
  can,
  conflict,
  err,
  isEditableType,
  keepUnseen,
  isPropertyType,
  notFound,
  ok,
  orderRowProperties,
  parseAutomation,
  parseConfig,
  parseValue,
  positionsAfter,
  readRowLayout,
  readViewConfig,
  savedRowLayout,
  validationError, managesSpaceAt,
} from '@kawaii-wiki/core'
import type { BaseAutomationRecord, BaseFlowRepository } from '../repositories/base-flows.ts'
import type { BaseCell, BaseKind, BaseLifecycle, BaseLink, BaseRepository, BaseRowWrite, BaseTemplateRecord } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { limitedProperties, withAccess } from './base-access.ts'
import { toProperty } from './base-compute.ts'
import { valuesByRow } from './base-query.ts'
import { areSides, canBeRowOf, everyRow, visibleProperties } from './base-rows.ts'
import { TEMPLATE_LIMITS, canFill, keepUnread, namesPages } from './base-templates.ts'
import type { BaseChange } from './bases.ts'
import type { AssetService } from './assets.ts'
import type { PageAccessService } from './page-access.ts'
import type { PageService } from './pages.ts'

export interface BackedUpBase {
  readonly id: string
  readonly page: string
  readonly name: string
  readonly description: string
  readonly kind: BaseKind
  readonly lifecycle: BaseLifecycle
  readonly createdAt: number
  readonly properties: readonly { readonly id: string; readonly name: string; readonly type: string; readonly config: unknown }[]
  readonly views: readonly {
    readonly id: string
    readonly name: string
    readonly type: string
    readonly config: unknown
    /** The page whose text shows the view, unless it is one of the Base's own. */
    readonly page: string | null
  }[]
  readonly rows: readonly { readonly page: string; readonly values: Readonly<Record<string, unknown>> }[]
  /** Not in backups from before these existed: what is there stays then. */
  readonly locked?: boolean
  readonly defaultTemplate?: string | null
  readonly templates?: readonly BackedUpTemplate[]
  readonly automations?: readonly BackedUpAutomation[]
  /** Which properties the pages of rows show, and in what order. */
  readonly rowLayout?: readonly { readonly property: string; readonly hidden?: boolean }[]
}

export interface BackedUpAutomation {
  readonly id: string
  readonly name: string
  /** For whoever reads the file. A restored automation is switched off until someone switches it on. */
  readonly enabled: boolean
  readonly config: unknown
}

export interface BackedUpTemplate {
  readonly id: string
  readonly name: string
  readonly title: string
  readonly content: string
  readonly values: Readonly<Record<string, unknown>>
}

export interface RestoredBase {
  readonly rows: number
  /** Rows whose page is missing, is a row of another Base, or cannot be a row of this one. */
  readonly skippedRows: number
  /** Values that do not fit the type of their property, or name a person, page or file that is not here. */
  readonly skippedValues: number
  /** Rows of the Base that the backup does not know, added after it was made. They stay. */
  readonly keptRows: number
}

/** What else the restore that a Base is part of brings. */
export interface RestoreScope {
  /** The Bases that are restored with it. */
  readonly bases: readonly BackedUpBase[]
  /** Whether the pages that are restored include one at this path. */
  carries(path: string): boolean
  /**
   * The whole site is restored: what the backup says replaces what is there, also on pages that whoever
   * restores may not see, such as those of personal spaces. Without it, only what they may edit changes.
   */
  readonly everything?: boolean
}

/** Why a restore of less than the whole site leaves a Base alone. */
export const lockedAgainstRestore = (): AppError => conflict('This Base is locked; unlock it before you restore it')

export interface BaseBackupService {
  /**
   * The Bases of these pages, with the rows and views that belong to them. Templates and automations go along
   * only where the reader may add rows, unless the file is of the `wholeSite`, which takes all of them. Whether
   * a form is open is no part of a backup: a form view comes back closed.
   */
  export(reader: Principal | null, pages: readonly Pick<PageRecord, 'id' | 'path'>[], options?: { readonly wholeSite?: boolean }): Promise<BackedUpBase[]>
  /**
   * Replaces the Base with this id, or creates it. `pathOf` tells the path of a page by the id it had in the
   * backup. What the backup cannot tell stays as it is: links to pages that it does not carry, relations with
   * Bases that are not restored, and links that whoever restores may not change.
   */
  restore(principal: Principal | null, backup: BackedUpBase, pathOf: (oldId: string) => string | undefined, scope?: RestoreScope): Promise<Result<RestoredBase, AppError>>
  /** The path of the page that the Base with this id belongs to, or null when there is none. */
  homeOf(id: string): Promise<string | null>
  /** Whether there is a Base with this id that is locked. */
  isLocked(id: string): Promise<boolean>
}

/** Whether the links of a relation are stored under this property, not under the one on the other side. */
const storesLinks = ({ type, config }: { readonly type: string; readonly config: unknown }): boolean =>
  type === 'relation' && (config as PropertyConfig).relation?.inverseOf === undefined

export const createBaseBackupService = ({ repository, flows, pages, access, assets, users, onChange = () => undefined }: {
  readonly repository: BaseRepository
  readonly flows: Pick<BaseFlowRepository, 'listAutomations' | 'findAutomation' | 'saveAutomation'>
  readonly pages: Pick<PageService, 'getByPath'>
  readonly access: Pick<PageAccessService, 'canSee' | 'visible'>
  readonly assets: Pick<AssetService, 'findById'>
  readonly users: () => Promise<readonly { readonly id: string }[]>
  readonly onChange?: (change: BaseChange) => void
}): BaseBackupService => {
  /** Whether this person can see every Base that an automation adds rows to. */
  const seesTargets = async (principal: Principal | null, { actions }: AutomationConfig, carried: ReadonlySet<string> = new Set()): Promise<boolean> => {
    for (const action of actions) {
      if (action.type !== 'add_row' || carried.has(action.base)) continue
      const target = await repository.find(action.base)
      const [home] = target ? await repository.findPages([target.pageId]) : []
      if (target && (!home || !await access.canSee(principal, home))) return false
    }
    return true
  }

  return {
    async homeOf(id) {
      const base = await repository.find(id)
      return base ? (await repository.findPages([base.pageId]))[0]?.path ?? '' : null
    },

    async isLocked(id) {
      return (await repository.findSettings(id))?.locked === true && await repository.find(id) !== null
    },

    async export(reader, exported, { wholeSite = false } = {}) {
      const paths = new Map(exported.map(({ id, path }) => [id, path]))
      const backups: BackedUpBase[] = []
      for (const base of await repository.list()) {
        const page = paths.get(base.pageId)
        if (page === undefined) continue
        // Whoever exports takes along what they are told of, and what the pages of the file tell anyway.
        // Limited columns only go along where they may see them, except into a backup of the whole site.
        const all = (await repository.listProperties(base.id)).map(toProperty)
        const { properties, limited } = await visibleProperties(reader, base.id, all, { repository, access, everything: wholeSite }, (id) => paths.has(id))
        const unlimited = all.filter(({ id }) => !limited.has(id))
        /** Whether these settings say something about a column that stays out of the file. */
        const tells = (settings: string): boolean => [...limited].some((id) => settings.includes(id))
        const values = valuesByRow(await repository.cellsOfProperties(properties.map(({ id }) => id)))
        // Links are written as the values of their rows. Formulas and rollups have none: they are worked out again.
        const links = await repository.listLinks(properties.filter(storesLinks).map(({ id }) => id))
        // A link names a row. One that the file does not carry is only named to whoever may see it.
        const targets = await repository.findPages([...new Set(links.map(({ targetId }) => targetId))].filter((id) => !paths.has(id)))
        const named = new Set((await access.visible(reader, targets)).map(({ id }) => id))
        for (const { propertyId, rowId, targetId } of links.filter(({ targetId }) => paths.has(targetId) || named.has(targetId))) {
          const row = values.get(rowId) ?? {}
          values.set(rowId, row)
          row[propertyId] = [...(row[propertyId] ?? []) as readonly string[], targetId]
        }
        // Templates are for those who may add rows, and so are their copies. A backup of the whole site is not a
        // copy for its maker: it has to bring back everything, also what they may not edit.
        const settings = await repository.findSettings(base.id)
        const takesTemplates = wholeSite || can(reader, 'page:update', { path: page })
        const stored = takesTemplates ? await repository.listTemplates(base.id) : []
        const automations: BackedUpAutomation[] = []
        for (const { id, name, enabled, config } of takesTemplates ? await flows.listAutomations(base.id) : []) {
          const parsed = JSON.parse(config) as AutomationConfig
          if (wholeSite || (!tells(config) && await seesTargets(reader, parsed))) automations.push({ id, name, enabled, config: parsed })
        }
        const templates = stored.map((template) => ({ ...template, values: JSON.parse(template.cells) as Record<string, Json> }))
        const paged = properties.filter(namesPages)
        const linkedIds = [...new Set(templates.flatMap(({ values }) => paged.flatMap(({ id }) => (values[id] ?? []) as string[])))]
        const told = new Set((await access.visible(reader, await repository.findPages(linkedIds.filter((id) => !paths.has(id))))).map(({ id }) => id))
        const carriedValues = (values: Readonly<Record<string, Json>>): Record<string, Json> => Object.fromEntries(properties.filter(canFill).flatMap((property) => {
          const value = values[property.id]
          if (value === undefined) return []
          return [[property.id, namesPages(property) ? (value as string[]).filter((id) => paths.has(id) || told.has(id)) : value]]
        }))
        const arranged = await repository.findRowLayout(base.id)
        backups.push({
          rowLayout: orderRowProperties(properties, arranged ? readRowLayout(JSON.parse(arranged)) : [])
            .map(({ property, hidden }) => ({ property: property.id, hidden })),
          locked: settings?.locked ?? false,
          // Where the templates are left out, the file says nothing about the default, so a restore keeps the one that is there.
          ...(takesTemplates ? { defaultTemplate: templates.some(({ id }) => id === settings?.defaultTemplate) ? settings!.defaultTemplate : null } : {}),
          ...(automations.length ? { automations } : {}),
          templates: templates.map(({ id, name, title, content, values }) => ({ id, name, title, content, values: carriedValues(values) })),
          id: base.id, page, name: base.name, description: base.description, kind: base.kind, lifecycle: base.lifecycle, createdAt: base.createdAt,
          properties,
          views: (await repository.listViews(base.id))
            .filter(({ pageId }) => pageId === null || paths.has(pageId))
            .map(({ id, name, type, config, pageId }) => ({
              id, name, type, config: (tells(config) ? readViewConfig(JSON.parse(config), unlimited) : JSON.parse(config)) as Json,
              page: pageId === null ? null : paths.get(pageId)!,
            })),
          rows: (await everyRow(repository, base.id)).flatMap(({ id }) => paths.has(id) ? [{ page: paths.get(id)!, values: values.get(id) ?? {} }] : []),
        })
      }
      return backups
    },

    async restore(principal, backup, pathOf, scope = { bases: [], carries: () => false }) {
      // Everything is checked first: the Base that is there now is only replaced by one that can be written.
      const ids = [...backup.properties, ...backup.views].map(({ id }) => id)
      if (!backup.id || !backup.name.trim() || ids.includes('') || new Set(ids).size !== ids.length) return err(validationError('The backup of this Base is damaged', 'bases'))
      const found = new Map<string, Promise<string | null>>()
      const pageAt = (path: string): Promise<string | null> => {
        const known = found.get(path) ?? pages.getByPath(path).then((page) => page.ok ? page.value.id : null)
        found.set(path, known)
        return known
      }
      const home = await pageAt(backup.page)
      if (!home) return err(notFound(`No page at "${backup.page}"`))

      const people = new Set((await users()).map(({ id }) => id))
      /** The id that stands here for what the backup refers to, or null when there is nothing. */
      const here = async (type: string, id: string): Promise<string | null> => {
        if (type === 'person') return people.has(id) ? id : null
        if (type === 'file') {
          const file = await assets.findById(id, principal)
          return file.ok && file.value ? id : null
        }
        const moved = await pageAt(pathOf(id) ?? '')
        return moved ?? ((await repository.findPages([id])).length ? id : null)
      }
      // A linked row is a page too. The other Base may be restored after this one.
      const isReference = (type: string): boolean => type === 'person' || type === 'file' || type === 'page' || type === 'relation'
      const allHere = async (type: string, ids: readonly unknown[]): Promise<string[]> =>
        (await Promise.all(ids.map((id) => here(type, String(id))))).filter((id) => id !== null)

      const properties: BaseProperty[] = []
      for (const { id, name, type, config } of backup.properties) {
        const settings = { ...config as Record<string, unknown> }
        if (isReference(type) && Array.isArray(settings.default)) settings.default = await allHere(type, settings.default)
        // A type from a later version is kept as it is.
        const checked = isPropertyType(type) ? parseConfig({ id, name, type }, settings) : ok(config as PropertyConfig)
        if (!checked.ok) return checked
        properties.push({ id, name, type, config: checked.value })
      }

      const now = Date.now()
      const userId = principal?.id ?? null
      const existing = await repository.find(backup.id)
      const settings = await repository.findSettings(backup.id)
      const everything = scope.everything === true
      if (existing && settings?.locked && !everything) return err(lockedAgainstRestore())
      const templates = backup.templates ?? []
      const templateIds = templates.map(({ id }) => id)
      if (templates.length > TEMPLATE_LIMITS.templates || new Set(templateIds).size !== templateIds.length
        || templates.some(({ id, name, content }) => !id || !name.trim() || content.length > TEMPLATE_LIMITS.content)) {
        return err(validationError('The backup of this Base is damaged', 'bases'))
      }
      const schemaVersion = (existing?.schemaVersion ?? 0) + 1

      const current = existing ? (await repository.listProperties(backup.id)).map(toProperty) : []
      // What one does not see, one does not replace.
      if (!everything && (await limitedProperties(principal, backup.id, current, repository)).size) {
        return err(conflict('Properties of this Base that you cannot see would be replaced; ask whoever manages this space to restore it'))
      }
      // A limited column that the file does not have may be one that its maker could not see: it stays, with what
      // it holds. A backup of the whole site has every column.
      const limited = everything ? new Set<string>() : await limitedProperties(null, backup.id, current, repository)
      const stay = current.filter(({ id }) => limited.has(id) && !properties.some((property) => property.id === id))
      const staying = new Set(stay.map(({ id }) => id))
      const together = new Set([backup.id, ...scope.bases.map(({ id }) => id)])
      /** The properties of the Base that a relation leads to: as the file has them if it is restored too. */
      const sidesIn = async (baseId: string): Promise<BaseProperty[]> => {
        if (!together.has(baseId)) return (await repository.listProperties(baseId)).map(toProperty)
        const file = baseId === backup.id ? backup : scope.bases.find(({ id }) => id === baseId)!
        return file.properties.map(({ id, name, type, config }) => ({ id, name, type, config: (config ?? {}) as PropertyConfig }))
      }
      const paired = async (property: BaseProperty): Promise<boolean> =>
        property.config.relation !== undefined && (await sidesIn(property.config.relation.base)).some((other) => areSides(backup.id, property, other))

      /** Whether whoever restores can see everywhere that a button adds rows, as one who makes it has to. */
      const mayLeadTo = async ({ config }: BaseProperty): Promise<boolean> => {
        for (const action of config.button?.actions ?? []) {
          if (action.type !== 'add_row' || everything || together.has(action.base)) continue
          const target = await repository.find(action.base)
          const [targetHome] = target ? await repository.findPages([target.pageId]) : []
          if (!targetHome || !await access.canSee(principal, targetHome)) return false
        }
        return true
      }

      let skippedValues = 0
      const restoredProperties: BaseProperty[] = []
      for (const property of properties) {
        if (property.type === 'button' && !await mayLeadTo(property)) {
          const kept = current.find(({ id, type }) => id === property.id && type === 'button')
          if (kept) restoredProperties.push(kept)
          else skippedValues += 1
          continue
        }
        const before = current.find(({ id, type }) => id === property.id && type === 'relation')
        // To change one side of a two-way relation changes what the rows of the other Base show.
        if (before?.config.relation && !together.has(before.config.relation.base) && await paired(before)) {
          restoredProperties.push(before)
          continue
        }
        const relation = property.type === 'relation' ? property.config.relation : undefined
        if (relation?.inverseOf !== undefined && !await paired(property)) {
          // The side that stored the links is not there. A side that took them over goes on storing them.
          if (before && storesLinks(before)) {
            restoredProperties.push({ ...property, config: before.config })
            continue
          }
          // One whose other Base is here without that side takes over. Without the Base, it waits for it.
          if (together.has(relation.base) || await repository.find(relation.base)) {
            restoredProperties.push({ ...property, config: { ...property.config, relation: { base: relation.base } } })
            continue
          }
        }
        restoredProperties.push(property)
      }
      // The file has nothing to say about a relation with a Base that is not restored: it may have been left out.
      restoredProperties.push(...current.filter(({ id, type, config }) =>
        type === 'relation' && config.relation !== undefined && !together.has(config.relation.base) && !restoredProperties.some((other) => other.id === id)))
      // So may a button that adds rows where the one who made the file could not look.
      for (const property of current) {
        if (property.type === 'button' && !restoredProperties.some(({ id }) => id === property.id) && !await mayLeadTo(property)) restoredProperties.push(property)
      }
      restoredProperties.push(...stay.filter(({ id }) => !restoredProperties.some((other) => other.id === id)))
      // A restore never takes a limit off: a file from before it must not show what has been limited since.
      // And only whoever manages the space decides who sees a property that is there: a file is no way around that.
      const decides = everything || managesSpaceAt(principal, backup.page)
      for (const [index, property] of restoredProperties.entries()) {
        const present = current.find(({ id }) => id === property.id)
        const limit = present?.config.access
        if (present && (!decides || (limit && !property.config.access))) {
          restoredProperties[index] = { ...property, config: withAccess(property.config, limit) }
        }
      }

      /** The cells of relations that lose some of what the file links, by property and row. */
      const cut = new Set<string>()
      /** What the file says each row links to, by property and row. */
      const told = new Map<string, string[]>()
      const cellsOf = async (rowId: string, values: Readonly<Record<string, unknown>>): Promise<BaseCell[]> => {
        const cells: BaseCell[] = []
        for (const [propertyId, value] of Object.entries(values)) {
          const property = restoredProperties.find(({ id }) => id === propertyId)
          const moved = property && isReference(property.type) && Array.isArray(value) ? await allHere(property.type, value) : value
          if (Array.isArray(value) && Array.isArray(moved) && moved.length < value.length) skippedValues += 1
          if (property && storesLinks(property)) {
            if (Array.isArray(moved)) told.set(`${propertyId}/${rowId}`, [...new Set(moved.map(String))])
            else skippedValues += 1
            continue
          }
          const parsed = property && isEditableType(property.type) ? parseValue(property, moved) : null
          if (property && !isPropertyType(property.type)) cells.push({ rowId, propertyId, value: JSON.stringify(value) })
          else if (!parsed?.ok) skippedValues += 1
          else if (parsed.value !== null) cells.push({ rowId, propertyId, value: JSON.stringify(parsed.value) })
        }
        return cells
      }

      const rowIds = await Promise.all(backup.rows.map(({ page }) => pageAt(page)))
      const taken = new Set((await repository.findRows(rowIds.filter((id) => id !== null))).filter(({ baseId }) => baseId !== backup.id).map(({ id }) => id))
      const usable = backup.rows.flatMap(({ page, values }, index) => {
        const id = rowIds[index]!
        return id === null || id === home || taken.has(id) || rowIds.indexOf(id) !== index || !canBeRowOf(backup.page, page) ? [] : [{ id, values }]
      })
      // Rows that were added since the backup was made, or were in the trash then, are not taken out.
      const restoredIds = new Set(usable.map(({ id }) => id))
      const later = existing ? (await everyRow(repository, backup.id)).filter(({ id }) => !restoredIds.has(id) && id !== home) : []
      const theirValues = valuesByRow(await repository.cellsOfRows(later.map(({ id }) => id)))
      const stayingValues = valuesByRow(staying.size ? await repository.cellsOfProperties([...staying]) : [])
      const all = [
        ...usable.map(({ id, values }) => ({ id, values: { ...values, ...stayingValues.get(id) } })),
        ...later.map(({ id }) => ({ id, values: theirValues.get(id) ?? {} })),
      ]
      const places = positionsAfter(null, all.length)
      const rows: BaseRowWrite[] = []
      for (const [index, { id, values }] of all.entries()) {
        rows.push({
          row: { pageId: id, baseId: backup.id, position: places[index]!, version: 1, updatedBy: userId, updatedAt: now }, cells: await cellsOf(id, values), schemaVersion,
        })
      }

      // ── Links ──
      const storingNow = current.filter(storesLinks)
      const linksNow = storingNow.length ? await repository.listLinks(storingNow.map(({ id }) => id)) : []
      const linked = Map.groupBy(linksNow, ({ propertyId, rowId }) => `${propertyId}/${rowId}`)
      const linkedNow = linksNow.flatMap(({ rowId, targetId }) => [rowId, targetId])
      const involved = await repository.findPages([...new Set([...linkedNow, ...[...told.values()].flat()])])
      const visible = new Set((await access.visible(principal, involved)).map(({ id }) => id))
      const paths = new Map(involved.map(({ id, path }) => [id, path]))
      const sees = (id: string): boolean => everything || visible.has(id)
      const edits = (id: string): boolean => everything || (visible.has(id) && can(principal, 'page:update', { path: paths.get(id)! }))
      const carried = (id: string): boolean => pathOf(id) !== undefined || (paths.has(id) && scope.carries(paths.get(id)!))

      /** The links of one cell: what the file says, and what it may not take away. */
      const merged = (property: BaseProperty, rowId: string): (BaseLink & { readonly fromFile: boolean })[] => {
        const key = `${property.id}/${rowId}`
        const now = (linked.get(key) ?? []).map(({ targetId }) => targetId)
        const link = (fromFile: boolean) => (targetId: string) => ({ propertyId: property.id, rowId, targetId, fromFile })
        // Rows that the backup does not have, and relations that it says nothing about, stay as they are.
        if (!restoredIds.has(rowId) || !properties.some((other) => other.id === property.id && storesLinks(other))) return now.map(link(false))
        const file = told.get(key) ?? []
        // The rows on the other side of a two-way relation show its links too, so only their editors change them.
        const twoWay = property.config.relation?.inverse !== undefined || current.some((other) => other.id === property.id && other.config.relation?.inverse !== undefined)
        const comes = file.filter((id) => now.includes(id) || !twoWay || edits(id))
        // Not told apart from a row that is not there.
        if (comes.length < file.length) cut.add(key)
        const stays = now.filter((id) => !file.includes(id) && !(carried(id) && (twoWay ? edits(id) : sees(id))))
        if (property.config.multiple === false && comes.length + stays.length > 1) {
          // One row only: a link that may not be taken away stays, and otherwise the file has the say.
          const locked = stays.filter((id) => twoWay && sees(id) && !edits(id))
          if (locked.length) return locked.map(link(false))
          if (comes.length) return comes.map(link(true))
        }
        return [...comes.map(link(true)), ...stays.map(link(false))]
      }

      const storing = restoredProperties.filter(storesLinks)
      let links = all.flatMap(({ id }) => storing.flatMap((property) => merged(property, id)))
      // Where the other side holds a single row, what the file links replaces what was linked from elsewhere.
      const single = new Set<string>()
      for (const { id, config } of storing) {
        const relation = config.relation
        if (relation?.inverse && (await sidesIn(relation.base)).some((other) => other.id === relation.inverse && other.config.multiple === false)) single.add(id)
      }
      const sideOf = ({ propertyId, targetId }: BaseLink): string => `${propertyId}/${targetId}`
      const claimed = new Set(links.filter((link) => link.fromFile && single.has(link.propertyId)).map(sideOf))
      // Unless a row that they see and may not edit holds it: that link stays, and the file's gives way.
      const held = new Set(links.filter((link) => !link.fromFile && claimed.has(sideOf(link)) && sees(link.rowId) && !edits(link.rowId)).map(sideOf))
      links = links.filter((link) => {
        const stays = !claimed.has(sideOf(link)) || link.fromFile !== held.has(sideOf(link))
        if (!stays && link.fromFile) cut.add(`${link.propertyId}/${link.rowId}`)
        return stays
      })
      const written: BaseLink[] = links.map(({ propertyId, rowId, targetId }) => ({ propertyId, rowId, targetId }))

      // A side that was removed comes back, and stores the links again. Those the file does not tell go over to it.
      for (const { id } of storingNow) {
        const source = restoredProperties.find((property) => property.id === id)?.config.relation?.inverseOf
        if (source === undefined) continue
        for (const { rowId, targetId } of linksNow.filter(({ propertyId }) => propertyId === id)) {
          if (!(restoredIds.has(rowId) && carried(targetId) && edits(targetId))) written.push({ propertyId: source, rowId: targetId, targetId: rowId })
        }
      }
      // They are written in one go, so it does not matter with which row.
      if (rows.length && written.length) rows[0] = { ...rows[0]!, links: written }

      /** Conditions on pages name the pages by the ids they have here. */
      const movedFilter = async (node: unknown): Promise<unknown> => {
        if (typeof node !== 'object' || node === null) return node
        const { and, or, property, value } = node as Record<string, unknown>
        if (Array.isArray(and)) return { and: await Promise.all(and.map(movedFilter)) }
        if (Array.isArray(or)) return { or: await Promise.all(or.map(movedFilter)) }
        const type = restoredProperties.find(({ id }) => id === property)?.type
        if ((type !== 'page' && type !== 'relation') || value === undefined) return node
        const move = async (id: unknown) => await here('page', String(id)) ?? id
        return { ...node, value: Array.isArray(value) ? await Promise.all(value.map(move)) : await move(value) }
      }

      const propertyPlaces = positionsAfter(null, restoredProperties.length)
      const viewPlaces = positionsAfter(null, backup.views.length)
      const views = (await Promise.all(backup.views.map(async ({ id, name, type, config, page }, index) => {
        const pageId = page === null ? null : await pageAt(page)
        let settings = { ...(config ?? {}) as Record<string, unknown> }
        if (settings.filter !== undefined) settings.filter = await movedFilter(settings.filter)
        // Nor does the file say anything about what a view does with a column that it does not have.
        const stored = staying.size ? (await repository.listViews(backup.id)).find((view) => view.id === id) : undefined
        if (stored) settings = { ...keepUnseen(readViewConfig(JSON.parse(stored.config), current), readViewConfig(settings, restoredProperties), staying) }
        return page !== null && pageId === null ? [] : [{
          id, baseId: backup.id, pageId, name, type, config: JSON.stringify(settings), position: viewPlaces[index]!, version: 1, createdBy: userId, createdAt: now, updatedAt: now,
        }]
      }))).flat()
      if (!views.some(({ pageId }) => pageId === null)) return err(validationError('The backup of this Base is damaged', 'bases'))

      const others = (await repository.list()).filter(({ id }) => id !== backup.id)
      for (const { id } of others) {
        const theirs = [...await repository.listProperties(id), ...await repository.listViews(id)]
        if (theirs.some((item) => ids.includes(item.id))) return err(conflict('Another Base has the same properties already'))
        if ((await repository.listTemplates(id)).some((item) => templateIds.includes(item.id))) return err(conflict('Another Base has the same properties already'))
      }

      // ── Templates ──
      const before = await repository.listTemplates(backup.id)
      const { properties: shownNow } = await visibleProperties(principal, backup.id, current, { repository, access, everything })
      /** What whoever restores is shown of a template that is there now: the rest of it stays. */
      const readOf = async (values: Readonly<Record<string, Json>>): Promise<Record<string, Json>> => {
        const read: Record<string, Json> = {}
        for (const { id } of shownNow.filter(namesPages)) {
          if (values[id] === undefined) continue
          const linked = await repository.findPages(values[id] as string[])
          read[id] = (await access.visible(principal, linked)).map((page) => page.id)
        }
        return read
      }
      const restoredTemplates: BaseTemplateRecord[] = []
      const templatePlaces = positionsAfter(null, templates.length + before.length)
      for (const { id, name, title, content, values } of templates) {
        let cells: Record<string, Json> = {}
        for (const [propertyId, value] of Object.entries(values)) {
          const property = restoredProperties.find((candidate) => candidate.id === propertyId)
          if (!property || !canFill(property)) {
            skippedValues += 1
            continue
          }
          const moved = isReference(property.type) && Array.isArray(value) ? await allHere(property.type, value) : value
          if (property.type === 'relation') {
            if (Array.isArray(moved)) cells[propertyId] = moved.map(String)
            continue
          }
          const parsed = parseValue(property, moved)
          if (!parsed.ok) skippedValues += 1
          else if (parsed.value !== null) cells[propertyId] = parsed.value
        }
        const stored = before.find((template) => template.id === id)
        if (stored && staying.size) {
          const held = JSON.parse(stored.cells) as Record<string, Json>
          cells = { ...cells, ...Object.fromEntries(Object.entries(held).filter(([propertyId]) => staying.has(propertyId))) }
        }
        if (stored && !everything) {
          const held = JSON.parse(stored.cells) as Record<string, Json>
          cells = keepUnread(held, await readOf(held), cells, current, shownNow)
        }
        restoredTemplates.push({
          id, baseId: backup.id, name: name.trim().slice(0, TEMPLATE_LIMITS.name), title: title.slice(0, TEMPLATE_LIMITS.title), content,
          cells: JSON.stringify(cells), position: templatePlaces[restoredTemplates.length]!, createdAt: stored?.createdAt ?? now, updatedAt: now,
        })
      }
      // Templates that were added since the backup was made stay, like rows.
      for (const template of before.filter(({ id }) => !templateIds.includes(id))) {
        restoredTemplates.push({ ...template, position: templatePlaces[restoredTemplates.length]! })
      }
      const wanted = backup.defaultTemplate === undefined ? settings?.defaultTemplate ?? null : backup.defaultTemplate
      const restoredSettings = {
        baseId: backup.id, locked: backup.locked ?? settings?.locked ?? false,
        defaultTemplate: restoredTemplates.some(({ id }) => id === wanted) ? wanted : null,
      }
      // A file from before there was an arrangement leaves the one that is there.
      let rowLayout = await repository.findRowLayout(backup.id) ?? null
      if (backup.rowLayout !== undefined) {
        const unseen = new Set(everything ? [] : current.map(({ id }) => id))
        for (const { id } of shownNow) unseen.delete(id)
        const saved = savedRowLayout(rowLayout ? readRowLayout(JSON.parse(rowLayout)) : [], readRowLayout(backup.rowLayout), restoredProperties, unseen)
        rowLayout = saved.length ? JSON.stringify(saved) : null
      }
      await repository.replace({
        id: backup.id, pageId: home, name: backup.name, description: backup.description, kind: backup.kind, lifecycle: backup.lifecycle,
        schemaVersion, createdBy: existing?.createdBy ?? userId, createdAt: backup.createdAt, updatedAt: now,
      }, restoredProperties.map(({ id, name, type, config }, index) => ({
        id, baseId: backup.id, name, type, config: JSON.stringify(config ?? {}), position: propertyPlaces[index]!, createdAt: now, updatedAt: now,
      })), views, rows, { settings: restoredSettings, templates: restoredTemplates, rowLayout })

      // ── Automations ──
      // Those that the file changes or brings come switched off: what runs by itself, someone here switches on.
      let automations = (await flows.listAutomations(backup.id)).length
      for (const { id, name, config } of backup.automations ?? []) {
        const current: BaseAutomationRecord | undefined = await flows.findAutomation(id)
        const parsed = parseAutomation(config, restoredProperties)
        const stored = parsed.ok ? JSON.stringify(parsed.value) : ''
        if (current && current.config === stored && current.name === name) continue
        // Not one of another Base, and not one that reaches where whoever restores cannot look.
        const mayWrite = userId !== null && parsed.ok && name.trim() && (!current || current.baseId === backup.id)
          && (current !== undefined || automations < AUTOMATION_LIMITS.perBase)
          && (everything || !current || await seesTargets(principal, JSON.parse(current.config) as AutomationConfig, together))
        if (!mayWrite) {
          skippedValues += 1
          continue
        }
        if (!current) automations += 1
        await flows.saveAutomation({
          id, baseId: backup.id, name: name.trim().slice(0, AUTOMATION_LIMITS.name), config: stored, enabled: false, ownerId: userId,
          createdAt: current?.createdAt ?? now, updatedAt: now,
        })
      }
      const restored = { rows: usable.length, skippedRows: backup.rows.length - usable.length, skippedValues: skippedValues + cut.size, keptRows: later.length }
      onChange({ action: 'base.restore', actorId: userId, baseId: backup.id, home: backup.page, data: { name: backup.name, replaced: existing !== undefined, ...restored } })
      return ok(restored)
    },
  }
}
