/**
 * Bases in a backup of the site. Ids are kept, because the text of a page names the view that it
 * shows by its id. Pages are named by their path, because a restored page can get another id.
 */
import {
  type AppError,
  type BaseProperty,
  type Json,
  type Principal,
  type PropertyConfig,
  type Result,
  conflict,
  err,
  isEditableType,
  isPropertyType,
  notFound,
  ok,
  parseConfig,
  parseValue,
  positionsAfter,
  validationError,
} from '@kawaii-wiki/core'
import type { BaseCell, BaseKind, BaseLifecycle, BaseLink, BaseRepository } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { valuesByRow } from './base-query.ts'
import { canBeRowOf, everyRow } from './base-rows.ts'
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

export interface BaseBackupService {
  /** The Bases of these pages, with the rows and views that belong to them. */
  export(reader: Principal | null, pages: readonly Pick<PageRecord, 'id' | 'path'>[]): Promise<BackedUpBase[]>
  /** Replaces the Base with this id, or creates it. `pathOf` tells the path of a page by the id it had in the backup. */
  restore(principal: Principal | null, backup: BackedUpBase, pathOf: (oldId: string) => string | undefined): Promise<Result<RestoredBase, AppError>>
  /** The path of the page that the Base with this id belongs to, or null when there is none. */
  homeOf(id: string): Promise<string | null>
}

/** Whether the links of a relation are stored under this property, not under the one on the other side. */
const storesLinks = ({ type, config }: { readonly type: string; readonly config: unknown }): boolean =>
  type === 'relation' && (config as PropertyConfig).relation?.inverseOf === undefined

