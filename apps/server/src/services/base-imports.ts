/**
 * What an import writes to Bases. It writes what the Base service would, but quietly: no automation runs
 * and nothing is said of each row, as for the page of an import. What to write is decided by the job that
 * an administrator runs. Who may see it is decided as for every Base.
 */
import {
  type AppError,
  type BaseProperty,
  type Json,
  type Principal,
  type Result,
  type SelectOption,
  type ViewConfig,
  positionBetween,
  positionsAfter,
} from '@kawaii-wiki/core'
import type { BaseKind, BasePropertyRecord, BaseRepository, BaseViewRecord } from '../repositories/bases.ts'
import { toProperty } from './base-compute.ts'
import { everyRow } from './base-rows.ts'

export interface ImportedSchema {
  readonly id: string
  readonly pageId: string
  readonly name: string
  readonly description: string
  readonly kind: BaseKind
  readonly archived: boolean
  readonly locked: boolean
  readonly properties: readonly BaseProperty[]
  readonly views: readonly { readonly id: string; readonly name: string; readonly type: string; readonly config: string }[]
  /** Templates and automations of the Base. An import makes neither. */
  readonly extras: number
}

export interface ImportedRow {
  readonly baseId: string
  /** By property id: what a cell holds, or the rows that a relation links, sorted. Empty ones are left out. */
  readonly values: Readonly<Record<string, Json>>
  /** How many links of other rows lead here. */
  readonly linkedFrom: number
}

export interface ImportedRowWrite {
  readonly actorId: string
  readonly baseId: string
  readonly pageId: string
  /** By property id. `null` empties a cell or takes all links away. */
  readonly values: Readonly<Record<string, Json | null>>
}

export interface BaseImports {
  schema(baseId: string): Promise<ImportedSchema | null>
  /** Of these pages, those that are rows. */
  rows(pageIds: readonly string[]): Promise<ReadonlyMap<string, ImportedRow>>
  /** Of these pages, the Base of each that is a row. Nothing else of the rows is read. */
  basesOf(pageIds: readonly string[]): Promise<ReadonlyMap<string, string>>
  /** Whether `writeRow` would take the page, for what is to be shown there before the row is written. */
  takes(baseId: string, pageId: string): Promise<boolean>
  rowCount(baseId: string): Promise<number>
  /** The relations of any Base that lead to this one. */
  relationsInto(baseId: string): Promise<readonly { readonly baseId: string; readonly propertyId: string }[]>
  create(input: {
    readonly id: string; readonly pageId: string; readonly name: string; readonly actorId: string
    readonly view: { readonly id: string; readonly name: string }
  }): Promise<void>
  /** Puts them behind the others. `related` are the other sides of relations, in their Bases. */
  addProperties(
    baseId: string, properties: readonly BaseProperty[], related?: readonly { readonly baseId: string; readonly property: BaseProperty }[],
  ): Promise<void>
  setOptions(baseId: string, propertyId: string, options: readonly SelectOption[]): Promise<void>
  /** A formula or rollup, checked as when somebody adds one. */
  addComputed(principal: Principal, baseId: string, draft: Pick<BaseProperty, 'id' | 'name' | 'type'>, config: unknown): Promise<Result<true, AppError>>
  /** Puts the named properties first, in the order given. */
  orderProperties(baseId: string, ids: readonly string[]): Promise<void>
  removeProperty(baseId: string, propertyId: string): Promise<void>
  addView(input: {
    readonly id: string; readonly baseId: string; readonly name: string; readonly type: string; readonly config: ViewConfig; readonly actorId: string
  }): Promise<void>
  removeView(viewId: string): Promise<void>
  /** Makes the page a row, if it is none yet. `refused`: it is a row of another Base, or cannot be one of this. */
  writeRow(write: ImportedRowWrite): Promise<'added' | 'changed' | 'refused'>
  removeRow(pageId: string): Promise<void>
  remove(baseId: string): Promise<void>
  /** Once for a Base, for the audit log and for everyone who has it open. */
  report(principal: Principal, baseId: string, action: string, data: Readonly<Record<string, unknown>>): Promise<void>
}

export interface BaseImportDeps {
  readonly repository: BaseRepository
  readonly addComputed: BaseImports['addComputed']
  readonly report: BaseImports['report']
  readonly endPosition: (baseId: string) => Promise<string>
  readonly mayHold: (homePath: string, rowPath: string) => boolean
  readonly automations: (baseId: string) => Promise<number>
}

