/**
 * A Base on the screen: one of its views, the rows that the view shows, and the changes to them.
 *
 * A change is shown at once and then sent. The server's answer replaces it; when somebody else was
 * faster, the current state is fetched and the person is told. News from others never patches the
 * rows: they are read again, so nothing can be applied twice.
 */
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { type BaseProperty, type Json, type RowLayoutEntry, type ViewConfig, readViewConfig } from '@kawaii-wiki/core'
import {
  Api,
  ApiClientError,
  type BaseDetail,
  type BaseQueryAnswer,
  type BaseQueryBody,
  type BaseReferences,
  type BaseRowAnswer,
  type BaseRowGroup,
  type BaseRowView,
  type BaseView,
} from '@/lib/api'
import { friendlyError, friendlyErrorMessage, isConflict } from '@/lib/friendlyErrors'
import { onAccessChange, onBaseEvent, onWikiEvent } from '@/lib/realtime'
import { type TimelineSpan, browserTimeZone, calendarRange, layoutDate, layoutEndDate, timelineRange, today } from '@/lib/baseLayouts'
import { newId } from '@/lib/bases'
import { t } from '@/lib/i18n'
import { useCarryOver } from '@/composables/useCarryOver'
import { useDateMoves } from '@/composables/useDateMoves'
import { useToast } from '@/composables/useToast'

export interface BaseSource {
  /** Shows the first view of this Base, with tabs for the others. */
  readonly base?: string
  /** Shows this view. One that belongs to the text of a page stands alone. */
  readonly view?: string
  /** Settings from a link to that view, not checked yet. */
  readonly settings?: ViewConfig | null
}

const PAGE = 50
/** A calendar and a timeline show their days at once, so they ask for as many rows as one answer has. */
const DATED_PAGE = 200
const NO_REFERENCES: BaseReferences = { users: {}, pages: {}, files: {} }

const mergeReferences = (one: BaseReferences, other: BaseReferences): BaseReferences => ({
  users: { ...one.users, ...other.users }, pages: { ...one.pages, ...other.pages }, files: { ...one.files, ...other.files },
})

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one ?? null) === JSON.stringify(other ?? null)

const mapGroups = (groups: readonly BaseRowGroup[], change: (rows: readonly BaseRowView[]) => readonly BaseRowView[]): BaseRowGroup[] =>
  groups.map((group) => ({ ...group, rows: change(group.rows), ...(group.groups ? { groups: mapGroups(group.groups, change) } : {}) }))

