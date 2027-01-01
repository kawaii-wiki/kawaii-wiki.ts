/**
 * Persistence of Bases, tables whose rows are pages. Values are stored one per cell, as JSON text;
 * what they mean, and how they are filtered and sorted, is decided in `@kawaii-wiki/core`.
 */
import type { PageLifecycle, PageStatus } from './pages.ts'

export type BaseKind = 'page' | 'inline'
export type BaseLifecycle = 'active' | 'archived'

export interface BaseRecord {
  readonly id: string
  /** The page the Base belongs to. Whoever may read or edit that page may read or edit the Base. */
  readonly pageId: string
  readonly name: string
  readonly description: string
  /** `page`: the Base is what the page is about. `inline`: it is a part of its text. */
  readonly kind: BaseKind
  readonly lifecycle: BaseLifecycle
  /** Counts the changes to the properties, so that two people cannot overwrite each other's. */
  readonly schemaVersion: number
  readonly createdBy: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BasePropertyRecord {
  readonly id: string
  readonly baseId: string
  readonly name: string
  readonly type: string
  /** JSON, see `PropertyConfig`. */
  readonly config: string
  readonly position: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BaseViewRecord {
  readonly id: string
  readonly baseId: string
  /** The page whose text shows this view. `null`: the view is one of the Base's own, shared ones. */
  readonly pageId: string | null
  readonly name: string
  readonly type: string
  readonly config: string
  readonly position: string
  readonly version: number
  readonly createdBy: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

/** Makes a page a row of a Base. */
export interface BaseRowRecord {
  readonly pageId: string
  readonly baseId: string
  readonly position: string
  readonly version: number
  readonly updatedBy: string | null
  /** When a cell last changed. The page has its own time for its text. */
  readonly updatedAt: number
}

export interface BaseCell {
  readonly rowId: string
  readonly propertyId: string
  /** JSON. A cell without a value has no record. */
  readonly value: string
}

/** A row that a relation property of a row links to. The id of a row is the id of its page. */
export interface BaseLink {
  readonly propertyId: string
  readonly rowId: string
  readonly targetId: string
}

/** The links to empty before new ones go in: those of one cell, or all that lead to one row. */
export type BaseLinkClear =
  | { readonly propertyId: string; readonly rowId: string; readonly targetId?: undefined }
  | { readonly propertyId: string; readonly targetId: string; readonly rowId?: undefined }

/** What a Base has besides its properties and views. Without a record, nothing of it is set. */
export interface BaseSettingsRecord {
  readonly baseId: string
  /** The properties and the shared views cannot be changed until it is unlocked. */
  readonly locked: boolean
  /** The template of rows that name none. */
  readonly defaultTemplate: string | null
}

/** What a new row of a Base can start from. */
export interface BaseTemplateRecord {
  readonly id: string
  readonly baseId: string
  readonly name: string
  readonly title: string
  readonly content: string
  /** JSON: values by property id. */
  readonly cells: string
  readonly position: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BaseExtras {
  readonly settings?: BaseSettingsRecord
  readonly templates?: readonly BaseTemplateRecord[]
  readonly rowLayout?: string | null
}

/** A row together with what the list needs to know about its page. */
export interface BaseRowEntry {
  readonly id: string
  readonly baseId: string
  readonly position: string
  readonly version: number
  readonly updatedBy: string | null
  readonly updatedAt: number
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly status: PageStatus
  readonly publishAt: number | null
  readonly lifecycle: PageLifecycle
  readonly authorId: string | null
  readonly pageCreatedAt: number
  readonly pageUpdatedAt: number
}

/** What is needed to show a link to a page, and to decide who may see it. */
export interface LinkedPage {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly status: PageStatus
  readonly publishAt: number | null
  readonly lifecycle: PageLifecycle
}

export interface RowPlace {
  readonly position: string
  readonly id: string
}

export interface BaseRowWrite {
  readonly row: BaseRowRecord
  readonly cells: readonly BaseCell[]
  /** The version of the properties that the cells were checked against. */
  readonly schemaVersion: number
  readonly links?: readonly BaseLink[]
  readonly clear?: readonly BaseLinkClear[]
}

/** The properties changed, or the Base went, after the cells of a new row were checked. Nothing was written. */
export class BaseChangedError extends Error {
  constructor() {
    super('The Base changed while a row was being written')
  }
}

export interface BaseSchemaWrite {
  readonly baseId: string
  readonly expectedVersion: number
  readonly now: number
  readonly put?: readonly BasePropertyRecord[]
  /** Properties to remove, with their cells. */
  readonly remove?: readonly string[]
  /** Replaces all cells of a property, when its type changes. `from` are the cells that `cells` were made of. */
  readonly refill?: { readonly propertyId: string; readonly from: readonly BaseCell[]; readonly cells: readonly BaseCell[] }
  /** Properties of related Bases that change with these. Their Bases count the change too. */
  readonly related?: readonly BasePropertyRecord[]
  /** Hands the links of a relation over to the property on the other side, turned round. */
  readonly turn?: { readonly from: string; readonly to: string }
}

export interface BaseRowChange {
  readonly rowId: string
  /** Write only while the properties of the Base are still the ones the values were checked against. */
  readonly base: { readonly id: string; readonly schemaVersion: number }
  /** Write only while the row still has this version. */
  readonly expectedVersion?: number
  readonly now: number
  readonly updatedBy: string | null
  readonly position?: string
  /** `null` clears the cell. */
  readonly cells?: readonly { readonly propertyId: string; readonly value: string | null }[]
  /** Links to make and to take away. A link to something that is no longer a row is not made. */
  readonly links?: { readonly add: readonly BaseLink[]; readonly remove: readonly BaseLink[]; readonly clear?: readonly BaseLinkClear[] }
}

export interface BaseRepository {
  list(): Promise<BaseRecord[]>
  find(id: string): Promise<BaseRecord | undefined>
  create(base: BaseRecord, properties: readonly BasePropertyRecord[], views: readonly BaseViewRecord[]): Promise<void>
  update(id: string, changes: Partial<Pick<BaseRecord, 'name' | 'description' | 'kind' | 'lifecycle' | 'pageId' | 'updatedAt'>>): Promise<void>
  /** Removes the Base, its properties, views, templates and cells. The pages of its rows stay as ordinary pages. */
  remove(id: string): Promise<void>

  listProperties(baseId: string): Promise<BasePropertyRecord[]>
  /**
   * Puts a Base in the place of the one with its id, if there is one. All in one transaction: when it
   * cannot be written, what was there stays.
   */
  replace(base: BaseRecord, properties: readonly BasePropertyRecord[], views: readonly BaseViewRecord[], rows: readonly BaseRowWrite[], extras?: BaseExtras): Promise<void>
  /**
   * All in one transaction. Returns false, and writes nothing, when the version is not the expected
   * one, or the cells to refill are no longer the ones given.
   */
  changeSchema(write: BaseSchemaWrite): Promise<boolean>

  findSettings(baseId: string): Promise<BaseSettingsRecord | undefined>
  /** Writes the settings that are given, and leaves the others as they are. */
  saveSettings(settings: Pick<BaseSettingsRecord, 'baseId'> & Partial<BaseSettingsRecord>): Promise<void>
  /** The layout of the pages of rows as it is stored, for a Base that has one. */
  findRowLayout(baseId: string): Promise<string | undefined>
  /** `null` takes it away. */
  saveRowLayout(baseId: string, layout: string | null): Promise<void>
  listTemplates(baseId: string): Promise<BaseTemplateRecord[]>
  /** Adds the template, or writes over the one with its id. */
  saveTemplate(template: BaseTemplateRecord): Promise<void>
  /** Takes the template away, also as the default one of its Base. */
  removeTemplate(id: string): Promise<void>

  listViews(baseId: string): Promise<BaseViewRecord[]>
  findView(id: string): Promise<BaseViewRecord | undefined>
  createView(view: BaseViewRecord): Promise<void>
  /** Returns false when the view is gone or has another version. */
  updateView(id: string, expectedVersion: number, changes: Partial<Pick<BaseViewRecord, 'name' | 'type' | 'config' | 'position' | 'updatedAt'>>): Promise<boolean>
  /** Returns false, and removes nothing, when it is the last of the Base's own views. */
  removeView(id: string): Promise<boolean>

  /** Rows in their own order, starting after a place. */
  listRows(baseId: string, after: RowPlace | null, limit: number): Promise<BaseRowEntry[]>
  findRows(ids: readonly string[]): Promise<BaseRowEntry[]>
  lastPosition(baseId: string): Promise<string | null>
  /** The cells of some rows. */
  cellsOfRows(rowIds: readonly string[]): Promise<BaseCell[]>
  /** Some columns of all rows. */
  cellsOfProperties(propertyIds: readonly string[]): Promise<BaseCell[]>
  /** The links that these rows have in these properties, or all of the properties' links. */
  listLinks(propertyIds: readonly string[], rowIds?: readonly string[]): Promise<BaseLink[]>
  /** The links in these properties that lead to these rows. */
  listBackLinks(propertyIds: readonly string[], targetIds: readonly string[]): Promise<BaseLink[]>
  /** Every property of one type, of all Bases. */
  listPropertiesOfType(type: string): Promise<BasePropertyRecord[]>
  /** The row just in front of a place, not counting the row named. */
  previousRow(baseId: string, place: RowPlace, skip: string): Promise<RowPlace | null>
  /** The paths of the pages that are rows of these Bases. */
  listRowPaths(baseIds: readonly string[]): Promise<string[]>
  /** Turns existing pages into rows. Returns false, and writes nothing, when the Base of one has changed. */
  addRows(writes: readonly BaseRowWrite[]): Promise<boolean>
  /** Returns the new version, or null when the row is gone, has another version, or the properties changed. */
  changeRow(change: BaseRowChange): Promise<number | null>
  /** Spreads the rows out again when there is no room left between two of them. */
  setPositions(places: readonly RowPlace[]): Promise<void>
  /** Titles for the pages that cells refer to, whether they are rows or not. */
  findPages(ids: readonly string[]): Promise<LinkedPage[]>
  /** The page stays, but is no longer a row. */
  removeRow(pageId: string): Promise<void>
}