export const createBaseImports = ({ repository, addComputed, report, endPosition, mayHold, automations }: BaseImportDeps): BaseImports => {
  const newRecord = (baseId: string, property: BaseProperty, position: string, now: number): BasePropertyRecord => ({
    id: property.id, baseId, name: property.name, type: property.type, config: JSON.stringify(property.config), position, createdAt: now, updatedAt: now,
  })

  const propertiesOf = async (baseId: string): Promise<BaseProperty[]> => (await repository.listProperties(baseId)).map(toProperty)

  /** The relations that keep links of their own; the other sides show those. */
  const relationIds = async (): Promise<string[]> =>
    (await repository.listPropertiesOfType('relation')).filter((record) => !toProperty(record).config.relation?.inverseOf).map(({ id }) => id)

  const rows: BaseImports['rows'] = async (pageIds) => {
    const entries = await repository.findRows(pageIds)
    const found = new Map<string, ImportedRow>()
    if (!entries.length) return found
    const ids = entries.map(({ id }) => id)
    const relations = await relationIds()
    const [cells, links, back] = await Promise.all([
      repository.cellsOfRows(ids), repository.listLinks(relations, ids), repository.listBackLinks(relations, ids),
    ])
    for (const { id, baseId } of entries) {
      const values: Record<string, Json> = {}
      for (const cell of cells) if (cell.rowId === id) values[cell.propertyId] = JSON.parse(cell.value) as Json
      const linked = new Map<string, string[]>()
      for (const link of links) {
        if (link.rowId === id) linked.set(link.propertyId, [...linked.get(link.propertyId) ?? [], link.targetId])
      }
      for (const [propertyId, targets] of linked) values[propertyId] = targets.sort()
      found.set(id, { baseId, values, linkedFrom: back.filter(({ targetId }) => targetId === id).length })
    }
    return found
  }

  /** The Base and the entry of the page in it, when the page is or can be a row there. */
  const placeOf = async (baseId: string, pageId: string) => {
    const base = await repository.find(baseId)
    if (!base || base.lifecycle !== 'active') return null
    const [page] = await repository.findPages([pageId])
    const [home] = await repository.findPages([base.pageId])
    if (!page || !home || page.lifecycle !== 'active' || pageId === base.pageId || !mayHold(home.path, page.path)) return null
    const [entry] = await repository.findRows([pageId])
    return entry && entry.baseId !== baseId ? null : { base, entry }
  }

  const changeSchema = async (
    baseId: string,
    change: (records: readonly BasePropertyRecord[], now: number) => {
      put?: readonly BasePropertyRecord[]; remove?: readonly string[]; related?: readonly BasePropertyRecord[]
    },
  ): Promise<void> => {
    const base = await repository.find(baseId)
    if (!base) return
    const now = Date.now()
    const written = await repository.changeSchema({
      baseId, expectedVersion: base.schemaVersion, now, ...change(await repository.listProperties(baseId), now),
    })
    // Somebody changed the properties in this moment. The job tries the item again.
    if (!written) throw new Error('The properties of the Base changed while the import wrote them')
  }

  return {
    rows,
    basesOf: async (pageIds) => new Map((await repository.findRows(pageIds)).map(({ id, baseId }) => [id, baseId])),
    takes: async (baseId, pageId) => (await placeOf(baseId, pageId)) !== null,
    addComputed,
    report,

    async schema(baseId) {
      const base = await repository.find(baseId)
      if (!base) return null
      const [properties, views, settings, templates, rules] = await Promise.all([
        propertiesOf(baseId), repository.listViews(baseId), repository.findSettings(baseId), repository.listTemplates(baseId), automations(baseId),
      ])
      return {
        id: base.id, pageId: base.pageId, name: base.name, description: base.description, kind: base.kind,
        archived: base.lifecycle !== 'active', locked: settings?.locked ?? false, properties,
        views: views.map(({ id, name, type, config }) => ({ id, name, type, config })),
        extras: templates.length + rules,
      }
    },

    rowCount: async (baseId) => (await everyRow(repository, baseId)).length,

    async relationsInto(baseId) {
      return (await repository.listPropertiesOfType('relation')).flatMap((record) =>
        toProperty(record).config.relation?.base === baseId ? [{ baseId: record.baseId, propertyId: record.id }] : [])
    },

    async create({ id, pageId, name, actorId, view }) {
      const now = Date.now()
      const record: BaseViewRecord = {
        id: view.id, baseId: id, pageId: null, name: view.name, type: 'table', config: '{}', position: positionBetween(null, null),
        version: 1, createdBy: actorId, createdAt: now, updatedAt: now,
      }
      await repository.create(
        { id, pageId, name, description: '', kind: 'page', lifecycle: 'active', schemaVersion: 1, createdBy: actorId, createdAt: now, updatedAt: now },
        [], [record],
      )
    },

    async addProperties(baseId, properties, related = []) {
      if (!properties.length) return
      // A two-way relation of a Base with itself has both sides in the same Base.
      const own = [...properties, ...related.filter((other) => other.baseId === baseId).map(({ property }) => property)]
      const others = await Promise.all(related.filter((other) => other.baseId !== baseId).map(async ({ baseId: otherId, property }) => {
        const last = (await repository.listProperties(otherId)).at(-1)?.position ?? null
        return newRecord(otherId, property, positionBetween(last, null), Date.now())
      }))
      await changeSchema(baseId, (records, now) => {
        const positions = positionsAfter(records.at(-1)?.position ?? null, own.length)
        return { put: own.map((property, index) => newRecord(baseId, property, positions[index]!, now)), related: others }
      })
    },

    async setOptions(baseId, propertyId, options) {
      await changeSchema(baseId, (records, now) => {
        const record = records.find(({ id }) => id === propertyId)
        if (!record) return {}
        const config = JSON.stringify({ ...toProperty(record).config, options })
        return { put: [{ ...record, config, updatedAt: now }] }
      })
    },

    async orderProperties(baseId, ids) {
      await changeSchema(baseId, (records, now) => {
        const wanted = [...ids.flatMap((id) => records.find((record) => record.id === id) ?? []), ...records.filter(({ id }) => !ids.includes(id))]
        if (wanted.every((record, index) => record.id === records[index]!.id)) return {}
        const positions = positionsAfter(null, wanted.length)
        return { put: wanted.map((record, index) => ({ ...record, position: positions[index]!, updatedAt: now })) }
      })
    },

    async removeProperty(baseId, propertyId) {
      await changeSchema(baseId, () => ({ remove: [propertyId] }))
    },

    async addView({ id, baseId, name, type, config, actorId }) {
      if (await repository.findView(id)) return
      const now = Date.now()
      const last = (await repository.listViews(baseId)).at(-1)?.position ?? null
      await repository.createView({
        id, baseId, pageId: null, name, type, config: JSON.stringify(config), position: positionBetween(last, null),
        version: 1, createdBy: actorId, createdAt: now, updatedAt: now,
      })
    },

    async removeView(viewId) {
      await repository.removeView(viewId)
    },

    async writeRow({ actorId, baseId, pageId, values }) {
      const place = await placeOf(baseId, pageId)
      if (!place) return 'refused'
      const { base, entry } = place
      const properties = await propertiesOf(baseId)

      const cells: { propertyId: string; value: string | null }[] = []
      const add: { propertyId: string; rowId: string; targetId: string }[] = []
      const remove: { propertyId: string; rowId: string; targetId: string }[] = []
      for (const [propertyId, value] of Object.entries(values)) {
        const property = properties.find(({ id }) => id === propertyId)
        if (!property) continue
        if (property.type !== 'relation') {
          cells.push({ propertyId, value: value === null ? null : JSON.stringify(value) })
          continue
        }
        const relation = property.config.relation
        if (!relation || relation.inverseOf) continue
        const wanted = (value ?? []) as readonly string[]
        const current = entry ? (await repository.listLinks([propertyId], [pageId])).map(({ targetId }) => targetId) : []
        // Only rows of the other Base can be linked.
        const linkable = new Set((await repository.findRows(wanted)).filter((row) => row.baseId === relation.base).map(({ id }) => id))
        add.push(...wanted.filter((id) => linkable.has(id) && !current.includes(id)).map((targetId) => ({ propertyId, rowId: pageId, targetId })))
        remove.push(...current.filter((id) => !wanted.includes(id)).map((targetId) => ({ propertyId, rowId: pageId, targetId })))
      }

      const now = Date.now()
      if (!entry) {
        const written = await repository.addRows([{
          row: { pageId, baseId, position: await endPosition(baseId), version: 1, updatedBy: actorId, updatedAt: now },
          cells: cells.flatMap(({ propertyId, value }) => value === null ? [] : [{ rowId: pageId, propertyId, value }]),
          schemaVersion: base.schemaVersion,
          links: add,
        }])
        if (!written) throw new Error('The properties of the Base changed while the import wrote a row')
        return 'added'
      }
      if (cells.length || add.length || remove.length) {
        const version = await repository.changeRow({
          rowId: pageId, base: { id: baseId, schemaVersion: base.schemaVersion }, now, updatedBy: actorId, cells, links: { add, remove },
        })
        if (version === null) throw new Error('The row changed while the import wrote it')
      }
      return 'changed'
    },

    async removeRow(pageId) {
      await repository.removeRow(pageId)
    },

    async remove(baseId) {
      await repository.remove(baseId)
    },
  }
}
