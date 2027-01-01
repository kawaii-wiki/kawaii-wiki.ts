/**
 * Bases: tables whose rows are pages.
 *
 * Whoever may see the page that a Base belongs to may see the Base, and whoever may edit that page
 * may change its properties and views. A row follows its own page: its title and values are only
 * there for people who may see that page, and only its editors change them.
 */
import {
  type AppError,
  type ButtonAction,
  type BaseProperty,
  type CellErrors,
  type FormulaDiagnostic,
  type FormulaProperty,
  type Json,
  type PropertyAccess,
  type RelationConfig,
  type RelationRole,
  type DateInterval,
  type PageInput,
  type Principal,
  type PropertyConfig,
  type Result,
  type ValueFinder,
  type ValueNames,
  type ViewConfig,
  type RowLayoutEntry,
  ACCESS_LIMITS,
  DATE_INTERVALS,
  RELATION_ROLES,
  VALUE_LIMITS,
  isActionType,
  rangeFilter,
  relationLimit,
  BudgetExhausted,
  bindFormula,
  can,
  canLimit,
  conflict,
  defaultConfig,
  err,
  forbidden,
  isComputedType,
  isEditableType,
  isHiddenByRestriction,
  isPropertyType,
  isRollupFunction,
  isTimeZone,
  isViewType,
  notFound,
  ok,
  keepUnseen,
  optionsOf,
  orderRowProperties,
  parseRowLayout,
  readRowLayout,
  savedRowLayout,
  parseAggregates,
  parseConfig,
  parseFilter,
  parseGroupBy,
  parseSorts,
  parseValue,
  parseViewConfig,
  planConversion,
  positionBetween,
  positionsAfter,
  rateLimited,
  readAccess,
  readViewConfig,
  rollupsFor,
  rollupType,
  slugifySegment,
  TITLE_PROPERTY,
  validationError,
  valueText, isPersonalPath, namedManagersAt, managesSpaceAt, type Role,
} from '@kawaii-wiki/core'
import type {
  BaseKind,
  BaseLifecycle,
  BaseLink,
  BaseLinkClear,
  BasePropertyRecord,
  BaseRecord,
  BaseRepository,
  BaseRowEntry,
  BaseSettingsRecord,
  BaseTemplateRecord,
  BaseViewRecord,
  LinkedPage,
} from '../repositories/bases.ts'
import { BaseChangedError } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { AssetService } from './assets.ts'
import { type ComputedRow, type ComputeLimits, type Computation, COMPUTE_LIMITS, createComputation, createWorkGate, isComputed, toProperty } from './base-compute.ts'
import {
  type AggregateResult,
  type QueriedRow,
  type RowGroup,
  BASE_QUERY_LIMITS,
  createBaseQueryEngine,
  tooMuch,
  valuesByRow,
} from './base-query.ts'
import { type BaseImports, createBaseImports } from './base-imports.ts'
import { bothLimits, limitLinks, limitedProperties, withAccess, withoutLimited } from './base-access.ts'
import { areSides, canBeRowOf, canRelate, visibleProperties } from './base-rows.ts'
import { type ButtonDependencies, type PressedButton, configureButton, planPress } from './base-buttons.ts'
import { type LinkChange, closesLoop, linksAfter } from './base-loops.ts'
import { TEMPLATE_LIMITS, canFill, keepUnread, namesPages } from './base-templates.ts'
import type { PageAccessService } from './page-access.ts'
import { type CsvExport, type CsvImportInput, type CsvImportResult, type ImportLookup, exportBaseCsv, importBaseCsv } from './base-csv.ts'
import type { PageService } from './pages.ts'

/** How often a write to a row looks again when another server process saved in between. */
const ROW_WRITE_ROUNDS = 25

export const BASE_LIMITS = { properties: 200, views: 100, name: 200, description: 2_000, failures: 100, people: 20 } as const

export interface BaseSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly kind: BaseKind
  readonly lifecycle: BaseLifecycle
  readonly page: { readonly path: string; readonly title: string; readonly icon: string }
  readonly canEdit: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

/** A Base on its page. One that the text does not show is shown below the text, so that it is never out of reach. */
export interface BaseOfPage extends BaseSummary {
  readonly inText: boolean
}

export interface BaseView {
  readonly id: string
  readonly baseId: string
  readonly name: string
  readonly type: string
  readonly config: ViewConfig
  readonly version: number
  /** The view belongs to the text of one page and not to the Base. */
  readonly embedded: boolean
  /** It filters, sorts or groups by a property that this reader does not see, which is left out. */
  readonly partial?: boolean
}

export interface BaseDetail extends BaseSummary {
  /** The properties and the shared views cannot be changed until it is unlocked. */
  readonly locked: boolean
  /** The template of rows that name none. Only told to those who can use templates. */
  readonly defaultTemplate: string | null
  /** Whether this reader decides who sees a property: they manage the space and may change the Base. */
  readonly canLimit: boolean
  readonly schemaVersion: number
  readonly properties: readonly BaseProperty[]
  readonly views: readonly BaseView[]
  /** The properties in the order of the page of a row, and which of them it does not show at first. */
  readonly rowLayout: readonly RowLayoutEntry[]
}

export interface BaseRowView {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly icon: string
  readonly status: string
  readonly version: number
  readonly position: string
  readonly createdAt: number
  readonly createdBy: string | null
  readonly updatedAt: number
  readonly updatedBy: string | null
  readonly canEdit: boolean
  readonly values: Readonly<Record<string, Json>>
  /** Why a formula or rollup has no value here. */
  readonly errors?: CellErrors
}

/** Names for the ids in values. What the reader may not see, or what is gone, is missing. */
export interface BaseReferences {
  readonly users: Readonly<Record<string, { readonly name: string }>>
  readonly pages: Readonly<Record<string, { readonly path: string; readonly title: string; readonly icon: string }>>
  readonly files: Readonly<Record<string, { readonly name: string; readonly url: string; readonly mime: string }>>
}

export interface BaseRowGroup extends Omit<RowGroup, 'rows' | 'groups'> {
  readonly rows: readonly BaseRowView[]
  readonly groups?: readonly BaseRowGroup[]
}

export interface BaseQueryAnswer {
  readonly rows: readonly BaseRowView[]
  readonly cursor: string | null
  readonly total: number | null
  readonly aggregates: readonly AggregateResult[]
  readonly groups?: readonly BaseRowGroup[]
  readonly moreGroups?: number
  readonly references: BaseReferences
}

export interface BaseQueryInput {
  /** Starts from the settings of a saved view. What else is given replaces its parts. */
  readonly view?: string
  readonly filter?: unknown
  readonly sorts?: unknown
  readonly groupBy?: unknown
  readonly aggregates?: unknown
  readonly group?: readonly (string | null)[]
  /** Rows whose title contains this. */
  readonly search?: string
  /** Rows whose dates touch these days, for a calendar or a timeline. */
  readonly range?: unknown
  /** How long the groups of a date are. */
  readonly groupDates?: string
  readonly cursor?: string | null
  readonly limit?: number
  readonly count?: boolean
  readonly timeZone?: string
}

export interface PropertyInput {
  readonly name: string
  readonly type: string
  readonly config?: unknown
  /** Who may see the column, see `PropertyAccess`. Left out: everyone who may see the row. */
  readonly access?: unknown
}

export interface PropertyPatch {
  readonly name?: string
  readonly type?: string
  readonly config?: unknown
  /** Who may see the column. `null` takes the limit off; left out, it stays. */
  readonly access?: unknown
  /** Place it behind this property. `null`: first. */
  readonly after?: string | null
  readonly expectedVersion: number
  /** Only report what would happen. */
  readonly dryRun?: boolean
  /** Go on although some cells lose their value. */
  readonly acceptLoss?: boolean
}

export interface PropertyChange {
  readonly base: BaseDetail
  readonly property: BaseProperty
  /** Cells that cannot keep their value. */
  readonly lost: number
  /** The first of them, as far as the editor may see their pages. */
  readonly failures: readonly { readonly rowId: string; readonly path: string; readonly title: string; readonly text: string }[]
}

/** What a new row can start from. Values that the reader cannot see are left out. */
export interface BaseTemplate {
  readonly id: string
  readonly name: string
  /** The title of a row that is given none. */
  readonly title: string
  readonly content: string
  readonly values: Readonly<Record<string, Json>>
  readonly updatedAt: number
}

/** A person or group that a column can be limited to. */
export interface AccessCandidate {
  readonly type: 'user' | 'group'
  /** The id of a user, or the key of a group. */
  readonly id: string
  readonly name: string
  readonly disabled?: boolean
  /** How many are in a group. */
  readonly members?: number
}

/** Who sees a property, and who can be chosen to. */
export interface PropertyAudience {
  /** Whether this reader decides who sees it. */
  readonly canChange: boolean
  /** Those who can be chosen; without `canChange`, only those who are. */
  readonly choices: readonly AccessCandidate[]
  /** Who sees every property of this Base, as they manage its space. */
  readonly always: readonly string[]
  /** The limited properties that this one shows, whose limits hold for it too. */
  readonly shows: readonly string[]
  /** The properties that show this one, which are limited with it. */
  readonly shownIn: readonly string[]
}

export interface TemplateInput {
  readonly name?: string
  readonly title?: string
  readonly content?: string
  readonly values?: Readonly<Record<string, unknown>>
}

export interface PressedRow {
  readonly base: string
  readonly id: string
  readonly path: string
  readonly title: string
}

export interface RowInput {
  /** The template to start from. Left out: the default one. `null`: none. */
  readonly template?: string | null
  readonly title: string
  readonly content?: string
  readonly values?: Readonly<Record<string, unknown>>
  readonly after?: string | null
}

export interface RowPatch {
  readonly values?: Readonly<Record<string, unknown>>
  readonly after?: string | null
  /** Place it in front of this row. Instead of `after`. */
  readonly before?: string
  /** The values the editor saw. Another edit of the same cells in the meantime is a conflict; one of other cells is not. */
  readonly expected?: Readonly<Record<string, Json>>
  readonly expectedVersion?: number
}

export interface ViewInput {
  readonly name: string
  readonly type?: string
  readonly config?: unknown
  /** Path of the page whose text shows this view. */
  readonly page?: string
  readonly copyOf?: string
}

export interface ViewPatch {
  readonly name?: string
  readonly type?: string
  readonly config?: unknown
  readonly after?: string | null
  readonly expectedVersion: number
}

/** Something that happened to a Base, for the audit log and for everyone who has it open. */
export interface BaseChange {
  readonly action: string
  readonly actorId: string | null
  readonly baseId: string
  /** The page of the Base. */
  readonly home: string
  /** The row, when only one is concerned. */
  readonly row?: { readonly id: string; readonly path: string }
  readonly data?: Readonly<Record<string, unknown>>
  /** Other Bases whose relations, formulas or rollups may show something else now. */
  readonly related?: readonly string[]
}

/** A row that was added, or whose values changed. Automations wait for these. */
export interface RowWritten {
  readonly baseId: string
  readonly rowId: string
  readonly kind: 'added' | 'changed'
  /** The new values of what changed, by property id. */
  readonly changed: Readonly<Record<string, Json>>
  readonly version: number
  readonly at: number
  /** Who did it. Null for an answer to a form of somebody who is not signed in. */
  readonly actorId: string | null
}

/** Where a new row comes from, when a person did not add it to the Base themselves. */
export interface RowOrigin {
  readonly source: 'csv' | 'form' | 'automation'
  readonly importId?: string
  readonly formView?: string
  /** Who answered the form. */
  readonly submittedBy?: string | null
  readonly automation?: string
}