export const useBase = (source: () => BaseSource) => {
  const toast = useToast()
  const base = shallowRef<BaseDetail | null>(null)
  const view = shallowRef<BaseView | null>(null)
  /** Settings that are not saved. Everybody can try some out; only editors can save them. */
  const draft = shallowRef<ViewConfig | null>(null)
  const search = ref('')
  const answer = shallowRef<BaseQueryAnswer | null>(null)
  const references = shallowRef<BaseReferences>(NO_REFERENCES)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const missing = ref(false)

  const config = computed<ViewConfig>(() => draft.value ?? view.value?.config ?? {})
  const dirty = computed(() => draft.value !== null && !same(draft.value, view.value?.config ?? {}))
  const canEditView = computed(() => Boolean(base.value?.canEdit))
  const rows = computed<readonly BaseRowView[]>(() => {
    const collect = (groups: readonly BaseRowGroup[]): BaseRowView[] => groups.flatMap((group) => group.groups ? collect(group.groups) : [...group.rows])
    return answer.value?.groups ? collect(answer.value.groups) : answer.value?.rows ?? []
  })
  const findRow = (id: string): BaseRowView | undefined => rows.value.find((row) => row.id === id)

  let request = 0
  let saving = 0
  /** The version of the view that the unsaved settings were made on. Saving them over a newer one is refused. */
  let draftVersion = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  /** The day whose month, quarter or year a calendar or a timeline shows. */
  const focus = ref(today(browserTimeZone()))
  const span = ref<TimelineSpan>('month')
  const dated = (): boolean => view.value?.type === 'calendar' || view.value?.type === 'timeline'

  /** What the layout of the view asks for besides its settings. */
  const layoutBody = (): Partial<BaseQueryBody> => {
    const type = view.value?.type
    const properties = base.value?.properties ?? []
    if (type === 'chart') {
      const group = config.value.groupBy?.[0]
      return { groupBy: group ? [group] : [], aggregates: config.value.aggregates?.slice(0, 1) ?? [] }
    }
    if (!dated()) return {}
    const date = layoutDate(config.value, properties)
    const end = type === 'timeline' ? layoutEndDate(config.value, properties) : undefined
    const range = type === 'calendar' ? calendarRange(focus.value) : timelineRange(focus.value, span.value)
    return {
      groupBy: [], aggregates: [],
      ...(date ? { range: { property: date.id, ...(end ? { end: end.id } : {}), ...range } } : {}),
      // Days are read from the first to the last, unless the view sorts by something else.
      ...(date && !config.value.sorts?.length ? { sorts: [{ property: date.id, direction: 'asc' as const }] } : {}),
    }
  }

  const queryBody = (): BaseQueryBody => ({
    ...(view.value ? { view: view.value.id } : {}),
    ...(draft.value ? {
      filter: draft.value.filter ?? null, sorts: draft.value.sorts ?? [], groupBy: draft.value.groupBy ?? [], aggregates: draft.value.aggregates ?? [],
      groupDates: draft.value.groupDates ?? 'day',
    } : {}),
    ...layoutBody(),
    ...(search.value.trim() ? { search: search.value.trim() } : {}),
    timeZone: browserTimeZone(),
  })

  /** A chart draws the groups themselves, so it needs no rows of them. */
  const limitFor = (wanted: number): number => view.value?.type === 'chart' ? 1 : Math.min(Math.max(wanted, dated() ? DATED_PAGE : PAGE), 200)

  const keepReferences = (next: BaseReferences): void => { references.value = mergeReferences(references.value, next) }

  /** Reads the rows again, as many as are shown now. */
  const loadRows = async (wanted = PAGE): Promise<void> => {
    const current = base.value
    if (!current) return
    const mine = ++request
    try {
      const first = await Api.bases.query(current.id, { ...queryBody(), count: true, limit: limitFor(wanted) })
      let result = first
      while (!first.groups && result.cursor && result.rows.length < wanted) {
        const more = await Api.bases.query(current.id, { ...queryBody(), cursor: result.cursor, limit: 200 })
        result = { ...result, rows: [...result.rows, ...more.rows], cursor: more.cursor, references: mergeReferences(result.references, more.references) }
      }
      // An older answer, or one that a change on its way will outdate, is not worth showing.
      if (mine !== request) return
      if (saving) return scheduleReload()
      answer.value = result
      keepReferences(result.references)
      error.value = null
    } catch (cause) {
      if (mine !== request) return
      error.value = friendlyError(cause)
    }
  }

  const reload = async (settings?: ViewConfig | null): Promise<void> => {
    const { base: baseId, view: viewId } = source()
    const shown = view.value?.id
    /** Another view was chosen while this one was read. The choice counts, so read that one instead. */
    const overtaken = (): boolean => view.value?.id !== shown
    try {
      if (view.value || viewId) {
        const wanted = shown ?? viewId!
        const found = await Api.bases.view(wanted).catch((cause: unknown) => {
          if (!baseId || !(cause instanceof ApiClientError) || cause.kind !== 'not_found') throw cause
          return null
        })
        const kept = found && (!baseId || found.base.id === baseId) ? found : null
        // The view was deleted while it was shown, or a link names one of another Base: go on with the first one.
        const next = kept ? kept.base : await Api.bases.get(baseId!)
        if (overtaken()) return await reload()
        base.value = next
        view.value = kept ? kept.view : next.views[0] ?? null
        // Unsaved settings of a view that is gone do not belong to the one that takes its place.
        if (!kept) draft.value = null
      } else if (baseId) {
        base.value = await Api.bases.get(baseId)
        view.value = base.value.views[0] ?? null
      }
      missing.value = false
      if (settings && base.value && view.value?.id === viewId) {
        draft.value = readViewConfig(settings, base.value.properties)
        draftVersion = view.value!.version
      }
    } catch (cause) {
      if (overtaken()) return await reload()
      missing.value = cause instanceof ApiClientError && (cause.kind === 'not_found' || cause.kind === 'forbidden')
      error.value = friendlyError(cause)
      return
    }
    await loadRows(rows.value.length)
  }

  const scheduleReload = (delay = 500): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (saving) scheduleReload(delay)
      else void reload()
    }, delay)
  }

  const open = async (): Promise<void> => {
    loading.value = true
    error.value = null
    base.value = null
    view.value = null
    answer.value = null
    references.value = NO_REFERENCES
    try {
      await reload(source().settings)
    } finally {
      loading.value = false
    }
  }
  watch(() => [source().base, source().view], (_, before) => {
    if (before) draft.value = null
    void open()
  }, { immediate: true })

  let searchTimer: ReturnType<typeof setTimeout> | null = null
  watch(search, () => {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void loadRows(), 250)
  })

  const stops = [
    onAccessChange(scheduleReload),
    onBaseEvent((event) => { if (event.base === base.value?.id) scheduleReload() }),
    // A title, a status or the trash belongs to the page of a row.
    onWikiEvent((event) => {
      const home = base.value?.page.path
      // The rows of a related Base can be anywhere. Their coming, going and renaming changes what is shown here.
      const linked = base.value?.properties.some(({ type }) => type === 'relation')
        && (event.action !== 'updated' || Object.values(references.value.pages).some(({ path }) => path === event.path))
      if (home && (linked || event.path.startsWith(`${home}/`) || rows.value.some(({ path }) => path === event.path || path === event.from))) scheduleReload()
    }),
  ]
  onUnmounted(() => {
    stops.forEach((stop) => stop())
    request += 1
    if (timer) clearTimeout(timer)
    if (searchTimer) clearTimeout(searchTimer)
  })

  const patchRow = (id: string, patch: Partial<BaseRowView>): void => {
    const current = answer.value
    if (!current) return
    const change = (list: readonly BaseRowView[]): readonly BaseRowView[] =>
      list.some((row) => row.id === id) ? list.map((row) => row.id === id ? { ...row, ...patch } : row) : list
    answer.value = { ...current, rows: change(current.rows), ...(current.groups ? { groups: mapGroups(current.groups, change) } : {}) }
  }

  const accept = ({ row, references: found }: BaseRowAnswer): void => {
    patchRow(row.id, row)
    keepReferences(found)
  }

  /** Runs a change and tells the person when it did not work. */
  const attempt = async <T>(run: () => Promise<T>, undo?: () => void, onError?: (reason: string) => void): Promise<T | null> => {
    saving += 1
    try {
      return await run()
    } catch (cause) {
      undo?.()
      const reason = friendlyError(cause)
      toast.error(reason)
      onError?.(reason)
      if (isConflict(cause)) scheduleReload(0)
      return null
    } finally {
      saving -= 1
    }
  }

  /** Whether the place of a row depends on these properties, so that the list has to be read again. */
  const mattersForOrder = (ids: readonly string[]): boolean => {
    const { filter, sorts = [], groupBy = [], aggregates = [] } = config.value
    const properties = base.value?.properties ?? []
    const placed = dated() ? [layoutDate(config.value, properties)?.id, layoutEndDate(config.value, properties)?.id] : []
    const used = JSON.stringify([filter, sorts, groupBy, aggregates, placed])
    return ids.some((id) => used.includes(JSON.stringify(id)))
  }

  /**
   * `expected` are the values the person saw when they began to change them: the server refuses the
   * change when somebody else was faster. Without it, what is shown now counts.
   */
  const setValues = async (
    rowId: string, values: Record<string, Json>, found: BaseReferences = NO_REFERENCES,
    { expected: seen, onError }: { expected?: Record<string, Json>; onError?: (reason: string) => void } = {},
  ): Promise<boolean> => {
    const current = base.value
    const row = findRow(rowId)
    if (!current || !row) {
      onError?.(friendlyErrorMessage({ kind: 'not_found' }))
      return false
    }
    const shown = Object.fromEntries(Object.keys(values).map((id) => [id, row.values[id] ?? null]))
    if (same(values, shown)) return true
    const expected = seen ?? shown
    keepReferences(found)
    const filled = Object.fromEntries(Object.entries({ ...row.values, ...values }).filter(([, value]) => value !== null))
    patchRow(rowId, { values: filled })
    const saved = await attempt(() => Api.bases.updateRow(current.id, rowId, { values, expected }), () => patchRow(rowId, { values: row.values }), onError)
    if (!saved) return false
    accept(saved)
    if (mattersForOrder(Object.keys(values))) scheduleReload(0)
    return true
  }

  /** Shows values on a row before they are saved, if the view shows the row. */
  const showValues = (rowId: string, values: Record<string, Json>): void => {
    const row = findRow(rowId)
    if (!row) return
    patchRow(rowId, { values: Object.fromEntries(Object.entries({ ...row.values, ...values }).filter(([, value]) => value !== null)) })
  }

  /**
   * Saves values over those in `expected`, also of a row that the view no longer shows. A failure is
   * thrown on: the caller says what became of the values and puts back what was shown.
   */
  const writeValues = async (rowId: string, values: Record<string, Json>, expected: Record<string, Json>): Promise<BaseRowView | null> => {
    const current = base.value
    if (!current) return null
    showValues(rowId, values)
    saving += 1
    let saved
    try {
      saved = await Api.bases.updateRow(current.id, rowId, { values, expected })
    } catch (cause) {
      scheduleReload(0)
      throw cause
    } finally {
      saving -= 1
    }
    accept(saved)
    if (mattersForOrder(Object.keys(values))) scheduleReload(0)
    return saved.row
  }

  /** Moves of dates, kept here so that they can still be taken back after another view was looked at. */
  const dateMoves = useDateMoves({ showValues, writeValues })
  watch(() => base.value?.id, () => dateMoves.clear())
  /** Kept here for the same reason: a carry-over goes on, and can be taken back, whatever view is looked at. */
  const carryOver = useCarryOver({
    hold: () => {
      saving += 1
      return () => {
        saving -= 1
        scheduleReload(0)
      }
    },
  })
  watch(() => base.value?.id, () => carryOver.dismiss())

  /** `setValues` for the editor of one value: answers why it did not work, or null. */
  const saveValue = async (rowId: string, propertyId: string, value: Json, expected: Json, found?: BaseReferences): Promise<string | null> => {
    let reason: string | null = null
    await setValues(rowId, { [propertyId]: value }, found, { expected: { [propertyId]: expected }, onError: (why) => { reason = why } })
    return reason
  }

  /** `seen` is the title the editor started from. A change by someone else since then is not written over. */
  const setTitle = async (rowId: string, title: string, seen?: string): Promise<boolean> => {
    const row = findRow(rowId)
    const next = title.trim()
    if (!row || !next || next === (seen ?? row.title)) return true
    patchRow(rowId, { title: next })
    const saved = await attempt(async () => {
      const page = await Api.getPage(row.path)
      if (page.title !== (seen ?? row.title)) {
        const changed = 'Someone changed this row in the meantime; look at the latest version and try again'
        throw new ApiClientError(friendlyErrorMessage({ kind: 'conflict', message: changed }), 'conflict', 409, changed)
      }
      return await Api.updatePage(row.path, { title: next, expectedUpdatedAt: page.updatedAt })
    }, () => patchRow(rowId, { title: row.title }))
    if (saved && (mattersForOrder(['title']))) scheduleReload(0)
    return saved !== null
  }

  const addRow = async (title: string, values: Record<string, Json> = {}, after?: string | null, template?: string): Promise<BaseRowView | null> => {
    const current = base.value
    if (!current) return null
    const added = await attempt(() => Api.bases.addRow(current.id, { title, values, ...(after === undefined ? {} : { after }), ...(template === undefined ? {} : { template }) }))
    if (!added) return null
    keepReferences(added.references)
    await loadRows(rows.value.length + 1)
    return added.row
  }

  /** Puts a row behind the one named (`null`: first of all), or in front of one. */
  const moveRow = async (rowId: string, to: string | null | { readonly before: string }): Promise<boolean> => {
    const place = typeof to === 'object' && to !== null ? { before: to.before } : { after: to }
    const current = base.value
    if (!current) return false
    const shown = answer.value
    if (shown && !shown.groups) {
      const row = shown.rows.find(({ id }) => id === rowId)
      const others = shown.rows.filter(({ id }) => id !== rowId)
      const index = 'before' in place
        ? others.findIndex(({ id }) => id === place.before)
        : place.after === null ? 0 : others.findIndex(({ id }) => id === place.after) + 1
      if (row) answer.value = { ...shown, rows: [...others.slice(0, index), row, ...others.slice(index)] }
    }
    const moved = await attempt(() => Api.bases.updateRow(current.id, rowId, place), () => { answer.value = shown })
    if (moved) accept(moved)
    if (moved && shown?.groups) await loadRows(rows.value.length)
    return moved !== null
  }

  const dropRow = (rowId: string): void => {
    const current = answer.value
    if (!current) return
    const change = (list: readonly BaseRowView[]): readonly BaseRowView[] => list.filter(({ id }) => id !== rowId)
    answer.value = {
      ...current, rows: change(current.rows), total: current.total === null ? null : current.total - 1,
      ...(current.groups ? { groups: mapGroups(current.groups, change) } : {}),
    }
  }

  const releaseRow = async (rowId: string): Promise<boolean> => {
    const current = base.value
    if (!current || !await attempt(() => Api.bases.releaseRow(current.id, rowId))) return false
    dropRow(rowId)
    scheduleReload()
    return true
  }

  const trashRow = async (row: BaseRowView): Promise<boolean> => {
    if (!await attempt(() => Api.deletePage(row.path))) return false
    dropRow(row.id)
    scheduleReload()
    return true
  }

  /** Does what a button says. The same press is never sent twice: the button waits for the answer. */
  const pressButton = async (rowId: string, property: BaseProperty): Promise<void> => {
    const current = base.value
    if (!current) return
    const pressed = await attempt(() => Api.bases.pressButton(current.id, rowId, property.id, newId()))
    // An action can fail after others were carried out, so the rows are read again.
    if (!pressed) return scheduleReload(0)
    accept(pressed)
    toast.success(pressed.created.length
      ? t('baseButtonAdded', { name: property.name, count: pressed.created.length })
      : t('baseButtonDone', { name: property.name }))
    await loadRows(rows.value.length + pressed.created.length)
  }

  const showDates = (day: string, length: TimelineSpan = span.value): void => {
    focus.value = day
    span.value = length
    void loadRows()
  }

  const loadMore = async (group?: readonly (string | null)[]): Promise<void> => {
    const current = base.value
    const shown = answer.value
    if (!current || !shown) return
    const find = (groups: readonly BaseRowGroup[] | undefined, [key, ...rest]: readonly (string | null)[]): BaseRowGroup | undefined => {
      const found = groups?.find((item) => item.key === key)
      return rest.length && found ? find(found.groups, rest) : found
    }
    const cursor = group ? find(shown.groups, group)?.cursor : shown.cursor
    if (!cursor) return
    const mine = request
    const more = await attempt(() => Api.bases.query(current.id, { ...queryBody(), ...(group ? { group: [...group] } : {}), cursor, limit: 100 }))
    // The list was read anew in the meantime, so this part no longer fits.
    if (!more || mine !== request || !answer.value) return
    keepReferences(more.references)
    const extend = (groups: readonly BaseRowGroup[], [key, ...rest]: readonly (string | null)[]): BaseRowGroup[] => groups.map((item) => {
      if (item.key !== key) return item
      return rest.length ? { ...item, groups: extend(item.groups ?? [], rest) } : { ...item, rows: [...item.rows, ...more.rows], cursor: more.cursor }
    })
    answer.value = group
      ? { ...answer.value, groups: extend(answer.value.groups ?? [], group) }
      : { ...answer.value, rows: [...answer.value.rows, ...more.rows], cursor: more.cursor }
  }

  const changeConfig = (patch: Partial<ViewConfig>): void => {
    // Without unsaved settings, the change is made on what is shown now.
    if (!dirty.value) draftVersion = view.value?.version ?? 0
    const next = Object.fromEntries(Object.entries({ ...config.value, ...patch }).filter(([, value]) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length))) as ViewConfig
    const needsRows = (['filter', 'sorts', 'groupBy', 'aggregates', 'groupDates', 'date', 'endDate'] as const).some((key) => !same(next[key], config.value[key]))
    draft.value = same(next, view.value?.config ?? {}) ? null : next
    if (needsRows) void loadRows()
  }

  const showView = async (next: BaseView, settings: ViewConfig | null = null): Promise<void> => {
    if (next.id === view.value?.id && !settings) return
    view.value = next
    draft.value = settings
    draftVersion = next.version
    answer.value = null
    await loadRows()
  }

  const saveView = async (): Promise<boolean> => {
    const current = view.value
    if (!current || !draft.value) return false
    const saved = await attempt(() => Api.bases.updateView(current.id, { config: draft.value!, expectedVersion: draftVersion }))
    if (!saved) return false
    view.value = saved
    draft.value = null
    replaceView(saved)
    return true
  }

  const replaceView = (next: BaseView): void => {
    if (!base.value || next.embedded) return
    const known = base.value.views.some(({ id }) => id === next.id)
    base.value = { ...base.value, views: known ? base.value.views.map((item) => item.id === next.id ? next : item) : [...base.value.views, next] }
  }

  const renameView = async (target: BaseView, name: string): Promise<void> => {
    const saved = await attempt(() => Api.bases.updateView(target.id, { name, expectedVersion: target.version }))
    if (!saved) return
    replaceView(saved)
    if (view.value?.id !== saved.id) return
    // The person's own new name is no reason to refuse their unsaved settings.
    if (draftVersion === target.version) draftVersion = saved.version
    view.value = saved
  }

  const addView = async (input: { name: string; type?: string; config?: ViewConfig; copyOf?: string }): Promise<BaseView | null> => {
    const current = base.value
    if (!current) return null
    const added = await attempt(() => Api.bases.addView(current.id, input))
    if (!added) return null
    replaceView(added)
    await showView(added)
    return added
  }

  const removeView = async (target: BaseView): Promise<void> => {
    if (!await attempt(() => Api.bases.removeView(target.id)) || !base.value) return
    base.value = { ...base.value, views: base.value.views.filter(({ id }) => id !== target.id) }
    if (view.value?.id === target.id) await showView(base.value.views[0]!)
  }

  /** After a change to the properties: the Base as the server answered it, and the rows again. */
  const acceptBase = async (next: BaseDetail): Promise<void> => {
    base.value = next
    if (view.value && !view.value.embedded) view.value = next.views.find(({ id }) => id === view.value!.id) ?? next.views[0] ?? null
    draft.value = null
    await reload()
  }

  /**
   * Arranges the properties on the pages of rows, over the arrangement that `expected` is. Answers why it
   * could not, with the Base read again. Unsaved settings of the view are left as they are.
   */
  const arrangeRows = async (rowLayout: RowLayoutEntry[], expected: readonly RowLayoutEntry[]): Promise<string | null> => {
    const id = base.value!.id
    try {
      const next = await Api.bases.update(id, { rowLayout, expectedRowLayout: expected })
      if (base.value?.id === id) base.value = next
      return null
    } catch (cause) {
      await reload()
      return friendlyError(cause)
    }
  }

  return {
    base, view, config, dirty, draft, search, answer, rows, references, loading, error, missing, canEditView,
    focus, span, showDates, pressButton, dateMoves, carryOver,
    findRow, reload, loadMore, attempt, accept, keepReferences,
    setValues, saveValue, showValues, writeValues, setTitle, addRow, moveRow, releaseRow, trashRow,
    changeConfig, discardConfig: () => { draft.value = null; void loadRows() }, showView, saveView, renameView, addView, removeView, acceptBase, arrangeRows,
  }
}

export type BaseState = ReturnType<typeof useBase>
