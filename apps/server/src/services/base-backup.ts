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
import type { BaseCell, BaseKind, BaseLifecycle, BaseRepository, BaseRowEntry } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { valuesByRow } from './base-query.ts'
import type { BaseChange } from './bases.ts'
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
  /** Rows whose page is missing, or is a row of another Base. */
  readonly skippedRows: number
  /** Values that do not fit the type of their property. */
  readonly skippedValues: number
}

export interface BaseBackupService {
  /** The Bases of these pages, with the rows and views that belong to them. */
  export(pages: readonly Pick<PageRecord, 'id' | 'path'>[]): Promise<BackedUpBase[]>
  /** Replaces the Base with this id, or creates it. `pathOf` tells the path of a page by the id it had in the backup. */
  restore(principal: Principal | null, backup: BackedUpBase, pathOf: (oldId: string) => string | undefined): Promise<Result<RestoredBase, AppError>>
  exists(id: string): Promise<boolean>
}

export const createBaseBackupService = ({ repository, pages, onChange = () => undefined }: {
  readonly repository: BaseRepository
  readonly pages: Pick<PageService, 'getByPath'>
  readonly onChange?: (change: BaseChange) => void
}): BaseBackupService => {
  const everyRow = async (baseId: string): Promise<BaseRowEntry[]> => {
    const rows: BaseRowEntry[] = []
    for (;;) {
      const batch = await repository.listRows(baseId, rows.at(-1) ?? null, 1_000)
      rows.push(...batch)
      if (batch.length < 1_000) return rows
    }
  }

  return {
    async exists(id) {
      return await repository.find(id) !== undefined
    },

    async export(exported) {
      const paths = new Map(exported.map(({ id, path }) => [id, path]))
      const backups: BackedUpBase[] = []
      for (const base of await repository.list()) {
        const page = paths.get(base.pageId)
        if (page === undefined) continue
        const properties = await repository.listProperties(base.id)
        const values = valuesByRow(await repository.cellsOfProperties(properties.map(({ id }) => id)))
        backups.push({
          id: base.id, page, name: base.name, description: base.description, kind: base.kind, lifecycle: base.lifecycle, createdAt: base.createdAt,
          properties: properties.map(({ id, name, type, config }) => ({ id, name, type, config: JSON.parse(config) as Json })),
          views: (await repository.listViews(base.id))
            .filter(({ pageId }) => pageId === null || paths.has(pageId))
            .map(({ id, name, type, config, pageId }) => ({ id, name, type, config: JSON.parse(config) as Json, page: pageId === null ? null : paths.get(pageId)! })),
          rows: (await everyRow(base.id)).flatMap(({ id }) => paths.has(id) ? [{ page: paths.get(id)!, values: values.get(id) ?? {} }] : []),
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

      const properties: BaseProperty[] = []
      for (const { id, name, type, config } of backup.properties) {
        // A type from a later version is kept as it is.
        const checked = isPropertyType(type) ? parseConfig({ id, name, type }, config) : ok(config as PropertyConfig)
        if (!checked.ok) return checked
        properties.push({ id, name, type, config: checked.value })
      }

      const now = Date.now()
      const userId = principal?.id ?? null
      let skippedValues = 0
      const cellsOf = async (rowId: string, values: Readonly<Record<string, unknown>>): Promise<BaseCell[]> => {
        const cells: BaseCell[] = []
        for (const [propertyId, value] of Object.entries(values)) {
          const property = properties.find(({ id }) => id === propertyId)
          const moved = property?.type === 'page' && Array.isArray(value)
            ? await Promise.all(value.map(async (id: string) => await pageAt(pathOf(id) ?? '') ?? id))
            : value
          const parsed = property && isEditableType(property.type) ? parseValue(property, moved) : null
          if (property && !isPropertyType(property.type)) cells.push({ rowId, propertyId, value: JSON.stringify(value) })
          else if (!parsed?.ok) skippedValues += 1
          else if (parsed.value !== null) cells.push({ rowId, propertyId, value: JSON.stringify(parsed.value) })
        }
        return cells
      }

      const rowIds = await Promise.all(backup.rows.map(({ page }) => pageAt(page)))
      const taken = new Set((await repository.findRows(rowIds.filter((id) => id !== null))).filter(({ baseId }) => baseId !== backup.id).map(({ id }) => id))
      const usable = backup.rows.flatMap(({ values }, index) => {
        const id = rowIds[index]!
        return id === null || id === home || taken.has(id) || rowIds.indexOf(id) !== index ? [] : [{ id, values }]
      })
      const places = positionsAfter(null, usable.length)
      const rows = []
      for (const [index, { id, values }] of usable.entries()) {
        rows.push({ row: { pageId: id, baseId: backup.id, position: places[index]!, version: 1, updatedBy: userId, updatedAt: now }, cells: await cellsOf(id, values) })
      }

      const propertyPlaces = positionsAfter(null, properties.length)
      const viewPlaces = positionsAfter(null, backup.views.length)
      const views = (await Promise.all(backup.views.map(async ({ id, name, type, config, page }, index) => {
        const pageId = page === null ? null : await pageAt(page)
        return page !== null && pageId === null ? [] : [{
          id, baseId: backup.id, pageId, name, type, config: JSON.stringify(config ?? {}), position: viewPlaces[index]!, version: 1, createdBy: userId, createdAt: now, updatedAt: now,
        }]
      }))).flat()
      if (!views.some(({ pageId }) => pageId === null)) return err(validationError('The backup of this Base is damaged', 'bases'))

      const existing = await repository.find(backup.id)
      const others = (await repository.list()).filter(({ id }) => id !== backup.id)
      for (const { id } of others) {
        if ((await repository.listProperties(id)).some((property) => ids.includes(property.id))) return err(conflict('Another Base has the same properties already'))
      }
      if (existing) await repository.remove(backup.id)
      await repository.create({
        id: backup.id, pageId: home, name: backup.name, description: backup.description, kind: backup.kind, lifecycle: backup.lifecycle,
        schemaVersion: (existing?.schemaVersion ?? 0) + 1, createdBy: existing?.createdBy ?? userId, createdAt: backup.createdAt, updatedAt: now,
      }, properties.map(({ id, name, type, config }, index) => ({
        id, baseId: backup.id, name, type, config: JSON.stringify(config ?? {}), position: propertyPlaces[index]!, createdAt: now, updatedAt: now,
      })), views)
      for (let start = 0; start < rows.length; start += 500) await repository.addRows(rows.slice(start, start + 500))
      const restored = { rows: rows.length, skippedRows: backup.rows.length - rows.length, skippedValues }
      onChange({ action: 'base.restore', actorId: userId, baseId: backup.id, home: backup.page, data: { name: backup.name, replaced: existing !== undefined, ...restored } })
      return ok(restored)
    },
  }
}