export interface BaseService {
  /** The writes of an import job. */
  readonly imports: BaseImports
  /** A Base as this person has it open, for what is built on it: forms and automations. */
  openBase(principal: Principal | null, id: string): Promise<Result<OpenBase, AppError>>
  /** The actions of an automation, checked against what the one who saves them may see. */
  checkActions(principal: Principal | null, id: string, actions: readonly ButtonAction[]): Promise<Result<readonly ButtonAction[], AppError>>
  /** What the actions of an automation would do to a row now, with the rights of the one behind it. */
  planActions(
    principal: Principal, id: string, rowId: string, name: string, actions: readonly ButtonAction[], me: string | null,
  ): Promise<Result<PressedButton & { readonly path: string }, AppError>>
  list(principal: Principal | null): Promise<Result<BaseSummary[], AppError>>
  get(principal: Principal | null, id: string): Promise<Result<BaseDetail, AppError>>
  /** The paths of the pages that are a row of a Base the reader can see. */
  rowPages(principal: Principal | null): Promise<ReadonlySet<string>>
  /** Whether someone may know of the Base, and of the row if one is given. */
  canSee(principal: Principal | null, id: string, rowId?: string): Promise<boolean>
  /** What a page has to do with Bases: those that belong to it, and the one it is a row of. */
  ofPage(principal: Principal | null, path: string): Promise<Result<{ bases: BaseOfPage[]; row: { base: BaseDetail; row: BaseRowView; references: BaseReferences } | null }, AppError>>
  create(principal: Principal | null, input: { page: string; name?: string; description?: string; kind?: BaseKind; viewName?: string; properties?: readonly PropertyInput[] }): Promise<Result<BaseDetail, AppError>>
  /** `expectedRowLayout` is the arrangement that `rowLayout` was made from. Another one in its place is not written over. */
  update(principal: Principal | null, id: string, patch: {
    name?: string; description?: string; kind?: BaseKind; lifecycle?: BaseLifecycle; locked?: boolean; defaultTemplate?: string | null
    rowLayout?: unknown; expectedRowLayout?: unknown
  }): Promise<Result<BaseDetail, AppError>>
  remove(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>

  addProperty(principal: Principal | null, id: string, input: PropertyInput & { after?: string | null; expectedVersion: number }): Promise<Result<PropertyChange, AppError>>
  updateProperty(principal: Principal | null, id: string, propertyId: string, patch: PropertyPatch): Promise<Result<PropertyChange, AppError>>
  removeProperty(principal: Principal | null, id: string, propertyId: string, expectedVersion: number): Promise<Result<BaseDetail, AppError>>

  view(principal: Principal | null, viewId: string): Promise<Result<{ base: BaseDetail; view: BaseView }, AppError>>
  addView(principal: Principal | null, id: string, input: ViewInput): Promise<Result<BaseView, AppError>>
  updateView(principal: Principal | null, viewId: string, patch: ViewPatch): Promise<Result<BaseView, AppError>>
  removeView(principal: Principal | null, viewId: string): Promise<Result<{ id: string }, AppError>>

  query(principal: Principal | null, id: string, input: BaseQueryInput): Promise<Result<BaseQueryAnswer, AppError>>
  row(principal: Principal | null, id: string, rowId: string): Promise<Result<{ row: BaseRowView; references: BaseReferences }, AppError>>
  /** Creates a page below the page of the Base, and makes it a row. */
  addRow(
    principal: Principal | null, id: string, input: RowInput, origin?: RowOrigin,
    /** Told of the page as soon as it is there: what follows can still be refused. */
    onMade?: (page: PageRecord) => void,
  ): Promise<Result<{ page: PageRecord; row: BaseRowView; references: BaseReferences }, AppError>>
  /** Makes a page that exists already a row. */
  adoptPage(principal: Principal | null, id: string, path: string): Promise<Result<{ row: BaseRowView; references: BaseReferences }, AppError>>
  updateRow(principal: Principal | null, id: string, rowId: string, patch: RowPatch): Promise<Result<{ row: BaseRowView; references: BaseReferences }, AppError>>
  /** Takes the row out of the Base with its values. The page stays. */
  releaseRow(principal: Principal | null, id: string, rowId: string): Promise<Result<{ id: string; path: string }, AppError>>
  /** The templates of a Base, for those who may add rows to it. */
  templates(principal: Principal | null, id: string): Promise<Result<{ templates: BaseTemplate[]; references: BaseReferences }, AppError>>
  /** Creates a template, or with `templateId` changes it. */
  saveTemplate(principal: Principal | null, id: string, templateId: string | null, input: TemplateInput): Promise<Result<{ template: BaseTemplate; references: BaseReferences }, AppError>>
  removeTemplate(principal: Principal | null, id: string, templateId: string): Promise<Result<{ id: string }, AppError>>
  /**
   * Does what the button of a row says, with the rights of the one who presses it. `made` hears of each new row
   * at once: a later action can still fail, and the rows before it stay.
   */
  pressButton(
    principal: Principal | null, id: string, rowId: string, propertyId: string, made?: (page: PageRecord) => Promise<void>,
  ): Promise<Result<{ row: BaseRowView; references: BaseReferences; created: readonly PressedRow[] }, AppError>>
  /** The rows that a query finds, in its order, as a file. Groups and totals are left out. */
  exportCsv(principal: Principal | null, id: string, input: BaseQueryInput & { readonly columns?: readonly string[] }): Promise<Result<CsvExport, AppError>>
  /** Creates a row for each row of a file, or says what would become of it. */
  importCsv(principal: Principal | null, id: string, input: CsvImportInput): Promise<Result<CsvImportResult & { readonly pages: readonly PageRecord[] }, AppError>>
  /** Who sees a property, for somebody who sees it and is signed in. */
  audience(principal: Principal | null, id: string, propertyId: string): Promise<Result<PropertyAudience, AppError>>
  /** People to choose from in a cell. */
  people(principal: Principal | null, id: string, search: string): Promise<Result<{ id: string; name: string }[], AppError>>
  /** Pages to choose from in a cell, by their title or path. */
  linkable(principal: Principal | null, id: string, search: string): Promise<Result<{ id: string; path: string; title: string; icon: string }[], AppError>>
}

export interface BaseServiceOptions {
  readonly repository: BaseRepository
  readonly pages: Pick<PageService, 'create' | 'findAny' | 'list'>
  readonly access: Pick<PageAccessService, 'canSee' | 'visible' | 'requireRead' | 'readExact'>
  readonly assets: Pick<AssetService, 'findVisible'>
  readonly users: () => Promise<readonly { readonly id: string; readonly name: string; readonly disabledAt: number | null; readonly role?: Role }[]>
  /** The groups that a property can be limited to. */
  readonly groups?: () => Promise<readonly { readonly key: string; readonly name: string; readonly members?: number }[]>
  readonly timeZone: () => string
  readonly onChange?: (change: BaseChange) => void
  /** Waited for, so that what has to follow a write is noted before the write is answered. */
  readonly onRowWritten?: (written: RowWritten) => Promise<void>
  /** A view of the Base's own was saved, or removed: a form among them may have to follow. */
  readonly onViewSaved?: (principal: Principal | null, view: BaseViewRecord) => Promise<void>
  readonly onViewRemoved?: (viewId: string) => Promise<void>
  readonly queryLimits?: Partial<Record<keyof typeof BASE_QUERY_LIMITS, number>>
  readonly computeLimits?: ComputeLimits
  /** How many automations a Base has. */
  readonly automations?: (baseId: string) => Promise<number>
}

/** Leaves a method early. `attempt` turns it into the `Result` that callers get. */
class Refusal extends Error {
  constructor(readonly error: AppError) {
    super(error.message)
  }
}
const refuse = (error: AppError): never => { throw new Refusal(error) }
const need = <T>(result: Result<T, AppError>): T => result.ok ? result.value : refuse(result.error)
const attempt = async <T>(run: () => Promise<T>): Promise<Result<T, AppError>> => {
  try {
    return ok(await run())
  } catch (error) {
    if (error instanceof Refusal) return err(error.error)
    throw error
  }
}

/** The same value, whatever order the keys of a date were written in. */
const canonical = (value: Json | undefined): string => JSON.stringify(value ?? null, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : 1)) : item)
const same = (one: Json | undefined, other: Json | undefined): boolean => canonical(one) === canonical(other)

const cleanName = (input: unknown, field: string, limit: number = BASE_LIMITS.name): string => {
  const name = typeof input === 'string' ? input.trim() : ''
  if (!name || name.length > limit) refuse(validationError(`A name of 1 to ${limit} characters is needed`, field))
  return name
}

/** For the audit log, which keeps short texts only. */
const brief = (value: Json | undefined): Json => {
  const text = JSON.stringify(value ?? null)
  return text.length <= 500 ? value ?? null : `${text.slice(0, 500)}…`
}

/** Anonymous readers. No limit lets them in. */
const GUEST_GROUP = 'guests'

const sameList = (one: readonly string[], other: readonly string[]): boolean => one.length === other.length && one.every((entry) => other.includes(entry))
const sameLimit = (one: PropertyAccess | undefined, other: PropertyAccess | undefined): boolean =>
  one === undefined || other === undefined ? one === other : sameList(one.users, other.users) && sameList(one.groups, other.groups)

const toView = (view: BaseViewRecord, properties: readonly BaseProperty[]): BaseView => ({
  id: view.id,
  baseId: view.baseId,
  name: view.name,
  type: view.type,
  config: readViewConfig(JSON.parse(view.config), properties),
  version: view.version,
  embedded: view.pageId !== null,
})

/** A view as this reader has it, saying so when what they cannot see is missing from its rows' choice and order. */
const shownView = (view: BaseViewRecord, { properties, all, limited }: Pick<OpenBase, 'properties' | 'all' | 'limited'>): BaseView => {
  const shown = toView(view, properties)
  if (!limited.size) return shown
  const rows = ({ config: { filter, sorts, groupBy } }: BaseView): string => JSON.stringify([filter, sorts, groupBy])
  return rows(shown) === rows(toView(view, all)) ? shown : { ...shown, partial: true }
}

/** The place behind one of the items, or in front of all of them. */
const placeBehind = (items: readonly { readonly id: string; readonly position: string }[], after: string | null, self?: string): string => {
  const others = items.filter(({ id }) => id !== self)
  const index = after === null ? -1 : others.findIndex(({ id }) => id === after)
  if (after !== null && index < 0) refuse(validationError('The place to move to does not exist', 'after'))
  return positionBetween(others[index]?.position ?? null, others[index + 1]?.position ?? null)
}

/** A property to put another behind has to be one that the editor is shown. */
const shownPlace = (shown: readonly BaseProperty[], after: string | null): string | null => {
  if (after !== null && !shown.some(({ id }) => id === after)) refuse(validationError('The place to move to does not exist', 'after'))
  return after
}

/** The settings of a view as they are stored after someone saved them who may not be shown all properties. */
const savedConfig = (stored: string, sent: ViewConfig, { properties, all }: OpenBase): Result<ViewConfig, AppError> => {
  const unseen = new Set(all.map(({ id }) => id))
  for (const { id } of properties) unseen.delete(id)
  return parseViewConfig(keepUnseen(readViewConfig(JSON.parse(stored), all), sent, unseen), all)
}

export interface OpenBase {
  readonly settings: BaseSettingsRecord
  readonly base: BaseRecord
  readonly home: LinkedPage
  readonly canEdit: boolean
  /** All of them, also those that are not shown: a new one needs a place of its own among them. */
  readonly records: readonly BasePropertyRecord[]
  /** Those that the reader is told of, with what their computed values come to now. */
  readonly properties: readonly BaseProperty[]
  /** With those that are not shown, too: what is shown can be computed from them. */
  readonly all: readonly BaseProperty[]
  /** Those of them that a limit keeps from the reader. */
  readonly limited: ReadonlySet<string>
}