export const createBaseBackupService = ({ repository, pages, access, assets, users, onChange = () => undefined }: {
  readonly repository: BaseRepository
  readonly pages: Pick<PageService, 'getByPath'>
  readonly access: Pick<PageAccessService, 'visible'>
  readonly assets: Pick<AssetService, 'findById'>
  readonly users: () => Promise<readonly { readonly id: string }[]>
  readonly onChange?: (change: BaseChange) => void
}): BaseBackupService => {
  return {
    async homeOf(id) {
      const base = await repository.find(id)
      return base ? (await repository.findPages([base.pageId]))[0]?.path ?? '' : null
    },

    async export(reader, exported) {
      const paths = new Map(exported.map(({ id, path }) => [id, path]))
      const backups: BackedUpBase[] = []
      for (const base of await repository.list()) {
        const page = paths.get(base.pageId)
        if (page === undefined) continue
        const properties = await repository.listProperties(base.id)
        const values = valuesByRow(await repository.cellsOfProperties(properties.map(({ id }) => id)))
        // Links are written as the values of their rows. Formulas and rollups have none: they are worked out again.
        const relations = properties.filter(({ type, config }) => storesLinks({ type, config: JSON.parse(config) as PropertyConfig }))
        const links = await repository.listLinks(relations.map(({ id }) => id))
        // A link names a row. Whoever exports only takes along links to rows that they may see.
        const targets = await repository.findPages([...new Set(links.map(({ targetId }) => targetId))])
        const named = new Set((await access.visible(reader, targets)).map(({ id }) => id))
        for (const { propertyId, rowId, targetId } of links.filter(({ targetId }) => named.has(targetId))) {
          const row = values.get(rowId) ?? {}
          values.set(rowId, row)
          row[propertyId] = [...(row[propertyId] ?? []) as readonly string[], targetId]
        }
        backups.push({
          id: base.id, page, name: base.name, description: base.description, kind: base.kind, lifecycle: base.lifecycle, createdAt: base.createdAt,
          properties: properties.map(({ id, name, type, config }) => ({ id, name, type, config: JSON.parse(config) as Json })),
          views: (await repository.listViews(base.id))
            .filter(({ pageId }) => pageId === null || paths.has(pageId))
            .map(({ id, name, type, config, pageId }) => ({ id, name, type, config: JSON.parse(config) as Json, page: pageId === null ? null : paths.get(pageId)! })),
          rows: (await everyRow(repository, base.id)).flatMap(({ id }) => paths.has(id) ? [{ page: paths.get(id)!, values: values.get(id) ?? {} }] : []),
        })
      }
      return backups
    },

    async restore(principal, backup, pathOf) {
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
      const schemaVersion = (existing?.schemaVersion ?? 0) + 1
      let skippedValues = 0
      const links: BaseLink[] = []
      const cellsOf = async (rowId: string, values: Readonly<Record<string, unknown>>): Promise<BaseCell[]> => {
        const cells: BaseCell[] = []
        for (const [propertyId, value] of Object.entries(values)) {
          const property = properties.find(({ id }) => id === propertyId)
          const moved = property && isReference(property.type) && Array.isArray(value) ? await allHere(property.type, value) : value
          if (Array.isArray(value) && Array.isArray(moved) && moved.length < value.length) skippedValues += 1
          if (property && storesLinks(property)) {
            if (Array.isArray(moved)) links.push(...moved.map((targetId) => ({ propertyId, rowId, targetId: String(targetId) })))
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
      const relationIds = properties.filter(storesLinks).map(({ id }) => id)
      for (const { propertyId, rowId, targetId } of await repository.listLinks(relationIds, later.map(({ id }) => id))) {
        const row = theirValues.get(rowId) ?? {}
        theirValues.set(rowId, row)
        row[propertyId] = [...(row[propertyId] ?? []) as readonly string[], targetId]
      }
      // A backup has no links to rows that whoever made it could not see. Restoring it does not take those away.
      const current = existing ? await repository.listLinks(relationIds, usable.map(({ id }) => id)) : []
      const targets = await repository.findPages([...new Set(current.map(({ targetId }) => targetId))])
      const seen = new Set((await access.visible(principal, targets)).map(({ id }) => id))
      const unseen = Map.groupBy(current.filter(({ targetId }) => !seen.has(targetId)), ({ rowId }) => rowId)
      const all = [...usable, ...later.map(({ id }) => ({ id, values: theirValues.get(id) ?? {} }))]
      const places = positionsAfter(null, all.length)
      const rows = []
      for (const [index, { id, values }] of all.entries()) {
        const cells = await cellsOf(id, values)
        rows.push({
          row: { pageId: id, baseId: backup.id, position: places[index]!, version: 1, updatedBy: userId, updatedAt: now }, cells, schemaVersion,
          links: [...new Map([...links.splice(0), ...unseen.get(id) ?? []].map((link) => [`${link.propertyId}/${link.targetId}`, link])).values()],
        })
      }

      /** Conditions on pages name the pages by the ids they have here. */
      const movedFilter = async (node: unknown): Promise<unknown> => {
        if (typeof node !== 'object' || node === null) return node
        const { and, or, property, value } = node as Record<string, unknown>
        if (Array.isArray(and)) return { and: await Promise.all(and.map(movedFilter)) }
        if (Array.isArray(or)) return { or: await Promise.all(or.map(movedFilter)) }
        const type = properties.find(({ id }) => id === property)?.type
        if ((type !== 'page' && type !== 'relation') || value === undefined) return node
        const move = async (id: unknown) => await here('page', String(id)) ?? id
        return { ...node, value: Array.isArray(value) ? await Promise.all(value.map(move)) : await move(value) }
      }

      const propertyPlaces = positionsAfter(null, properties.length)
      const viewPlaces = positionsAfter(null, backup.views.length)
      const views = (await Promise.all(backup.views.map(async ({ id, name, type, config, page }, index) => {
        const pageId = page === null ? null : await pageAt(page)
        const settings = { ...(config ?? {}) as Record<string, unknown> }
        if (settings.filter !== undefined) settings.filter = await movedFilter(settings.filter)
        return page !== null && pageId === null ? [] : [{
          id, baseId: backup.id, pageId, name, type, config: JSON.stringify(settings), position: viewPlaces[index]!, version: 1, createdBy: userId, createdAt: now, updatedAt: now,
        }]
      }))).flat()
      if (!views.some(({ pageId }) => pageId === null)) return err(validationError('The backup of this Base is damaged', 'bases'))

      const others = (await repository.list()).filter(({ id }) => id !== backup.id)
      for (const { id } of others) {
        const theirs = [...await repository.listProperties(id), ...await repository.listViews(id)]
        if (theirs.some((item) => ids.includes(item.id))) return err(conflict('Another Base has the same properties already'))
      }
      await repository.replace({
        id: backup.id, pageId: home, name: backup.name, description: backup.description, kind: backup.kind, lifecycle: backup.lifecycle,
        schemaVersion, createdBy: existing?.createdBy ?? userId, createdAt: backup.createdAt, updatedAt: now,
      }, properties.map(({ id, name, type, config }, index) => ({
        id, baseId: backup.id, name, type, config: JSON.stringify(config ?? {}), position: propertyPlaces[index]!, createdAt: now, updatedAt: now,
      })), views, rows)
      const restored = { rows: usable.length, skippedRows: backup.rows.length - usable.length, skippedValues, keptRows: later.length }
      onChange({ action: 'base.restore', actorId: userId, baseId: backup.id, home: backup.page, data: { name: backup.name, replaced: existing !== undefined, ...restored } })
      return ok(restored)
    },
  }
}