export const createBaseService = ({
  repository, pages, access, assets, users, timeZone, onChange = () => undefined, queryLimits = {}, computeLimits = {},
  onRowWritten = async () => undefined, onViewSaved = async () => undefined, onViewRemoved = async () => undefined,
  automations = async () => 0, groups = async () => [],
}: BaseServiceOptions): BaseService => {
  const engine = createBaseQueryEngine(repository, access, queryLimits)
  const newId = (): string => crypto.randomUUID()
  const limits = { ...COMPUTE_LIMITS, ...computeLimits }
  const gate = createWorkGate({ running: limits.running, waiting: limits.waiting, milliseconds: limits.waitMilliseconds })
  const computation = (principal: Principal | null, deadline?: number): Computation => createComputation(
    { repository, access, assets, users, limits: computeLimits }, principal,
    deadline === undefined ? {} : { checkTime: () => { if (Date.now() > deadline) throw new BudgetExhausted('the request has run too long') } },
  )
  /** For one request, over the properties the reader has open. */
  const computationOf = (principal: Principal | null, baseId: string, properties: readonly BaseProperty[], deadline?: number): Computation => {
    const made = computation(principal, deadline)
    made.define(baseId, properties)
    return made
  }
  const computedIds = (properties: readonly BaseProperty[]): string[] => properties.filter(({ type }) => isComputed(type)).map(({ id }) => id)

  const visibleHome = async (principal: Principal | null, base: BaseRecord): Promise<LinkedPage | null> => {
    const [home] = await repository.findPages([base.pageId])
    return home?.lifecycle === 'active' && await access.canSee(principal, home) ? home : null
  }

  const open = async (principal: Principal | null, id: string): Promise<OpenBase> => {
    if (!principal) need(await access.requireRead(principal))
    const base = await repository.find(id)
    const home = base ? await visibleHome(principal, base) : null
    // Someone who may not see the page learns no more than for a Base that does not exist.
    if (!base || !home) return refuse(notFound('Base not found'))
    const records = await repository.listProperties(id)
    const canEdit = base.lifecycle === 'active' && can(principal, 'page:update', { path: home.path })
    const stored = records.map(toProperty)
    const all = stored.some(({ type }) => isComputedType(type)) ? await computationOf(principal, id, stored).typed(id) : stored
    const { properties, limited } = await visibleProperties(principal, id, all, { repository, access })
    const settings = await repository.findSettings(id) ?? { baseId: id, locked: false, defaultTemplate: null }
    return { base, home, canEdit, records, properties, all, limited, settings }
  }

  /** For a change of the properties or of the views that everyone shares, which a lock stops. */
  const openForSchema = async (principal: Principal | null, id: string): Promise<OpenBase> => {
    const opened = await openForEditing(principal, id)
    if (opened.settings.locked) refuse(locked())
    return opened
  }

  const openForEditing = async (principal: Principal | null, id: string): Promise<OpenBase> => {
    const opened = await open(principal, id)
    if (opened.canEdit) return opened
    return refuse(opened.base.lifecycle === 'active' ? forbidden() : archived)
  }

  const summaryOf = (principal: Principal | null, base: BaseRecord, home: LinkedPage): BaseSummary => ({
    id: base.id,
    name: base.name,
    description: base.description,
    kind: base.kind,
    lifecycle: base.lifecycle,
    page: { path: home.path, title: home.title, icon: home.icon },
    canEdit: base.lifecycle === 'active' && can(principal, 'page:update', { path: home.path }),
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
  })

  const storedRowLayout = async (baseId: string): Promise<RowLayoutEntry[]> => {
    const stored = await repository.findRowLayout(baseId)
    return stored ? readRowLayout(JSON.parse(stored)) : []
  }
  /** The layout as somebody is shown it, who is shown these properties. */
  const rowLayoutOf = (properties: readonly BaseProperty[], stored: readonly RowLayoutEntry[]): RowLayoutEntry[] =>
    orderRowProperties(properties, stored).map(({ property, hidden }) => ({ property: property.id, hidden }))

  const detailOf = async (principal: Principal | null, opened: OpenBase): Promise<BaseDetail> => {
    const { base, home, properties, settings, canEdit } = opened
    // With nobody as the reader: all that only some see.
    const marked = await limitedProperties(null, base.id, properties, repository)
    return {
      ...summaryOf(principal, base, home),
      locked: settings.locked,
      defaultTemplate: canEdit ? settings.defaultTemplate : null,
      canLimit: canEdit && !settings.locked && managesSpaceAt(principal, home.path),
      schemaVersion: base.schemaVersion,
      properties: properties.map((property) => marked.has(property.id) ? { ...property, limited: true } : property),
      views: (await repository.listViews(base.id)).filter(({ pageId }) => pageId === null).map((view) => shownView(view, opened)),
      rowLayout: rowLayoutOf(properties, await storedRowLayout(base.id)),
    }
  }

  const detail = async (principal: Principal | null, id: string): Promise<BaseDetail> => await detailOf(principal, await open(principal, id))

  /**
   * What the audit log and the webhooks are told of a change. They do not ask who is told, so nothing that
   * a limited column holds, or is set or filtered to, goes along. `known` are the properties as they were.
   */
  const publicData = async (baseId: string, known: readonly BaseProperty[], action: string, data: BaseChange['data']): Promise<BaseChange['data']> => {
    const now = (await repository.listProperties(baseId)).map(toProperty)
    const limited = new Set([
      ...await limitedProperties(null, baseId, known, repository), ...await limitedProperties(null, baseId, now, repository),
    ])
    return data && limited.size ? withoutLimited(action, data, [...known, ...now], limited) : data
  }

  const report = async (
    principal: Principal | null, { base, home, all = [] }: Pick<OpenBase, 'base' | 'home'> & { readonly all?: readonly BaseProperty[] },
    action: string, data: BaseChange['data'], row?: BaseChange['row'],
    /** Bases that were related before the change. */
    before: readonly string[] = [],
  ): Promise<void> => {
    // Only what changes rows or properties can change a value elsewhere.
    const related = /^base\.(row|property|delete)/.test(action) ? [...new Set([...before, ...await relatedTo(base.id)])] : []
    onChange({
      action, actorId: principal?.id ?? null, baseId: base.id, home: home.path,
      ...(row ? { row: { id: row.id, path: row.path } } : {}), ...(related.length ? { related } : {}),
      data: await publicData(base.id, all, action, data),
    })
  }

  /**
   * `computed` takes the place of what a query compared relations, formulas and rollups as. Of what is
   * stored, only the values of the `shown` properties are told.
   */
  const rowView = (
    principal: Principal | null, base: BaseRecord, { entry, row }: QueriedRow, shown: readonly BaseProperty[],
    computed?: ComputedRow, ids: readonly string[] = [],
  ): BaseRowView => ({
    id: entry.id,
    path: entry.path,
    title: entry.title,
    icon: entry.icon,
    status: entry.status,
    version: entry.version,
    position: entry.position,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    canEdit: base.lifecycle === 'active' && can(principal, 'page:update', { path: entry.path }),
    values: {
      ...Object.fromEntries(Object.entries(row.values).filter(([id]) => !ids.includes(id) && shown.some((property) => property.id === id))),
      ...computed?.values,
    },
    ...(computed && Object.keys(computed.errors).length ? { errors: computed.errors } : {}),
  })

  const idsIn = (rows: readonly Pick<BaseRowView, 'values'>[], properties: readonly BaseProperty[], type: string): string[] => {
    const wanted = properties.filter((property) => property.type === type)
    return [...new Set(rows.flatMap(({ values }) => wanted.flatMap(({ id }) => (values[id] ?? []) as string[])))]
  }

  const linkedPages = async (principal: Principal | null, ids: readonly string[]): Promise<LinkedPage[]> =>
    await access.visible(principal, (await repository.findPages(ids)).filter(({ lifecycle }) => lifecycle === 'active'))

  const filesOf = async (principal: Principal | null, ids: readonly string[]) => await assets.findVisible(ids, principal)

  const referencesOf = async (principal: Principal | null, rows: readonly BaseRowView[], properties: readonly BaseProperty[]): Promise<BaseReferences> => {
    const people = new Set([...idsIn(rows, properties, 'person'), ...rows.flatMap(({ createdBy, updatedBy }) => [createdBy, updatedBy])])
    const [known, linked, files] = await Promise.all([
      people.size ? users() : [],
      linkedPages(principal, [...idsIn(rows, properties, 'page'), ...idsIn(rows, properties, 'relation')]),
      filesOf(principal, idsIn(rows, properties, 'file')),
    ])
    return {
      users: Object.fromEntries(known.filter(({ id }) => people.has(id)).map(({ id, name }) => [id, { name }])),
      pages: Object.fromEntries(linked.map(({ id, path, title, icon }) => [id, { path, title, icon }])),
      files: Object.fromEntries(files.map(({ id, filename, url, mime }) => [id, { name: filename, url, mime }])),
    }
  }

  /** Names for sorting and for turning ids into text, of whatever the reader may see. */
  const namesFor = async (principal: Principal | null, properties: readonly BaseProperty[]): Promise<ValueNames> => {
    const ofType = (type: string): string[] => properties.filter((property) => property.type === type).map(({ id }) => id)
    const idsOf = async (type: string): Promise<string[]> =>
      [...new Set((await repository.cellsOfProperties(ofType(type))).flatMap(({ value }) => JSON.parse(value) as string[]))]
    const [known, linked, files] = await Promise.all([
      properties.some(({ type }) => ['person', 'created_by', 'updated_by'].includes(type)) ? users() : [],
      ofType('page').length ? idsOf('page').then((ids) => linkedPages(principal, ids)) : [],
      ofType('file').length ? idsOf('file').then((ids) => filesOf(principal, ids)) : [],
    ])
    const people = new Map(known.map(({ id, name }) => [id, name]))
    const titles = new Map(linked.map(({ id, title }) => [id, title]))
    const filenames = new Map(files.map(({ id, filename }) => [id, filename]))
    return { person: (id) => people.get(id), page: (id) => titles.get(id), file: (id) => filenames.get(id) }
  }

  /** The Bases that link to this one, however far: what they show can follow from it. */
  const relatedTo = async (baseId: string): Promise<string[]> => {
    const links = (await repository.listPropertiesOfType('relation')).flatMap((record) => {
      const relation = toProperty(record).config.relation
      return relation ? [{ from: record.baseId, to: relation.base }] : []
    })
    const found = new Set([baseId])
    for (const current of found) for (const { from, to } of links) if (to === current) found.add(from)
    found.delete(baseId)
    return [...found]
  }

  const rowChanged = conflict('Someone changed this row in the meantime; look at the latest version and try again')
  const viewChanged = conflict('Someone changed this view in the meantime; look at the latest version and try again')
  const propertiesChanged = conflict('Someone changed the properties in the meantime; look at the latest version and try again')
  const archived = conflict('This Base is archived; restore it before you change it')
  const locked = (): AppError => conflict('This Base is locked; unlock it before you change its properties or views')
  const hiddenRowsAffected = conflict('Rows that you cannot see would be changed too; ask someone who can see every row to change this property')
  const hiddenColumnsLost = conflict('Properties that you cannot see would lose their values; ask whoever manages this space to do this')

  /** The rows with these ids that a relation can link to and the reader may see. */
  const rowsOfRelation = async (principal: Principal | null, relation: RelationConfig, ids: readonly string[]): Promise<BaseRowEntry[]> => {
    if (!(await computation(principal).load(relation.base))?.visible) return []
    return (await engine.visibleRows(principal, await repository.findRows(ids))).filter(({ baseId }) => baseId === relation.base)
  }

  /** The property on the other side of a two-way relation, if there is one that names this one back. */
  const otherSide = async (baseId: string, property: BaseProperty): Promise<{ record: BasePropertyRecord; property: BaseProperty } | undefined> => {
    const relation = property.config.relation
    const otherId = relation?.inverse ?? relation?.inverseOf
    if (!relation || !otherId) return undefined
    const record = (await repository.listProperties(relation.base)).find(({ id }) => id === otherId)
    const other = record && toProperty(record)
    return record && other && areSides(baseId, property, other) ? { record, property: other } : undefined
  }

  /** The rows whose links a write empties along the way: those on the other side of what goes. */
  const displacedBy = async (clear: readonly BaseLinkClear[], add: readonly BaseLink[]): Promise<string[]> => {
    const kept = new Set(add.map(({ propertyId, rowId, targetId }) => `${propertyId}/${rowId}/${targetId}`))
    const found: string[] = []
    for (const cell of clear) {
      const links = cell.rowId === undefined
        ? await repository.listBackLinks([cell.propertyId], [cell.targetId])
        : await repository.listLinks([cell.propertyId], [cell.rowId])
      for (const link of links) {
        if (!kept.has(`${link.propertyId}/${link.rowId}/${link.targetId}`)) found.push(cell.rowId === undefined ? link.rowId : link.targetId)
      }
    }
    return found
  }

  /**
   * The links that a change of a relation makes and takes away, as the side that stores them holds them.
   * A cell that holds a single row is emptied of all others when one is put into it, also of those that the
   * editor cannot see. `rowId` is null for a row that is not there yet.
   */
  const linkChanges = async (
    principal: Principal | null, baseId: string, property: BaseProperty, before: readonly string[], after: readonly string[], rowId: string | null,
  ) => {
    const relation = property.config.relation!
    const add = after.filter((id) => !before.includes(id))
    const remove = before.filter((id) => !after.includes(id))
    const twoWay = Boolean(relation.inverse || relation.inverseOf)
    if ((add.length || remove.length) && twoWay) {
      // The other rows show these links too, so whoever changes them has to be able to edit those rows.
      if (!(await repository.findRows([...add, ...remove])).every(({ path }) => can(principal, 'page:update', { path }))) refuse(forbidden())
      if ((await repository.find(relation.base))?.lifecycle !== 'active') refuse(archived)
    }
    const other = (await otherSide(baseId, property))?.property
    if (relation.inverseOf && add.length && !other) refuse(validationError(`"${property.name}" cannot be edited`, property.name))
    const storing = relation.inverseOf ? other : property
    const reverse = relation.inverseOf ? property : other
    const changes = (id: string): { add: BaseLink[]; remove: BaseLink[]; clear: BaseLinkClear[] } => {
      const link = (linked: string): BaseLink => relation.inverseOf
        ? { propertyId: relation.inverseOf, rowId: linked, targetId: id }
        : { propertyId: property.id, rowId: id, targetId: linked }
      const added = add.map(link)
      const clear = added.flatMap(({ propertyId, rowId: from, targetId }) => [
        ...(storing?.config.multiple === false ? [{ propertyId, rowId: from }] : []),
        ...(reverse?.config.multiple === false ? [{ propertyId, targetId }] : []),
      ])
      return { add: added, remove: remove.map(link), clear }
    }
    if (twoWay && add.length) {
      // Rows that the editor sees lose a link along the way only if the editor may edit them. Those that are
      // hidden lose it without a word: refusing would say that they are there.
      const planned = changes(rowId ?? '')
      const others = (await displacedBy(planned.clear, planned.add)).filter((id) => id !== rowId)
      const seen = await engine.visibleRows(principal, await repository.findRows(others))
      if (!seen.every(({ path }) => can(principal, 'page:update', { path }))) refuse(forbidden())
    }
    return changes
  }

  /** The writes that can close a loop wait for one another, in this process, so that two cannot close one together. */
  const turns = new Map<string, Promise<unknown>>()
  const inTurn = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (turns.get(key) ?? Promise.resolve()).catch(() => undefined).then(work)
    turns.set(key, next)
    try {
      return await next
    } finally {
      if (turns.get(key) === next) turns.delete(key)
    }
  }
  const takesTurns = async <T>(baseId: string, work: () => Promise<T>): Promise<T> =>
    (await repository.listProperties(baseId)).some((record) => toProperty(record).config.relation?.role)
      ? await inTurn(baseId, work)
      : await work()

  /**
   * Refuses a write that makes a row its own sub-item, or lets it wait for itself. Only loops through rows
   * that the editor can see count: to refuse over a hidden one would tell of it. One that passes through
   * hidden rows can so come to be, and whoever draws these links has to expect it.
   */
  const refuseLoops = async (principal: Principal | null, opened: OpenBase, rowId: string, { add, remove, clear }: LinkChange): Promise<void> => {
    for (const property of opened.all) {
      const role = property.config.relation?.role
      const added = add.filter((link) => link.propertyId === property.id)
      if (!role || !added.length) continue
      const next = linksAfter(await repository.listLinks([property.id]), {
        add: added, remove: remove.filter((link) => link.propertyId === property.id), clear: clear.filter((cell) => cell.propertyId === property.id),
      })
      if (!closesLoop(next, rowId, added)) continue
      const others = [...new Set(next.flatMap((link) => [link.rowId, link.targetId]))].filter((id) => id !== rowId)
      const seen = new Set((await engine.visibleRows(principal, await repository.findRows(others))).map((row) => row.id)).add(rowId)
      const visible = (link: BaseLink): boolean => seen.has(link.rowId) && seen.has(link.targetId)
      if (!closesLoop(next.filter(visible), rowId, added.filter(visible))) continue
      if (role === 'subitems') refuse(validationError('A row cannot be a sub-item of itself or of its own sub-items', property.name))
      refuse(validationError('A row cannot wait for itself, also not through others', property.name))
    }
  }

  /** Checks values from outside. References must lead to something that exists and that the editor may see. */
  const parseValues = async (
    principal: Principal | null, properties: readonly BaseProperty[], input: Readonly<Record<string, unknown>>, current: Readonly<Record<string, Json>>,
  ): Promise<{ readonly property: BaseProperty; readonly value: Json }[]> => {
    const parsed = Object.entries(input).map(([id, value]) => {
      const property = properties.find((candidate) => candidate.id === id) ?? refuse(validationError('A value belongs to a property that does not exist', 'values'))
      return { property, value: need(parseValue(property, value)) }
    })
    for (const { property, value } of parsed) {
      if (!['person', 'page', 'file', 'relation'].includes(property.type) || value === null) continue
      const before = (current[property.id] ?? []) as string[]
      const added = (value as string[]).filter((id) => !before.includes(id))
      if (!added.length) continue
      if (property.type === 'relation') {
        // Only adding is limited: a cell that holds too much, through its other side, can always be emptied.
        const limit = relationLimit(property, (value as string[]).length)
        if (limit) refuse(limit)
        // A row that is hidden answers like one that does not exist.
        const found = await rowsOfRelation(principal, property.config.relation!, added)
        if (found.length !== added.length) refuse(validationError(`"${property.name}" refers to something that does not exist`, property.name))
        continue
      }
      const found = property.type === 'person'
        ? (await users()).filter(({ disabledAt }) => disabledAt === null)
        : property.type === 'page' ? await linkedPages(principal, added) : await filesOf(principal, added)
      if (!added.every((id) => found.some((item) => item.id === id))) refuse(validationError(`"${property.name}" refers to something that does not exist`, property.name))
    }
    return parsed
  }

  const openRow = async (principal: Principal | null, { base }: OpenBase, rowId: string): Promise<BaseRowEntry> => {
    const [entry] = await engine.visibleRows(principal, await repository.findRows([rowId]))
    return entry?.baseId === base.id ? entry : refuse(notFound('Row not found'))
  }

  const openRowForEditing = async (principal: Principal | null, opened: OpenBase, rowId: string): Promise<BaseRowEntry> => {
    const entry = await openRow(principal, opened, rowId)
    if (opened.base.lifecycle !== 'active') refuse(archived)
    if (!can(principal, 'page:update', { path: entry.path })) refuse(forbidden())
    return entry
  }

  const showRow = async (principal: Principal | null, { base, properties, all }: OpenBase, rowId: string) => {
    const [found] = await engine.withAllValues(await repository.findRows([rowId]))
    if (!found) return refuse(notFound('Row not found'))
    const ids = computedIds(properties)
    // A new computation: what was worked out before this row was written is stale.
    const computed = ids.length ? (await computationOf(principal, base.id, all).compute(base.id, [found.entry], ids, true)).get(rowId) : undefined
    const row = rowView(principal, base, found, properties, computed, ids)
    return { row, references: await referencesOf(principal, [row], properties) }
  }

  /** Gives all rows new, short positions, in the order they are in. */
  const spread = async (baseId: string): Promise<void> => {
    const places: string[] = []
    for (let last: BaseRowEntry | null = null; ;) {
      const batch: BaseRowEntry[] = await repository.listRows(baseId, last, 5_000)
      places.push(...batch.map(({ id }) => id))
      if (batch.length < 5_000) break
      last = batch.at(-1)!
    }
    const positions = positionsAfter(null, places.length)
    await repository.setPositions(places.map((id, index) => ({ id, position: positions[index]! })))
  }

  /** The place behind all rows. */
  const endPosition = async (baseId: string): Promise<string> => {
    let last = await repository.lastPosition(baseId)
    if (last !== null && last.length > 100) {
      await spread(baseId)
      last = await repository.lastPosition(baseId)
    }
    return positionBetween(last, null)
  }

  /** The place behind a row. When there is no room left, all rows are spread out again first. */
  const rowPosition = async (principal: Principal | null, opened: OpenBase, after: string | null, self?: string): Promise<string> => {
    const find = async (): Promise<string> => {
      const before = after === null ? null : await openRow(principal, opened, after)
      let place: { position: string; id: string } | null = before
      for (;;) {
        // Rows can share a position. The new place is behind all that share it.
        const next = (await repository.listRows(opened.base.id, place, 20)).filter(({ id }) => id !== self)
        const later = next.find(({ position }) => before === null || position > before.position)
        if (later || !next.length) return positionBetween(before?.position ?? null, later?.position ?? null)
        place = next.at(-1)!
      }
    }
    const position = await find()
    if (position.length <= 100) return position
    await spread(opened.base.id)
    return await find()
  }

  /** The place in front of a row. */
  const positionBefore = async (principal: Principal | null, opened: OpenBase, before: string, self: string): Promise<string> => {
    const find = async (): Promise<string | null> => {
      const target = await openRow(principal, opened, before)
      const previous = await repository.previousRow(opened.base.id, target, self)
      // Rows that share a position have no room between them.
      return previous?.position === target.position ? null : positionBetween(previous?.position ?? null, target.position)
    }
    const position = await find()
    if (position !== null && position.length <= 100) return position
    await spread(opened.base.id)
    return (await find())!
  }

  const recordOf = (baseId: string, property: BaseProperty, position: string, now: number, createdAt = now): BasePropertyRecord => ({
    id: property.id, baseId, name: property.name, type: property.type, config: JSON.stringify(property.config), position, createdAt, updatedAt: now,
  })

  /**
   * The limit that a property is to have: `input` as asked for, null to lift it, undefined to keep it.
   * Only whoever manages the space of the Base's page changes it.
   */
  const limitOf = async (
    principal: Principal | null, home: Pick<LinkedPage, 'path'>, property: Pick<BaseProperty, 'name' | 'type'>,
    input: unknown, before?: PropertyAccess,
  ): Promise<PropertyAccess | undefined> => {
    // A change of type does not take a limit off by the way: that is asked for.
    if (input !== null && (input ?? before) !== undefined && !canLimit(property)) {
      refuse(property.type === 'file'
        ? validationError(`"${property.name}" holds files, which whoever can see the page finds among its attachments, so it cannot be limited`, property.name)
        : validationError(`"${property.name}" shows what every page says anyway, so it cannot be limited`, property.name))
    }
    if (input === undefined) return before
    let limit: PropertyAccess | undefined
    if (input !== null) {
      const { users: people, groups: keys } = (typeof input === 'object' ? input : {}) as { readonly users?: unknown; readonly groups?: unknown }
      const isList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((id) => typeof id === 'string')
      if (!isList(people) || !isList(keys)) return refuse(validationError('Who may see a property is a list of people and a list of groups', 'access'))
      if (people.length + keys.length > ACCESS_LIMITS.subjects) refuse(validationError('A property can name 100 people and groups at most', 'access'))
      limit = readAccess(input)
      // Whoever is named already stays, also an account or group that is gone since.
      const knownPeople = new Set([...(await users()).map(({ id }) => id), ...before?.users ?? []])
      const knownGroups = new Set([...(await groups()).map(({ key }) => key).filter((key) => key !== GUEST_GROUP), ...before?.groups ?? []])
      if (!limit.users.every((id) => knownPeople.has(id)) || !limit.groups.every((key) => knownGroups.has(key))) {
        refuse(validationError('A person or group that may see the property does not exist', 'access'))
      }
    }
    if (!sameLimit(limit, before) && !managesSpaceAt(principal, home.path)) refuse(forbidden('Only whoever manages this space decides who sees a property'))
    return limit
  }

  const limited = (property: BaseProperty, limit: PropertyAccess | undefined): BaseProperty =>
    ({ ...property, config: withAccess(property.config, limit) })

  /** Whether a column that this person cannot see holds something that a removal would take with it. */
  const holdsUnseen = ({ all, limited: unseen }: OpenBase): boolean =>
    all.some(({ id, type }) => unseen.has(id) && (isEditableType(type) || type === 'relation'))

  const newProperty = ({ name, type, config }: PropertyInput, taken: readonly BaseProperty[], all?: readonly BaseProperty[]): BaseProperty => {
    if (!isPropertyType(type)) refuse(validationError('This type of property is not known', 'type'))
    const property = { id: newId(), name: uniqueName(name, taken, undefined, all), type }
    return { ...property, config: need(parseConfig(property, config ?? defaultConfig(type, newId))) }
  }

  /** The name, or the first one with a number behind it that no property has yet. */
  const freeName = (wanted: string, taken: readonly BaseProperty[]): string => {
    const base = wanted.trim()
    for (let number = 1; ; number += 1) {
      const name = number === 1 ? base.slice(0, VALUE_LIMITS.propertyName) : `${base.slice(0, VALUE_LIMITS.propertyName - 4)} ${number}`
      if (!taken.some((property) => property.name === name)) return name
    }
  }

  const formulaRefusal = (code: FormulaDiagnostic['code'], field: string): AppError => {
    switch (code) {
      case 'too_long':
      case 'too_complex': return validationError('The formula is too large', field)
      case 'unknown_function': return validationError('The formula uses a function that does not exist', field)
      case 'arguments': return validationError('A function of the formula has the wrong arguments', field)
      case 'unknown_property': return validationError('The formula refers to a property that does not exist', field)
      case 'unusable_property': return validationError('The formula refers to a property that it cannot read', field)
      case 'type': return validationError('The formula mixes values that do not go together', field)
      case 'unit': return validationError('The formula names a unit of time that does not exist', field)
      default: return validationError('The formula cannot be read', field)
    }
  }

  /**
   * The settings of a relation, formula or rollup, checked against what the editor may see. `related`
   * are properties of other Bases that are written with it: the other side of a two-way relation.
   */
  const configure = async (
    principal: Principal | null, opened: OpenBase, draft: Pick<BaseProperty, 'id' | 'name' | 'type'>, input: unknown, before?: BaseProperty,
  ): Promise<{ readonly property: BaseProperty; readonly related: readonly BasePropertyRecord[] }> => {
    const given = (typeof input === 'object' && input !== null ? input : {}) as {
      readonly multiple?: unknown
      readonly relation?: { readonly base?: unknown; readonly twoWay?: unknown; readonly inverseName?: unknown; readonly role?: unknown }
      readonly formula?: { readonly expression?: unknown }
      readonly rollup?: { readonly relation?: unknown; readonly target?: unknown; readonly function?: unknown }
    }
    const baseId = opened.base.id
    const others = opened.properties.filter(({ id }) => id !== draft.id)
    const unchanged = opened.all.filter(({ id }) => id !== draft.id)
    const work = computationOf(principal, baseId, opened.all)

    /**
     * Whether the change builds something else, of this Base or of one that links to it, more deeply than
     * is allowed. Those are not refused when they are saved next, and would only show a mistake.
     */
    const deepensOthers = async (): Promise<boolean> => {
      const before = computation(principal)
      for (const id of [baseId, ...await relatedTo(baseId)]) {
        for (const { id: propertyId, type } of (await before.load(id))?.properties ?? []) {
          if (!isComputedType(type) || propertyId === draft.id) continue
          const { depth } = await work.analyze(id, propertyId)
          if (depth > limits.depth && depth > (await before.analyze(id, propertyId)).depth) return true
        }
      }
      return false
    }

    /** Checks that the property does not build on itself, and notes what it comes to. */
    const settled = async (config: PropertyConfig): Promise<BaseProperty> => {
      const made: BaseProperty = { ...draft, config: need(parseConfig(draft, config)) }
      if (made.type === 'relation') return made
      work.define(baseId, [...unchanged, made])
      const { cycle, depth } = await work.analyze(baseId, made.id)
      if (cycle) refuse(validationError('A formula or rollup cannot build on itself', made.name))
      if (depth > limits.depth || await deepensOthers()) refuse(validationError('Formulas and rollups are built on one another too deeply', made.name))
      const result = await work.typeOf(baseId, made.id) ?? 'any'
      const { formula, rollup } = made.config
      return { ...made, config: formula ? { formula: { ...formula, result } } : { rollup: { ...rollup!, result } } }
    }

    if (draft.type === 'formula') {
      const expression = given.formula?.expression
      // A change that names no formula keeps the one there is. A new property without one is refused as
      // every property without settings is.
      if (typeof expression !== 'string') return { property: before ? { ...draft, config: before.config } : await settled({}), related: [] }
      // A property of the Base that is called "Title" comes before the title of the page. The formula
      // itself is listed, so that naming it is reported as building on itself.
      const readable: FormulaProperty[] = [
        ...await Promise.all([...others, TITLE_PROPERTY].map(async ({ id, name }) => ({ id, name, type: await work.typeOf(baseId, id) }))),
        { id: draft.id, name: draft.name, type: 'any' },
      ]
      const bound = bindFormula(expression, readable)
      if (!bound.ok) return refuse(formulaRefusal(bound.diagnostics[0]?.code ?? 'syntax', draft.name))
      // A formula keeps what its properties were called, to name one that is gone. Not for a relation: its
      // name can be that of a Base, which not every reader of the formula may see.
      const relations = new Set(opened.all.filter(({ type }) => type === 'relation').map(({ id }) => id))
      const names = Object.fromEntries(Object.entries(bound.formula.names).filter(([id]) => !relations.has(id)))
      return { property: await settled({ formula: { ...bound.formula, names } }), related: [] }
    }

    if (draft.type === 'rollup') {
      const wanted = given.rollup ?? before?.config.rollup
      const through = others.find((property) => property.id === wanted?.relation && property.type === 'relation')
      if (!wanted || !through?.config.relation) return refuse(validationError('A rollup needs a relation of this Base', draft.name))
      const targetBase = through.config.relation.base
      const target = await work.load(targetBase)
      if (!target?.visible) return refuse(validationError('The Base of the relation was not found', draft.name))
      const found = typeof wanted.target === 'string' ? target.byId.get(wanted.target) : undefined
      const readable = found && found.id !== TITLE_PROPERTY.id
        ? (await visibleProperties(principal, targetBase, target.properties, { repository, access })).properties
        : [TITLE_PROPERTY]
      const property = readable.find(({ id }) => id === found?.id)
      if (!property) return refuse(validationError('The property to roll up does not exist', draft.name))
      const type = await work.typeOf(targetBase, property.id)
      const calculation = wanted.function
      if (!type || !isRollupFunction(calculation) || !rollupsFor(type).includes(calculation)) {
        return refuse(validationError('This calculation does not fit the property it reads', draft.name))
      }
      return { property: await settled({ rollup: { relation: through.id, target: property.id, function: calculation, result: rollupType(calculation, type) } }), related: [] }
    }

    const multiple = given.multiple === undefined ? before?.config.multiple : given.multiple
    const limit = multiple === false ? { multiple: false } : {}
    if (before) {
      // A row has one parent, and may wait for many.
      const kept = before.config.relation?.role
      if (kept && (multiple === false) !== (before.config.multiple === false)) {
        refuse(validationError('The sides of sub-items and dependencies keep their settings', draft.name))
      }
      if (given.relation?.base !== undefined && given.relation.base !== before.config.relation?.base) {
        refuse(validationError('The related Base of a relation cannot be changed', draft.name))
      }
      return { property: await settled({ ...limit, relation: before.config.relation! }), related: [] }
    }
    const wanted = given.relation
    if (typeof wanted?.base !== 'string') return refuse(validationError('A relation needs a Base to link to', draft.name))
    // A Base that the editor cannot see answers like one that does not exist.
    const target = await open(principal, wanted.base)
    if (!canRelate(opened.home.path, target.home.path, wanted.twoWay === true)) {
      refuse(validationError('Only a one-way relation can leave a personal space, and none can enter one', draft.name))
    }
    let role: RelationRole | undefined
    if (wanted.role !== undefined) {
      role = RELATION_ROLES.find((known) => known === wanted.role)
      if (!role || wanted.twoWay !== true || target.base.id !== baseId) {
        refuse(validationError('Only a two-way relation of a Base with itself can be used for sub-items or dependencies', draft.name))
      }
      if (opened.all.some(({ config }) => config.relation?.role === role)) {
        refuse(validationError('A Base has one relation for sub-items and one for dependencies', draft.name))
      }
    }
    if (wanted.twoWay !== true) return { property: await settled({ ...limit, relation: { base: target.base.id } }), related: [] }
    if (!target.canEdit) refuse(target.base.lifecycle === 'active' ? forbidden() : archived)
    // The other side of the relation is a property that the other Base gets.
    if (target.settings.locked) refuse(conflict('The other Base is locked; unlock it to make a two-way relation with it'))
    const added = target.base.id === baseId ? [{ ...draft, config: {} }] : []
    const taken = [...target.properties, ...added]
    if (taken.length >= BASE_LIMITS.properties) refuse(validationError(`A Base has at most ${BASE_LIMITS.properties} properties`, 'properties'))
    const chosen = typeof wanted.inverseName === 'string' && wanted.inverseName.trim() ? uniqueName(wanted.inverseName, taken) : null
    const inverse: BaseProperty = {
      id: newId(),
      // Its name and its place are its own among all of the Base's, also those that the editor is not shown.
      name: freeName(chosen ?? opened.base.name, [...target.all, ...added]),
      type: 'relation',
      config: { relation: { base: baseId, inverseOf: draft.id, ...(role ? { role } : {}) } },
    }
    const last = target.records.at(-1)?.position ?? null
    const position = positionBetween(added.length ? positionBetween(last, null) : last, null)
    return {
      property: await settled({
        ...(role === 'subitems' ? { multiple: false } : role ? {} : limit), relation: { base: target.base.id, inverse: inverse.id, ...(role ? { role } : {}) },
      }),
      related: [recordOf(target.base.id, inverse, position, Date.now())],
    }
  }

  /** `all` are those of the Base also that the editor is not shown: what is typed under their names would be read as theirs. */
  const uniqueName = (input: string, taken: readonly BaseProperty[], self?: string, all: readonly BaseProperty[] = []): string => {
    const name = cleanName(input, 'name', VALUE_LIMITS.propertyName)
    const has = (list: readonly BaseProperty[]): boolean => list.some((property) => property.id !== self && property.name === name)
    if (has(taken)) refuse(validationError(`There is a property called "${name}" already`, 'name'))
    if (has(all)) refuse(validationError(`A property that you cannot see is called "${name}" already`, 'name'))
    return name
  }

  /** The name after a change: the one it has stays, also where an older Base holds it twice. */
  const renamed = (input: string | undefined, before: BaseProperty, { properties, all }: OpenBase): string =>
    input === undefined || input.trim() === before.name ? before.name : uniqueName(input, properties, before.id, all)

  /**
   * What becomes of the values of a property. New options and the list of lost cells come from the
   * rows the editor can see, so that neither shows what another row says. The other rows are only
   * converted when nothing of them is lost and they need no option of their own.
   */
  const convertCells = async (
    principal: Principal | null, from: BaseProperty, to: { readonly type: string; readonly config?: unknown }, stored: readonly { readonly rowId: string; readonly value: string }[],
  ) => {
    const cells = stored.map(({ rowId, value }) => ({ rowId, value: JSON.parse(value) as Json }))
    const rows = new Map((await access.visible(principal, await repository.findRows(cells.map(({ rowId }) => rowId)))).map((row) => [row.id, row]))
    const names = await namesFor(principal, [from])
    const find = await finderFor(principal, from, to.type, cells.map(({ value }) => value))
    const plan = need(planConversion(from, to, cells.filter(({ rowId }) => rows.has(rowId)), newId, names, find))
    const others = cells.filter(({ rowId }) => !rows.has(rowId))
    const rest = others.length ? need(planConversion(from, { type: to.type, config: plan.config }, others, newId, names, find)) : null
    if (rest && (rest.failures.length || optionsOf(rest).length !== optionsOf(plan).length)) refuse(hiddenRowsAffected)
    return {
      config: plan.config,
      values: [...plan.values, ...rest?.values ?? []],
      failures: plan.failures.map(({ rowId, text }) => {
        const row = rows.get(rowId)!
        return { rowId, path: row.path, title: row.title, text }
      }),
    }
  }

  /** The people and pages that the texts of cells name, for turning a text property into a reference. */
  const finderFor = async (principal: Principal | null, from: BaseProperty, type: string, values: readonly Json[]): Promise<ValueFinder> => {
    if ((type !== 'person' && type !== 'page') || from.type === type) return {}
    const names = [...new Set(values.flatMap((value) => valueText(from, value).split(',')).map((name) => name.trim()).filter(Boolean))]
    const lookup = await importLookup(principal, new Set([type]))
    const found = new Map<string, string>()
    for (const name of names) {
      const matches = type === 'person' ? lookup.people(name) : lookup.pages(name)
      if (matches.length !== 1) continue
      const [id] = await lookup.settle({ id: from.id, name: from.name, type, config: {} }, matches) as string[]
      if (id) found.set(name, id)
    }
    return { [type]: (name: string) => found.get(name) }
  }

  const editsARow = async (principal: Principal | null, baseId: string): Promise<boolean> => {
    for (let last: BaseRowEntry | null = null; ;) {
      const batch: BaseRowEntry[] = await repository.listRows(baseId, last, 500)
      if ((await engine.visibleRows(principal, batch)).some(({ path }) => can(principal, 'page:update', { path }))) return true
      if (batch.length < 500) return false
      last = batch.at(-1)!
    }
  }

  const openView = async (principal: Principal | null, viewId: string): Promise<{ opened: OpenBase; view: BaseViewRecord }> => {
    const view = await repository.findView(viewId) ?? refuse(notFound('View not found'))
    const result = await attempt(() => open(principal, view.baseId))
    if (!result.ok) return refuse(result.error.kind === 'not_found' ? notFound('View not found') : result.error)
    // A view in the text of a restricted page is a part of that page.
    const [page] = view.pageId === null ? [] : await repository.findPages([view.pageId])
    if (page && isHiddenByRestriction(principal, page.path)) refuse(notFound('View not found'))
    return { opened: result.value, view }
  }

  /** A view in the text of a page is that page's own, so its editors change it even when they may only read the Base. */
  const openViewForEditing = async (principal: Principal | null, viewId: string): Promise<{ opened: OpenBase; view: BaseViewRecord }> => {
    const found = await openView(principal, viewId)
    if (found.view.pageId === null) return { ...found, opened: await openForSchema(principal, found.view.baseId) }
    const [page] = await repository.findPages([found.view.pageId])
    if (!page || !can(principal, 'page:update', { path: page.path })) refuse(forbidden())
    if (found.opened.base.lifecycle !== 'active') refuse(archived)
    return found
  }

  const slugFor = async (home: LinkedPage, title: string): Promise<(attempt: number) => string> => {
    const slug = [...slugifySegment(title)].slice(0, 60).join('').replace(/-+$/, '') || 'row'
    return (number) => `${home.path}/${number === 1 ? slug : number <= 20 ? `${slug}-${number}` : `${slug}-${newId().slice(0, 8)}`}`
  }

  const runQuery = async (principal: Principal | null, { base, properties }: OpenBase, input: BaseQueryInput, limit: number, work: Computation) => {
    const saved = input.view === undefined ? null : await repository.findView(input.view)
    if (saved === undefined || (saved && saved.baseId !== base.id)) refuse(notFound('View not found'))
    const start: ViewConfig = saved ? toView(saved, properties).config : {}
    const filter = need(parseFilter(input.filter === undefined ? start.filter : input.filter, properties))
    const search = input.search?.trim() ? { property: 'title', operator: 'contains', value: input.search.trim().slice(0, 200) } : null
    const range = input.range === undefined ? null : need(rangeFilter(input.range, properties))
    const conditions = [filter, search, range].filter((condition) => condition !== null)
    const groupDates = input.groupDates ?? start.groupDates ?? 'day'
    if (!(DATE_INTERVALS as readonly string[]).includes(groupDates)) refuse(validationError('The length of the groups of dates is not known', 'groupDates'))
    const groupBy = need(parseGroupBy(input.groupBy === undefined ? start.groupBy : input.groupBy, properties))
    if (input.group && (input.group.length === 0 || input.group.length > groupBy.length)) refuse(validationError('The group does not fit the way the rows are grouped', 'group'))
    if (input.timeZone !== undefined && !isTimeZone(input.timeZone)) refuse(validationError('The time zone is not known', 'timeZone'))
    if (input.cursor && groupBy.length && !input.group) refuse(validationError('A cursor continues within one group', 'cursor'))
    const zone = input.timeZone ?? timeZone()
    const sorts = need(parseSorts(input.sorts === undefined ? start.sorts : input.sorts, properties))
    return await engine.run(principal, {
      baseId: base.id,
      properties,
      filter: conditions.length > 1 ? { and: conditions } : conditions[0] ?? null,
      sorts,
      groupBy,
      aggregates: need(parseAggregates(input.aggregates === undefined ? start.aggregates : input.aggregates, properties)),
      groupDates: groupDates as DateInterval,
      group: input.group ?? null,
      cursor: input.cursor ?? null,
      limit,
      count: input.count ?? false,
      context: { now: Date.now(), timeZone: isTimeZone(zone) ? zone : 'UTC', userId: principal?.id ?? null },
      ...(computedIds(properties).length ? { compute: (entries, ids) => work.compute(base.id, entries, ids) } : {}),
    }, async () => {
      // Names are only needed to order by them; looking all of them up for every query would be slow.
      const ordered = new Set([...sorts.map(({ property }) => property), ...groupBy])
      const names = await namesFor(principal, properties.filter(({ id }) => ordered.has(id)))
      return (type, nameId) => (type === 'relation' ? work.titleOf(nameId) : (type === 'page' ? names.page : type === 'file' ? names.file : names.person)?.(nameId)) ?? nameId
    })
  }

  /** A query over computed values is heavy work: a few run at once, a few more wait, the rest are turned away. */
  const heavy = async <T>(properties: readonly BaseProperty[], work: () => Promise<T>): Promise<T> =>
    computedIds(properties).length ? await gate(work, () => refuse(rateLimited())) : await work()

  /** The default values that still lead somewhere: a page or person that is gone must not stop new rows. */
  const defaultsOf = async (principal: Principal | null, properties: readonly BaseProperty[], given: Readonly<Record<string, unknown>>) => {
    const parsed = await Promise.all(properties
      .filter(({ id, config }) => config.default !== undefined && !(id in given))
      .map(async ({ id, config }) => await attempt(() => parseValues(principal, properties, { [id]: config.default }, {}))))
    return parsed.flatMap((result) => result.ok ? result.value : [])
  }

  const visibleTemplates = async (principal: Principal | null, properties: readonly BaseProperty[], sets: readonly Readonly<Record<string, Json>>[]) => {
    const readable = new Map<string, ReadonlySet<string>>()
    for (const property of properties.filter(namesPages)) {
      const ids = [...new Set(sets.flatMap((values) => (values[property.id] ?? []) as string[]))]
      if (!ids.length) continue
      const found = property.type === 'relation' ? await rowsOfRelation(principal, property.config.relation!, ids) : await linkedPages(principal, ids)
      readable.set(property.id, new Set(found.map(({ id }) => id)))
    }
    return sets.map((values) => Object.fromEntries(properties.filter(canFill).flatMap((property) => {
      const value = values[property.id]
      if (value === undefined) return []
      if (!namesPages(property)) return [[property.id, value]]
      const kept = (value as string[]).filter((id) => readable.get(property.id)?.has(id))
      return kept.length ? [[property.id, kept]] : []
    })) as Record<string, Json>)
  }

  const templatesOf = async (principal: Principal | null, opened: OpenBase, records: readonly BaseTemplateRecord[]) => {
    const values = await visibleTemplates(principal, opened.properties, records.map(({ cells }) => JSON.parse(cells) as Record<string, Json>))
    const templates: BaseTemplate[] = records.map(({ id, name, title, content, updatedAt }, index) => ({ id, name, title, content, updatedAt, values: values[index]! }))
    return { templates, references: await referencesOf(principal, templates.map((template) => ({ values: template.values, createdBy: null, updatedBy: null }) as BaseRowView), opened.properties) }
  }

  /** The template of a new row: the one that is named, or the default one of the Base. */
  const templateFor = async (opened: OpenBase, wanted: string | null | undefined): Promise<BaseTemplateRecord | undefined> => {
    const id = wanted === undefined ? opened.settings.defaultTemplate : wanted
    if (id === null) return undefined
    const found = (await repository.listTemplates(opened.base.id)).find((template) => template.id === id)
    // A default that is gone stops no new row.
    return found ?? (wanted === undefined ? undefined : refuse(notFound('Template not found')))
  }

  /** The values of a template that this editor can give a row now. What leads nowhere for them is left out. */
  const templateValues = async (principal: Principal | null, opened: OpenBase, template: BaseTemplateRecord, given: Readonly<Record<string, unknown>>) => {
    const [values] = await visibleTemplates(principal, opened.properties, [JSON.parse(template.cells) as Record<string, Json>])
    const parsed = await Promise.all(Object.entries(values!).filter(([id]) => !(id in given))
      .map(async ([id, value]) => await attempt(() => parseValues(principal, opened.properties, { [id]: value }, {}))))
    return parsed.flatMap((result) => result.ok ? result.value : [])
  }

  const buttons: ButtonDependencies = {
    find: async (principal, baseId) => {
      const found = await attempt(() => open(principal, baseId))
      return found.ok ? found.value : null
    },
    templates: (baseId) => repository.listTemplates(baseId),
    check: (principal, properties, values) => parseValues(principal, properties, values, {}),
    refuse: (error) => refuse(error),
  }

  /** `origin` says in the audit log where the row came from. Rows of an import set off no automation. */
  const createRow = async (principal: Principal | null, opened: OpenBase, input: RowInput, origin?: RowOrigin, onMade?: (page: PageRecord) => void) => {
    const { base, home, properties } = opened
    const given = input.values ?? {}
    const template = await templateFor(opened, input.template)
    // What the Base itself gives a new row also goes into columns that this person cannot see, though not
    // links, which take the rights of the one who makes them.
    const filledBy = [...properties, ...opened.all.filter(({ id, type }) => opened.limited.has(id) && isEditableType(type))]
    const filled = (template ? await templateValues(principal, { ...opened, properties: filledBy }, template, given) : [])
      .filter(({ value }) => value !== null)
    const taken = { ...given, ...Object.fromEntries(filled.map(({ property }) => [property.id, true])) }
    const own = [...await defaultsOf(principal, filledBy, taken), ...await parseValues(principal, properties, given, {})]
      .filter(({ value }) => value !== null)
    const linksFor = async ({ property, value }: { readonly property: BaseProperty; readonly value: Json }) =>
      await linkChanges(principal, base.id, property, [], value as string[], null)
    const relations = await Promise.all(own.filter(({ property }) => property.type === 'relation').map(linksFor))
    // A link of the template that this editor may not make is left out, like a value of it that leads nowhere.
    const dropped = new Set<string>()
    for (const item of filled.filter(({ property }) => property.type === 'relation')) {
      const made = await attempt(() => linksFor(item))
      if (made.ok) relations.push(made.value)
      else dropped.add(item.property.id)
    }
    const set = [...own, ...filled.filter(({ property }) => !dropped.has(property.id))]
    const cells = set.filter(({ property }) => property.type !== 'relation')
    // The row is not there yet; this stands for it while its links are checked.
    const planned = relations.map((links) => links(''))
    await refuseLoops(principal, opened, '', {
      add: planned.flatMap((change) => change.add), remove: [], clear: planned.flatMap((change) => change.clear),
    })
    const title = input.title.trim() ? input.title : template?.title || input.title
    const content = input.content ?? template?.content ?? ''
    const position = input.after === undefined ? await endPosition(base.id) : await rowPosition(principal, opened, input.after)
    const pathAt = await slugFor(home, title)
    // A row of a page that is not published yet waits for the same moment.
    const page = (path: string): PageInput => ({ path, title, content, status: home.status, publishAt: home.publishAt })
    for (let number = 1; ; number += 1) {
      const path = pathAt(number)
      if (number <= 20 && await pages.findAny(path)) continue
      const created = await pages.create(page(path), principal, ({ id: rowId, createdAt }) => ({
        row: { pageId: rowId, baseId: base.id, position, version: 1, updatedBy: principal?.id ?? null, updatedAt: createdAt },
        cells: cells.map(({ property, value }) => ({ rowId, propertyId: property.id, value: JSON.stringify(value) })),
        schemaVersion: base.schemaVersion,
        links: relations.flatMap((links) => links(rowId).add),
        clear: relations.flatMap((links) => links(rowId).clear),
      }))
      // Someone else took the path in the meantime.
      if (!created.ok && created.error.kind === 'conflict' && number < 25) continue
      const row = need(created)
      onMade?.(row)
      await report(principal, opened, 'base.row.create', { ...origin, values: Object.fromEntries(set.map(({ property, value }) => [property.name, brief(value)])) }, row)
      if (origin?.source !== 'csv') {
        await onRowWritten({
          baseId: base.id, rowId: row.id, kind: 'added', changed: Object.fromEntries(set.map(({ property, value }) => [property.id, value])),
          version: 1, at: row.createdAt, actorId: origin?.source === 'form' ? origin.submittedBy ?? null : principal?.id ?? null,
        })
      }
      return { page: row, ...await showRow(principal, opened, row.id) }
    }
  }

  /** Creates a row, and checks its values again if the properties change while it is being written. */
  const addRowTo = async (principal: Principal | null, id: string, input: RowInput, origin?: RowOrigin, onMade?: (page: PageRecord) => void) => {
    for (let round = 0; ; round += 1) {
      try {
        return await takesTurns(id, async () => await createRow(principal, await openForEditing(principal, id), input, origin, onMade))
      } catch (error) {
        if (!(error instanceof BaseChangedError)) throw error
        if (round >= 5) refuse(propertiesChanged)
      }
    }
  }

  /** What names in a file stand for. A page is found by its path or, if there is none, by its title; one that the editor may not see is not found. */
  const importLookup = async (principal: Principal | null, types: ReadonlySet<string>): Promise<ImportLookup> => {
    const byName = new Map<string, string[]>()
    const paths: string[] = []
    const byPath = new Map<string, string>()
    const byTitle = new Map<string, string[]>()
    const put = (map: Map<string, string[]>, name: string, id: string): void => { map.set(name, [...(map.get(name) ?? []), id]) }
    if (types.has('person')) for (const { id, name, disabledAt } of await users()) if (disabledAt === null) put(byName, name.trim(), id)
    if (types.has('page')) {
      for (const { path, title } of await access.visible(principal, await pages.list())) {
        const place = String(paths.push(path) - 1)
        byPath.set(path, place)
        put(byTitle, title.trim(), place)
      }
    }
    return {
      people: (name) => byName.get(name) ?? [],
      pages: (name) => {
        const place = byPath.get(name.replace(/^\/+/, ''))
        return place === undefined ? byTitle.get(name) ?? [] : [place]
      },
      settle: async ({ type }, value) => type === 'page' && Array.isArray(value)
        ? (await Promise.all((value as string[]).map((place) => pages.findAny(paths[Number(place)]!)))).flatMap((page) => page ? [page.id] : [])
        : value,
    }
  }

  const imports = createBaseImports({
    repository,
    endPosition,
    automations,
    mayHold: canBeRowOf,
    addComputed: (principal, baseId, draft, config) => attempt(async () => {
      const opened = await openForSchema(principal, baseId)
      const { property } = await configure(principal, opened, draft, config)
      const now = Date.now()
      const position = positionBetween(opened.records.at(-1)?.position ?? null, null)
      const written = await repository.changeSchema({
        baseId, expectedVersion: opened.base.schemaVersion, now, put: [recordOf(baseId, property, position, now)],
      })
      if (!written) refuse(propertiesChanged)
      return true as const
    }),
    report: async (principal, baseId, action, data) => {
      const base = await repository.find(baseId)
      const [home] = base ? await repository.findPages([base.pageId]) : []
      if (base && home) await report(principal, { base, home }, action, data)
    },
  })

  const service: BaseService = {
    imports,
    openBase: (principal, id) => attempt(() => open(principal, id)),

    checkActions: (principal, id, actions) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const draft = { id: 'automation', name: 'actions', type: 'button' }
      return (await configureButton(buttons, principal, opened, draft, { button: { actions } }, 'automation')).config.button!.actions
    }),

    planActions: (principal, id, rowId, name, actions, me) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const entry = await openRow(principal, opened, rowId)
      const plan = actions.length
        ? await planPress(buttons, principal, opened, entry, { id: 'automation', name, type: 'button', config: { button: { actions } } }, timeZone(), { kind: 'automation', me })
        : { values: {}, rows: [] }
      return { ...plan, path: entry.path }
    }),

    list: (principal) => attempt(async () => {
      need(await access.requireRead(principal))
      const all = await repository.list()
      const homes = new Map((await linkedPages(principal, [...new Set(all.map(({ pageId }) => pageId))])).map((page) => [page.id, page]))
      return all.flatMap((base) => {
        const home = homes.get(base.pageId)
        return home ? [summaryOf(principal, base, home)] : []
      })
    }),

    get: (principal, id) => attempt(() => detail(principal, id)),

    async rowPages(principal) {
      const all = await repository.list()
      const homes = new Set((await linkedPages(principal, [...new Set(all.map(({ pageId }) => pageId))])).map(({ id }) => id))
      return new Set(await repository.listRowPaths(all.filter(({ pageId }) => homes.has(pageId)).map(({ id }) => id)))
    },

    async canSee(principal, id, rowId) {
      const base = await repository.find(id)
      if (!base || !await visibleHome(principal, base)) return false
      // The row may be one of a related Base, or no longer a row at all: what counts is its page.
      return rowId === undefined || (await linkedPages(principal, [rowId])).length > 0
    },

    ofPage: (principal, path) => attempt(async () => {
      const page = need(await access.readExact(principal, path))
      const own = (await repository.list()).filter(({ pageId }) => pageId === page.id)
      const [entry] = await repository.findRows([page.id])
      const opened = entry ? await attempt(() => open(principal, entry.baseId)) : null
      return {
        bases: await Promise.all(own.map(async (base) => ({
          ...summaryOf(principal, base, page), inText: (await repository.listViews(base.id)).some(({ id }) => page.content.includes(id)),
        }))),
        row: entry && opened?.ok ? { base: await detailOf(principal, opened.value), ...await showRow(principal, opened.value, entry.id) } : null,
      }
    }),

    create: (principal, input) => attempt(async () => {
      const page = need(await access.readExact(principal, input.page))
      if (page.lifecycle !== 'active') refuse(notFound(`No page at "${input.page}"`))
      if (!can(principal, 'page:update', { path: page.path })) refuse(forbidden())
      const now = Date.now()
      const base: BaseRecord = {
        id: newId(), pageId: page.id, name: cleanName(input.name ?? page.title.slice(0, BASE_LIMITS.name), 'name'),
        description: (input.description ?? '').trim().slice(0, BASE_LIMITS.description), kind: input.kind ?? 'page', lifecycle: 'active',
        schemaVersion: 1, createdBy: principal?.id ?? null, createdAt: now, updatedAt: now,
      }
      const properties: BaseProperty[] = []
      if ((input.properties?.length ?? 0) > BASE_LIMITS.properties) refuse(validationError(`A Base has at most ${BASE_LIMITS.properties} properties`, 'properties'))
      for (const property of input.properties ?? []) {
        if (isComputed(property.type)) refuse(validationError('Add relations, formulas and rollups to a Base that exists', 'properties'))
        if (isActionType(property.type)) refuse(validationError('Add buttons to a Base that exists', 'properties'))
        const made = newProperty(property, properties)
        properties.push(limited(made, await limitOf(principal, page, made, property.access)))
      }
      const positions = positionsAfter(null, properties.length)
      const view: BaseViewRecord = {
        id: newId(), baseId: base.id, pageId: null, name: cleanName(input.viewName ?? 'Table', 'viewName'), type: 'table', config: '{}',
        position: positionBetween(null, null), version: 1, createdBy: base.createdBy, createdAt: now, updatedAt: now,
      }
      await repository.create(base, properties.map((property, index) => recordOf(base.id, property, positions[index]!, now)), [view])
      await report(principal, { base, home: page }, 'base.create', { name: base.name, properties: properties.map(({ name, type }) => ({ name, type })) })
      return await detail(principal, base.id)
    }),

    update: (principal, id, patch) => attempt(async () => {
      const opened = await open(principal, id)
      if (!can(principal, 'page:update', { path: opened.home.path })) refuse(forbidden())
      if (opened.base.lifecycle !== 'active' && patch.lifecycle !== 'active') refuse(conflict('This Base is archived; restore it before you change it'))
      const renames = patch.name !== undefined || patch.description !== undefined || patch.kind !== undefined
      if (opened.settings.locked && patch.locked !== false && (renames || patch.rowLayout !== undefined)) refuse(locked())
      const settings = {
        baseId: id,
        locked: patch.locked ?? opened.settings.locked,
        defaultTemplate: patch.defaultTemplate === undefined ? opened.settings.defaultTemplate : patch.defaultTemplate,
      }
      if (patch.defaultTemplate && !(await repository.listTemplates(id)).some((template) => template.id === patch.defaultTemplate)) {
        refuse(notFound('Template not found'))
      }
      const changes = {
        ...(patch.name === undefined ? {} : { name: cleanName(patch.name, 'name') }),
        ...(patch.description === undefined ? {} : { description: patch.description.trim().slice(0, BASE_LIMITS.description) }),
        ...(patch.kind === undefined ? {} : { kind: patch.kind }),
        ...(patch.lifecycle === undefined ? {} : { lifecycle: patch.lifecycle }),
      }
      // Nothing is written before all of it is checked: a refused change must not unlock the Base.
      const rowLayout = patch.rowLayout === undefined ? undefined : need(parseRowLayout(patch.rowLayout, opened.properties))
      if (rowLayout) {
        // One at a time, so that of two arrangements made from the same one the later is told.
        await inTurn(id, async () => {
          const stored = await storedRowLayout(id)
          if (patch.expectedRowLayout !== undefined && JSON.stringify(rowLayoutOf(opened.properties, stored)) !== JSON.stringify(readRowLayout(patch.expectedRowLayout))) {
            refuse(conflict('The arrangement of the properties was changed in the meantime; look at it and save again'))
          }
          const unseen = new Set(opened.all.map((property) => property.id))
          for (const property of opened.properties) unseen.delete(property.id)
          const saved = savedRowLayout(stored, rowLayout, opened.all, unseen)
          await repository.saveRowLayout(id, saved.length ? JSON.stringify(saved) : null)
        })
      }
      // Only what was asked for is written, so that a change of the other setting made meanwhile stays.
      if (patch.locked !== undefined || patch.defaultTemplate !== undefined) {
        await repository.saveSettings({
          baseId: id,
          ...(patch.locked === undefined ? {} : { locked: patch.locked }),
          ...(patch.defaultTemplate === undefined ? {} : { defaultTemplate: patch.defaultTemplate }),
        })
      }
      await repository.update(id, { ...changes, updatedAt: Date.now() })
      const before = Object.fromEntries(Object.keys(changes).map((key) => [key, opened.base[key as keyof typeof changes]]))
      const changed = (['locked', 'defaultTemplate'] as const).filter((key) => patch[key] !== undefined)
      await report(principal, opened, 'base.update', {
        before: { ...before, ...Object.fromEntries(changed.map((key) => [key, opened.settings[key]])) },
        after: { ...changes, ...Object.fromEntries(changed.map((key) => [key, settings[key]])), ...(rowLayout ? { rowLayout: rowLayout.map(({ property, hidden }) => ({ property, hidden })) } : {}) },
      })
      return await detail(principal, id)
    }),

    remove: (principal, id) => attempt(async () => {
      const opened = await open(principal, id)
      if (!can(principal, 'page:delete', { path: opened.home.path })) refuse(forbidden())
      if (opened.settings.locked) refuse(locked())
      if (holdsUnseen(opened)) refuse(hiddenColumnsLost)
      await repository.remove(id)
      await report(principal, opened, 'base.delete', { name: opened.base.name, properties: opened.properties.map(({ name, type }) => ({ name, type })) })
      return { id }
    }),

    addProperty: (principal, id, input) => attempt(async () => {
      const opened = await openForSchema(principal, id)
      if (opened.properties.length >= BASE_LIMITS.properties) refuse(validationError(`A Base has at most ${BASE_LIMITS.properties} properties`, 'properties'))
      const draft = () => ({ id: newId(), name: uniqueName(input.name, opened.properties, undefined, opened.all), type: input.type })
      const { property: made, related } = isComputed(input.type)
        ? await configure(principal, opened, draft(), input.config)
        : { property: isActionType(input.type) ? await configureButton(buttons, principal, opened, draft(), input.config) : newProperty(input, opened.properties, opened.all), related: [] }
      const property = limited(made, await limitOf(principal, opened.home, made, input.access))
      const after = input.after === undefined ? opened.records.at(-1)?.id ?? null : shownPlace(opened.properties, input.after)
      const position = placeBehind(opened.records, after)
      const now = Date.now()
      const written = await repository.changeSchema({ baseId: id, expectedVersion: input.expectedVersion, now, put: [recordOf(id, property, position, now)], related })
      if (!written) refuse(propertiesChanged)
      await report(principal, opened, 'base.property.create', { propertyId: property.id, after: { name: property.name, type: property.type, config: property.config as Json } })
      return { base: await detail(principal, id), property, lost: 0, failures: [] }
    }),

    updateProperty: (principal, id, propertyId, patch) => attempt(async () => {
      // A cell that is edited while the values are converted would be lost: then all is read once more.
      for (let round = 0; ; round += 1) {
        const opened = await openForSchema(principal, id)
        if (!opened.properties.some(({ id: shown }) => shown === propertyId)) refuse(notFound('Property not found'))
        const record = opened.records.find((candidate) => candidate.id === propertyId)!
        if (opened.base.schemaVersion !== patch.expectedVersion) refuse(propertiesChanged)
        const before = toProperty(record)
        const type = patch.type ?? before.type
        if (isComputed(before.type) || isComputed(type) || isActionType(before.type) || isActionType(type)) {
          // Their values are not kept, so there is nothing to convert.
          if (type !== before.type) refuse(validationError(`"${before.name}" cannot be changed to this type`, 'type'))
          const draft = { id: propertyId, type, name: renamed(patch.name, before, opened) }
          const { property: made } = patch.config === undefined
            ? { property: { ...draft, config: before.config } }
            : isActionType(type)
              ? { property: await configureButton(buttons, principal, opened, draft, patch.config) }
              : await configure(principal, opened, draft, patch.config, before)
          const property = limited(made, await limitOf(principal, opened.home, made, patch.access, before.config.access))
          if (patch.dryRun) return { base: await detailOf(principal, opened), property, lost: 0, failures: [] }
          const position = patch.after === undefined ? record.position : placeBehind(opened.records, shownPlace(opened.properties, patch.after), propertyId)
          const now = Date.now()
          if (!await repository.changeSchema({ baseId: id, expectedVersion: patch.expectedVersion, now, put: [recordOf(id, property, position, now, record.createdAt)] })) {
            refuse(propertiesChanged)
          }
          await report(principal, opened, 'base.property.update', {
            propertyId, lost: 0,
            before: { name: before.name, type: before.type, config: before.config as Json },
            after: { name: property.name, type: property.type, config: property.config as Json },
          })
          return { base: await detail(principal, id), property, lost: 0, failures: [] }
        }
        const refits = type !== before.type || (patch.config !== undefined && isEditableType(type))
        const stored = refits && isEditableType(before.type) ? await repository.cellsOfProperties([propertyId]) : []
        const conversion = refits
          ? await convertCells(principal, before, { type, ...(patch.config === undefined ? {} : { config: patch.config }) }, stored)
          : null
        const made: BaseProperty = {
          id: propertyId, type, config: conversion?.config ?? before.config,
          name: renamed(patch.name, before, opened),
        }
        const property = limited(made, await limitOf(principal, opened.home, made, patch.access, before.config.access))
        const lost = conversion?.failures.length ?? 0
        const failures = (conversion?.failures ?? []).slice(0, BASE_LIMITS.failures)
        if (patch.dryRun) return { base: await detailOf(principal, opened), property, lost, failures }
        if (lost && !patch.acceptLoss) refuse(conflict(`${lost} cells would lose their value; look at the preview and accept the loss, or keep the property as it is`))
        const position = patch.after === undefined ? record.position : placeBehind(opened.records, shownPlace(opened.properties, patch.after), propertyId)
        const now = Date.now()
        const written = await repository.changeSchema({
          baseId: id, expectedVersion: patch.expectedVersion, now, put: [recordOf(id, property, position, now, record.createdAt)],
          ...(conversion ? { refill: { propertyId, from: stored, cells: conversion.values.map(({ rowId, value }) => ({ rowId, propertyId, value: JSON.stringify(value) })) } } : {}),
        })
        if (!written) {
          if (round < 5 && (await repository.find(id))?.schemaVersion === patch.expectedVersion) continue
          refuse(propertiesChanged)
        }
        await report(principal, opened, 'base.property.update', {
          propertyId, lost,
          before: { name: before.name, type: before.type, config: before.config as Json },
          after: { name: property.name, type: property.type, config: property.config as Json },
        })
        return { base: await detail(principal, id), property, lost, failures }
      }
    }),

    removeProperty: (principal, id, propertyId, expectedVersion) => attempt(async () => {
      const opened = await openForSchema(principal, id)
      const property = opened.properties.find((candidate) => candidate.id === propertyId) ?? refuse(notFound('Property not found'))
      const now = Date.now()
      const linked = await relatedTo(id)
      const other = property.type === 'relation' ? await otherSide(id, property) : undefined
      const related: BasePropertyRecord[] = []
      let turn: { from: string; to: string } | undefined
      if (other) {
        const { record, property: { config } } = other
        // The other side changes with it, which a lock on its Base stops.
        if (record.baseId !== id && (await repository.findSettings(record.baseId))?.locked) {
          refuse(conflict('The other Base is locked; unlock it to remove this relation'))
        }
        // Without its other side, a relation is no longer used for sub-items or dependencies.
        const { inverse: _, inverseOf, role: __, ...alone } = config.relation!
        // The side that stays goes on showing the same links, and takes over storing them.
        if (inverseOf === propertyId) turn = { from: propertyId, to: record.id }
        // It takes over the limit too: without this side, nothing else would hide what it shows.
        const kept = withAccess({ ...config, relation: alone }, bothLimits(config.access, property.config.access))
        related.push({ ...record, config: JSON.stringify(kept), updatedAt: now })
      }
      if (!await repository.changeSchema({ baseId: id, expectedVersion, now, remove: [propertyId], related, ...(turn ? { turn } : {}) })) refuse(propertiesChanged)
      await report(principal, opened, 'base.property.delete', { propertyId, before: { name: property.name, type: property.type, config: property.config as Json } }, undefined, linked)
      return await detail(principal, id)
    }),

    view: (principal, viewId) => attempt(async () => {
      const { opened, view } = await openView(principal, viewId)
      return { base: await detailOf(principal, opened), view: shownView(view, opened) }
    }),

    addView: (principal, id, input) => attempt(async () => {
      const page = input.page === undefined ? null : need(await access.readExact(principal, input.page))
      if (page && !can(principal, 'page:update', { path: page.path })) refuse(forbidden())
      // A view in the text of a page is that page's own, which a lock of the Base does not stop.
      const opened = page ? await open(principal, id) : await openForSchema(principal, id)
      if (opened.base.lifecycle !== 'active') refuse(archived)
      const views = await repository.listViews(id)
      const siblings = views.filter(({ pageId }) => pageId === (page?.id ?? null))
      if (siblings.length >= BASE_LIMITS.views) refuse(validationError(`There are at most ${BASE_LIMITS.views} views`, 'views'))
      const source = input.copyOf === undefined ? null : views.find((view) => view.id === input.copyOf) ?? refuse(notFound('View not found'))
      const type = input.type ?? source?.type ?? 'table'
      if (!isViewType(type)) refuse(validationError('This type of view is not known', 'type'))
      // A form adds rows to the Base, so only those who may change the Base make one.
      if (page && type === 'form') refuse(validationError('A form is a view of the Base itself, not of a page', 'type'))
      const sent = need(parseViewConfig(input.config ?? (source ? toView(source, opened.properties).config : {}), opened.properties))
      // A copy takes along what its source says about properties that the one who copies is not shown.
      const config = source ? need(savedConfig(source.config, sent, opened)) : sent
      const now = Date.now()
      const view: BaseViewRecord = {
        id: newId(), baseId: id, pageId: page?.id ?? null, name: cleanName(input.name, 'name'), type,
        config: JSON.stringify(config),
        position: placeBehind(siblings, siblings.at(-1)?.id ?? null), version: 1, createdBy: principal?.id ?? null, createdAt: now, updatedAt: now,
      }
      await repository.createView(view)
      await report(principal, opened, 'base.view.create', { viewId: view.id, name: view.name, type, ...(page ? { page: page.path } : {}) })
      return shownView(view, opened)
    }),

    updateView: (principal, viewId, patch) => attempt(async () => {
      const { opened, view } = await openViewForEditing(principal, viewId)
      if (patch.type !== undefined && patch.type !== view.type && !isViewType(patch.type)) refuse(validationError('This type of view is not known', 'type'))
      if (view.pageId !== null && patch.type === 'form') refuse(validationError('A form is a view of the Base itself, not of a page', 'type'))
      const siblings = (await repository.listViews(view.baseId)).filter(({ pageId }) => pageId === view.pageId)
      const changes = {
        ...(patch.name === undefined ? {} : { name: cleanName(patch.name, 'name') }),
        ...(patch.type === undefined ? {} : { type: patch.type }),
        ...(patch.config === undefined ? {} : {
          config: JSON.stringify(need(savedConfig(view.config, need(parseViewConfig(patch.config, opened.properties)), opened))),
        }),
        ...(patch.after === undefined ? {} : { position: placeBehind(siblings, patch.after, viewId) }),
      }
      if (!await repository.updateView(viewId, patch.expectedVersion, { ...changes, updatedAt: Date.now() })) refuse(viewChanged)
      const shown = ({ name, type, config }: BaseViewRecord) => ({ name, type, config: brief(toView({ ...view, config }, opened.properties).config as Json) })
      const after = { ...view, ...changes }
      await onViewSaved(principal, after)
      await report(principal, opened, 'base.view.update', { viewId, before: shown(view), after: shown(after) })
      return shownView({ ...after, version: patch.expectedVersion + 1 }, opened)
    }),

    removeView: (principal, viewId) => attempt(async () => {
      const { opened, view } = await openViewForEditing(principal, viewId)
      if (!await repository.removeView(viewId)) refuse(conflict('A Base keeps at least one view'))
      await onViewRemoved(viewId)
      await report(principal, opened, 'base.view.delete', { viewId, name: view.name })
      return { id: viewId }
    }),

    query: (principal, id, input) => attempt(async () => {
      const opened = await open(principal, id)
      const { base, properties, all } = opened
      const ids = computedIds(properties)
      const { outcome, computed } = await heavy(properties, async () => {
        const deadline = Date.now() + (queryLimits.milliseconds ?? BASE_QUERY_LIMITS.milliseconds)
        const work = computationOf(principal, id, all, deadline)
        const found = need(await runQuery(principal, opened, input, Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), queryLimits.page ?? BASE_QUERY_LIMITS.page), work))
        const entries = (groups: readonly RowGroup[] = []): BaseRowEntry[] => groups.flatMap((group) => [...group.rows.map(({ entry }) => entry), ...entries(group.groups)])
        const chosen = [...new Map([...found.rows.map(({ entry }) => entry), ...entries(found.groups)].map((entry) => [entry.id, entry])).values()]
        return { outcome: found, computed: ids.length ? await computationOf(principal, id, all, deadline).compute(id, chosen, ids, true) : null }
      })
      const shown: BaseRowView[] = []
      const show = (rows: readonly QueriedRow[]): BaseRowView[] => {
        const views = rows.map((row) => rowView(principal, base, row, properties, computed?.get(row.entry.id), ids))
        shown.push(...views)
        return views
      }
      const showGroup = ({ rows, groups, ...group }: RowGroup): BaseRowGroup =>
        ({ ...group, rows: show(rows), ...(groups ? { groups: groups.map(showGroup) } : {}) })
      const { rows, groups, ...rest } = outcome
      const answer = { ...rest, rows: show(rows), ...(groups ? { groups: groups.map(showGroup) } : {}) }
      return { ...answer, references: await referencesOf(principal, shown, properties) }
    }),

    row: (principal, id, rowId) => attempt(async () => {
      const opened = await open(principal, id)
      return await showRow(principal, opened, (await openRow(principal, opened, rowId)).id)
    }),

    addRow: (principal, id, input, origin, onMade) => attempt(async () => await addRowTo(principal, id, input, origin, onMade)),

    adoptPage: (principal, id, path) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const page = need(await access.readExact(principal, path))
      if (page.lifecycle !== 'active') refuse(notFound(`No page at "${path}"`))
      if (!can(principal, 'page:update', { path: page.path })) refuse(forbidden())
      if (page.id === opened.base.pageId) refuse(validationError('The page of a Base cannot be one of its rows', 'path'))
      if (!canBeRowOf(opened.home.path, page.path)) refuse(validationError('A Base in a personal space and its rows stay together in that space', 'path'))
      if ((await repository.findRows([page.id])).length) refuse(conflict('This page is a row of a Base already'))
      const added = await repository.addRows([{
        row: { pageId: page.id, baseId: id, position: await endPosition(id), version: 1, updatedBy: principal?.id ?? null, updatedAt: Date.now() },
        cells: [],
        schemaVersion: opened.base.schemaVersion,
      }])
      if (!added) refuse(propertiesChanged)
      await report(principal, opened, 'base.row.adopt', {}, page)
      await onRowWritten({ baseId: id, rowId: page.id, kind: 'added', changed: {}, version: 1, at: Date.now(), actorId: principal?.id ?? null })
      return await showRow(principal, opened, page.id)
    }),

    // Those who write to one row wait for one another here. Another server process is not waited for:
    // what it saved in between is noticed by the version of the row, and the write looks again.
    updateRow: (principal, id, rowId, patch) => attempt(async () => await takesTurns(id, async () => await inTurn(`row:${rowId}`, async () => {
      for (let round = 0; ; round += 1) {
        const opened = await open(principal, id)
        const entry = await openRowForEditing(principal, opened, rowId)
        // Whether such a cell still holds what is expected would say what it holds.
        if (Object.keys(patch.expected ?? {}).some((propertyId) => opened.limited.has(propertyId))) {
          refuse(validationError('A value belongs to a property that does not exist', 'values'))
        }
        const current: Record<string, Json> = valuesByRow(await repository.cellsOfRows([rowId])).get(rowId) ?? {}
        // A relation is compared as the set of rows the editor can see; what it links to besides is left alone.
        const relations = opened.properties.filter(({ type }) => type === 'relation').map((property) => property.id)
          .filter((propertyId) => propertyId in (patch.values ?? {}) || propertyId in (patch.expected ?? {}))
        if (relations.length) {
          const seen = (await computationOf(principal, id, opened.all).compute(id, [entry], relations, true)).get(rowId)
          for (const propertyId of relations) current[propertyId] = seen?.values[propertyId] ?? null
        }
        const unchanged = (propertyId: string, one: Json | undefined, other: Json | undefined): boolean => relations.includes(propertyId)
          ? same([...(one ?? []) as string[]].sort(), [...(other ?? []) as string[]].sort())
          : same(one, other)
        const conflicting = (patch.expectedVersion !== undefined && patch.expectedVersion !== entry.version)
          || Object.entries(patch.expected ?? {}).some(([propertyId, value]) => !unchanged(propertyId, current[propertyId], value))
        if (conflicting) refuse(rowChanged)
        const changed = (await parseValues(principal, opened.properties, patch.values ?? {}, current))
          .filter(({ property, value }) => !unchanged(property.id, current[property.id], value))
        const links = await Promise.all(changed.filter(({ property }) => property.type === 'relation')
          .map(async ({ property, value }) =>
            (await linkChanges(principal, id, property, (current[property.id] ?? []) as string[], (value ?? []) as string[], rowId))(rowId)))
        await refuseLoops(principal, opened, rowId, {
          add: links.flatMap((link) => link.add), remove: links.flatMap((link) => link.remove), clear: links.flatMap((link) => link.clear),
        })
        if (patch.before !== undefined && patch.after !== undefined) refuse(validationError('The place to move to does not exist', 'after'))
        const position = patch.before !== undefined
          ? patch.before === rowId ? undefined : await positionBefore(principal, opened, patch.before, rowId)
          : patch.after === undefined ? undefined : await rowPosition(principal, opened, patch.after, rowId)
        if (!changed.length && position === undefined) {
          // Nothing is written, so nothing else notices that the values were read after the version:
          // somebody who saved in between would pass as having saved this.
          if ((await repository.findRows([rowId]))[0]?.version === entry.version) return await showRow(principal, opened, rowId)
          if (round < ROW_WRITE_ROUNDS) continue
          refuse(rowChanged)
        }
        const version = await repository.changeRow({
          rowId, base: { id, schemaVersion: opened.base.schemaVersion }, expectedVersion: entry.version, now: Date.now(), updatedBy: principal?.id ?? null,
          ...(position === undefined ? {} : { position }),
          cells: changed.filter(({ property }) => property.type !== 'relation')
            .map(({ property, value }) => ({ propertyId: property.id, value: value === null ? null : JSON.stringify(value) })),
          ...(links.length
            ? { links: { add: links.flatMap((link) => link.add), remove: links.flatMap((link) => link.remove), clear: links.flatMap((link) => link.clear) } }
            : {}),
        })
        // Someone changed the row between reading and writing it: look at it once more.
        if (version === null) {
          if (round < ROW_WRITE_ROUNDS) continue
          refuse(rowChanged)
        }
        await report(principal, opened, 'base.row.update', {
          before: Object.fromEntries(changed.map(({ property }) => [property.name, brief(current[property.id])])),
          after: Object.fromEntries(changed.map(({ property, value }) => [property.name, brief(value)])),
          ...(position === undefined ? {} : { moved: true }),
        }, entry)
        if (changed.length) {
          await onRowWritten({
            baseId: id, rowId, kind: 'changed', changed: Object.fromEntries(changed.map(({ property, value }) => [property.id, value])),
            version: version!, at: Date.now(), actorId: principal?.id ?? null,
          })
        }
        return await showRow(principal, opened, rowId)
      }
    }))),

    releaseRow: (principal, id, rowId) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const entry = await openRowForEditing(principal, opened, rowId)
      if (holdsUnseen(opened)) refuse(hiddenColumnsLost)
      const values = valuesByRow(await repository.cellsOfRows([rowId])).get(rowId) ?? {}
      await repository.removeRow(rowId)
      await report(principal, opened, 'base.row.release', {
        before: Object.fromEntries(opened.properties.flatMap(({ id: propertyId, name }) => values[propertyId] === undefined ? [] : [[name, brief(values[propertyId])]])),
      }, entry)
      return { id: rowId, path: entry.path }
    }),

    templates: (principal, id) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      return await templatesOf(principal, opened, await repository.listTemplates(id))
    }),

    saveTemplate: (principal, id, templateId, input) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const records = await repository.listTemplates(id)
      const before = templateId === null ? undefined : records.find((record) => record.id === templateId) ?? refuse(notFound('Template not found'))
      if (!before && records.length >= TEMPLATE_LIMITS.templates) refuse(validationError(`A Base has at most ${TEMPLATE_LIMITS.templates} templates`, 'templates'))
      const content = input.content ?? before?.content ?? ''
      if (content.length > TEMPLATE_LIMITS.content) refuse(validationError('The text of a template has at most 100,000 characters', 'content'))
      let cells = before?.cells ?? '{}'
      if (input.values !== undefined) {
        const given = await parseValues(principal, opened.properties, input.values, {})
        for (const { property } of given) {
          if (!canFill(property)) refuse(validationError(`A template cannot hold a value of "${property.name}"`, property.name))
        }
        const sent = Object.fromEntries(given.filter(({ value }) => value !== null).map(({ property, value }) => [property.id, value]))
        const stored = JSON.parse(cells) as Record<string, Json>
        const [read] = await visibleTemplates(principal, opened.properties, [stored])
        cells = JSON.stringify(keepUnread(stored, read!, sent, opened.all, opened.properties))
      }
      const now = Date.now()
      const record: BaseTemplateRecord = {
        id: before?.id ?? newId(), baseId: id, name: cleanName(input.name ?? before?.name, 'name', TEMPLATE_LIMITS.name),
        title: (input.title ?? before?.title ?? '').trim().slice(0, TEMPLATE_LIMITS.title), content, cells,
        position: before?.position ?? positionBetween(records.at(-1)?.position ?? null, null), createdAt: before?.createdAt ?? now, updatedAt: now,
      }
      await repository.saveTemplate(record)
      await report(principal, opened, before ? 'base.template.update' : 'base.template.create', { templateId: record.id, name: record.name })
      const { templates, references } = await templatesOf(principal, opened, [record])
      return { template: templates[0]!, references }
    }),

    removeTemplate: (principal, id, templateId) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const found = (await repository.listTemplates(id)).find((record) => record.id === templateId) ?? refuse(notFound('Template not found'))
      await repository.removeTemplate(templateId)
      await report(principal, opened, 'base.template.delete', { templateId, name: found.name })
      return { id: templateId }
    }),

    pressButton: (principal, id, rowId, propertyId, made) => attempt(async () => {
      const opened = await open(principal, id)
      const entry = await openRow(principal, opened, rowId)
      const button = opened.properties.find((property) => property.id === propertyId && isActionType(property.type)) ?? refuse(notFound('Property not found'))
      if (opened.base.lifecycle !== 'active') refuse(archived)
      const plan = await planPress(buttons, principal, opened, entry, button, timeZone())
      if (Object.keys(plan.values).length) need(await service.updateRow(principal, id, rowId, { values: plan.values }))
      const created: PressedRow[] = []
      try {
        for (const row of plan.rows) {
          const { page } = await addRowTo(principal, row.base, { title: row.title, values: row.values, ...(row.template === undefined ? {} : { template: row.template }) })
          created.push({ base: row.base, id: page.id, path: page.path, title: page.title })
          await made?.(page)
        }
      } finally {
        // Also after a later action failed: what was done until then stays, and the log says so.
        if (created.length || Object.keys(plan.values).length) {
          await report(principal, opened, 'base.button.run', { propertyId, button: button.name, rows: created.length }, entry)
        }
      }
      return { ...await showRow(principal, await open(principal, id), rowId), created }
    }),

    exportCsv: (principal, id, { columns, ...input }) => attempt(async () => {
      const opened = await open(principal, id)
      const { base, properties, all } = opened
      const most = queryLimits.rows ?? BASE_QUERY_LIMITS.rows
      const computedProperties = computedIds(properties)
      const rows = await heavy(properties, async () => {
        const deadline = Date.now() + (queryLimits.milliseconds ?? BASE_QUERY_LIMITS.milliseconds)
        const work = computationOf(principal, id, all, deadline)
        const found = need(await runQuery(principal, opened, { ...input, groupBy: [], aggregates: [], count: false, cursor: null }, most, work))
        if (found.cursor !== null) refuse(validationError(`A CSV file has at most ${most} rows; narrow the filter`, 'filter'))
        if (!computedProperties.length) return found.rows
        // A file says nothing that is not so: rather than cells cut short, the export is refused.
        const computed = await computationOf(principal, id, all, deadline).compute(id, found.rows.map(({ entry }) => entry), computedProperties)
          .catch((error: unknown) => error instanceof BudgetExhausted ? refuse(tooMuch()) : Promise.reject(error))
        return found.rows.map(({ entry, row }) => {
          const { values, errors } = computed.get(entry.id)!
          const stored = Object.entries(row.values).filter(([propertyId]) => !computedProperties.includes(propertyId))
          // A cell without a value because of an error says which, as spreadsheets do.
          const failed = Object.entries(errors).map(([propertyId, code]) => [propertyId, `#${code}`] as const)
          return { entry, row: { ...row, values: { ...Object.fromEntries(stored), ...values, ...Object.fromEntries(failed) } } }
        })
      })
      const ids = (type: string): string[] => idsIn(rows.map(({ row }) => row), properties, type)
      const [known, linked, files] = await Promise.all([users(), linkedPages(principal, [...ids('page'), ...ids('relation')]), filesOf(principal, ids('file'))])
      const people = new Map(known.map((user) => [user.id, user.name]))
      const paths = new Map(linked.map((page) => [page.id, page.path]))
      const filenames = new Map(files.map((file) => [file.id, file.filename]))
      const file = need(exportBaseCsv({ name: base.name, properties, timeZone: timeZone() }, columns, rows, {
        person: (userId) => people.get(userId), page: (pageId) => paths.get(pageId), file: (fileId) => filenames.get(fileId),
      }))
      await report(principal, opened, 'base.export', { rows: file.rows })
      return file
    }),

    importCsv: (principal, id, input) => attempt(async () => {
      const opened = await openForEditing(principal, id)
      const origin = { source: 'csv' as const, ...(input.importId ? { importId: input.importId } : {}) }
      const result = need(await importBaseCsv(
        { name: opened.base.name, properties: opened.properties, timeZone: timeZone(), locked: opened.settings.locked },
        input,
        async (types) => await importLookup(principal, types),
        async (row) => await attempt(async () => {
          // Much can happen while many rows are created.
          const now = await openForEditing(principal, id)
          if (now.base.schemaVersion !== opened.base.schemaVersion) refuse(propertiesChanged)
          try {
            return (await createRow(principal, now, { ...row, template: null }, origin)).page
          } catch (error) {
            if (error instanceof BaseChangedError) refuse(propertiesChanged)
            throw error
          }
        }),
      ))
      if (!input.dryRun) await report(principal, opened, 'base.import', { ...origin, firstRow: input.firstRow ?? 1, created: result.created, skipped: result.skipped, problems: result.problemCount })
      return result
    }),

    audience: (principal, id, propertyId) => attempt(async () => {
      if (!principal) return refuse(forbidden())
      const opened = await open(principal, id)
      const property = opened.properties.find((candidate) => candidate.id === propertyId) ?? refuse(notFound('Property not found'))
      const canChange = opened.canEdit && !opened.settings.locked && canLimit(property) && managesSpaceAt(principal, opened.home.path)
      const [accounts, known] = await Promise.all([users(), groups()])
      const chosen = property.config.access
      const choices: AccessCandidate[] = [
        ...known.filter(({ key }) => key !== GUEST_GROUP)
          .map(({ key, name, members }) => ({ type: 'group' as const, id: key, name, ...(members === undefined ? {} : { members }) })),
        ...accounts.map(({ id: userId, name, disabledAt }) => ({ type: 'user' as const, id: userId, name, ...(disabledAt === null ? {} : { disabled: true }) })),
      ].filter(({ type, id: subject }) => canChange || (type === 'user' ? chosen?.users : chosen?.groups)?.includes(subject))
        .sort((a, b) => a.name.localeCompare(b.name))

      const personal = isPersonalPath(opened.home.path)
      const managers = namedManagersAt(opened.home.path, principal.policy).flatMap(({ subjectType, subjectId }) =>
        subjectType === 'user' ? accounts.filter(({ id: userId }) => userId === subjectId).map(({ name }) => name)
          : known.filter(({ key }) => subjectType === 'group' && key === subjectId).map(({ name }) => name))
      const administrators = personal ? [] : accounts.filter(({ role, disabledAt }) => role === 'admin' && disabledAt === null).map(({ name }) => name)
      return { canChange, choices, always: [...new Set([...administrators, ...managers])], ...await limitLinks(opened.base.id, propertyId, opened.properties, repository) }
    }),

    people: (principal, id, search) => attempt(async () => {
      // Whoever may change the Base, or one of its rows, fills in its cells.
      const opened = await open(principal, id)
      if (!opened.canEdit && !(opened.base.lifecycle === 'active' && await editsARow(principal, id))) refuse(forbidden())
      const wanted = search.trim().normalize('NFKC').toLowerCase()
      return (await users())
        .filter(({ name, disabledAt }) => disabledAt === null && name.normalize('NFKC').toLowerCase().includes(wanted))
        .slice(0, BASE_LIMITS.people)
        .map(({ id: userId, name }) => ({ id: userId, name }))
    }),

    linkable: (principal, id, search) => attempt(async () => {
      await open(principal, id)
      const wanted = search.trim().normalize('NFKC').toLowerCase()
      const matching = (await pages.list()).filter(({ title, path }) => `${title}\n${path}`.normalize('NFKC').toLowerCase().includes(wanted))
      const found = []
      for (const { path } of matching) {
        if (found.length >= BASE_LIMITS.people) break
        const page = await pages.findAny(path)
        if (page?.lifecycle === 'active' && await access.canSee(principal, page)) found.push({ id: page.id, path, title: page.title, icon: page.icon })
      }
      return found
    }),
  }
  return service
}
