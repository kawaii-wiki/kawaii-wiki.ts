/**
 * Finds the rows of Bases by what stands in their values.
 *
 * Nothing is indexed: the values are read from where they are kept, so what a search finds cannot fall
 * behind a change, a deletion, a restore, a new type of a property or a new restriction.
 *
 * A value is shown to whoever may see both the row and the page of its Base, and a title in it, of a
 * linked page or row, only to whoever may see that too. The search asks the same before it counts a
 * match, so hits, excerpts and totals say nothing about what a reader may not see.
 */
import { type BaseProperty, type Json, optionsOf } from '@kawaii-wiki/core'
import type { BaseSearchRepository, SearchedRow, TitledPage } from '../repositories/base-search.ts'
import type { BaseCell, BaseRepository } from '../repositories/bases.ts'
import { toProperty } from './base-compute.ts'
import { containsCjk, parseSearchQuery } from './search-query.ts'
import { bestTextWindow, escapeHtml, finalScore, matchesFilters } from './search-support.ts'
import type { SearchFilters, SearchHit } from './search.ts'

/** More words than this do not make a search more precise, only slower. */
const MAX_TERMS = 16
/** With more names than this behind a word, the values are read once instead of asked for each name. */
const MAX_NEEDLES = 200
const NEEDLE_CHUNK = 40
/** How many of the matching values of a row its excerpt shows. */
const MAX_EXCERPTS = 3

const TEXT_TYPES = ['text', 'long_text', 'number', 'url', 'email', 'phone', 'date'] as const
const OPTION_TYPES = ['select', 'status', 'multi_select'] as const
/**
 * Computed values depend on what each reader may see, so they are not searched, and neither are the
 * names of files in values, check marks and the times and people that every page has.
 */
const SEARCHED_TYPES = [...TEXT_TYPES, ...OPTION_TYPES, 'person', 'page', 'relation'] as const
/** What tells rows of the same title apart: their excerpt names these, whether or not a word is in them. */
const CONTEXT_TYPES = new Set<string>(['date', 'select', 'status', 'person'])

const WORD = /[\p{L}\p{N}]/u

/**
 * Whether a text has this, at the start of a word. Scripts without spaces between words, such as
 * Japanese, have it anywhere.
 */
export const holdsWord = (text: string, term: string): boolean => {
  const lower = text.toLowerCase()
  const anywhere = !WORD.test(term[0]!) || containsCjk(term[0]!)
  for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + 1)) {
    const before = lower[at - 1]
    if (anywhere || before === undefined || !WORD.test(before) || containsCjk(before)) return true
  }
  return false
}

/** A person's name is typed with or without the space between its parts, as in 佐藤 花 and 佐藤花. */
const namesPerson = (name: string, term: string): boolean => holdsWord(name, term) || holdsWord(name.replace(/\s+/g, ''), term)

/** A property together with its Base and its place among the columns. */
type Column = BaseProperty & { readonly baseId: string; readonly position: string }

/** One value of a row that holds a word. */
interface Match {
  readonly property: Column
  readonly text: string
}

/** The matches of one word, by row. */
type Matches = Map<string, Match[]>

const note = (matches: Matches, rowId: string, property: Column, text: string): void => {
  const known = matches.get(rowId)
  if (!known) matches.set(rowId, [{ property, text }])
  else if (!known.some((match) => match.property.id === property.id)) known.push({ property, text })
}

const decode = ({ value }: BaseCell): Json => JSON.parse(value) as Json

/** The text of a value that was typed in. The zone of a date is not part of what it says. */
const plainText = (type: string, value: Json): string => {
  if (type === 'date') {
    const date = value as { readonly start?: unknown; readonly end?: unknown }
    return [date.start, date.end].filter((point): point is string => typeof point === 'string')
      .map((point) => point.replace('T', ' ')).join(' – ')
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/**
 * A day or a month as people write it, such as 2027/03/14, 3/14, 3月14日 or 2027年3月, in the form that
 * dates are kept in: `2027-03-14`, `-03-14`, `2027-03`. `null`: the word is no such thing.
 */
export const asStoredDate = (term: string): string | null => {
  const month = /^(\d{4})[/年](\d{1,2})月?$/.exec(term)
  const day = /^(?:(\d{4})[/年])?(\d{1,2})[/月](\d{1,2})日?$/.exec(term)
  const [year, monthOfYear, dayOfMonth] = day ? [day[1], day[2], day[3]] : [month?.[1], month?.[2], undefined]
  if (!monthOfYear || Number(monthOfYear) < 1 || Number(monthOfYear) > 12) return null
  if (dayOfMonth !== undefined && (Number(dayOfMonth) < 1 || Number(dayOfMonth) > 31)) return null
  return `${year ?? ''}-${monthOfYear.padStart(2, '0')}${dayOfMonth === undefined ? '' : `-${dayOfMonth.padStart(2, '0')}`}`
}

/** A needle as it stands in the stored text of a value. */
const stored = (needle: string): string => JSON.stringify(needle).slice(1, -1)

export interface FoundRows {
  /** Every row that the reader may see where a word of the query is in a value. */
  readonly hits: SearchHit[]
  /** Rows that the query rules out with a word that a value of theirs has. */
  readonly ruledOut: ReadonlySet<string>
}

export interface BaseSearch {
  /** `canRead` says whether the reader may see the page at a path, which is not in the trash. */
  find(query: string, filters: SearchFilters, canRead: (path: string) => boolean): Promise<FoundRows>
}

export interface BaseSearchOptions {
  readonly repository: BaseSearchRepository
  readonly bases: Pick<BaseRepository, 'list' | 'findPages' | 'cellsOfProperties' | 'cellsOfRows' | 'listLinks' | 'listBackLinks'>
  readonly users: () => Promise<readonly { readonly id: string; readonly name: string }[]>
}

const NOTHING: FoundRows = { hits: [], ruledOut: new Set() }

export const createBaseSearch = ({ repository, bases, users }: BaseSearchOptions): BaseSearch => {
  /** What one search reads more than once. */
  const open = async (canRead: (path: string) => boolean) => {
    const properties: Column[] = (await repository.properties(SEARCHED_TYPES)).map((record) => ({ ...toProperty(record), baseId: record.baseId, position: record.position }))
    const ofTypes = (types: readonly string[]): Column[] => properties.filter(({ type }) => types.includes(type))
    const textual = new Map(ofTypes(TEXT_TYPES).map((property) => [property.id, property]))
    const options = ofTypes(OPTION_TYPES)
    const people = ofTypes(['person'])
    const linked = ofTypes(['page'])
    let relations = ofTypes(['relation']).filter(({ config }) => config.relation)
    if (relations.length) {
      // A relation is told of only to whoever can see the Base that it leads to.
      const all = await bases.list()
      const homes = new Map((await bases.findPages([...new Set(all.map(({ pageId }) => pageId))])).map((page) => [page.id, page]))
      const seen = new Set(all.filter(({ pageId }) => {
        const home = homes.get(pageId)
        return home?.lifecycle === 'active' && canRead(home.path)
      }).map(({ id }) => id))
      relations = relations.filter(({ config }) => seen.has(config.relation!.base))
    }
    const names = people.length ? await users() : []

    const readTextual = async (term: string, matches: Matches): Promise<void> => {
      const date = asStoredDate(term)
      for (const cell of await repository.cellsHolding([...textual.keys()], date ? [stored(term), date] : [stored(term)])) {
        const property = textual.get(cell.propertyId)!
        const text = plainText(property.type, decode(cell))
        if (holdsWord(text, term) || (date && property.type === 'date' && text.includes(date))) note(matches, cell.rowId, property, text)
      }
    }

    /** Values that keep ids: of options, people and pages. */
    const readNamed = async (term: string, titled: readonly TitledPage[], matches: Matches): Promise<void> => {
      const named = new Map<string, { readonly property: Column; readonly names: ReadonlyMap<string, string> }>()
      const needles = new Set<string>()
      const wanted = (property: Column, candidates: readonly { readonly id: string; readonly name: string }[], holds = holdsWord): void => {
        const found = new Map(candidates.filter(({ name }) => holds(name, term)).map(({ id, name }) => [id, name]))
        if (!found.size) return
        named.set(property.id, { property, names: found })
        for (const id of found.keys()) needles.add(`"${id}"`)
      }
      for (const property of options) wanted(property, optionsOf(property))
      for (const property of people) wanted(property, names, namesPerson)
      for (const property of linked) wanted(property, titled.map(({ id, title }) => ({ id, name: title })))
      if (!named.size) return

      const ids = [...named.keys()]
      const all = [...needles]
      const cells: BaseCell[] = []
      if (all.length > MAX_NEEDLES) cells.push(...await bases.cellsOfProperties(ids))
      else for (let at = 0; at < all.length; at += NEEDLE_CHUNK) cells.push(...await repository.cellsHolding(ids, all.slice(at, at + NEEDLE_CHUNK)))
      for (const cell of cells) {
        const { property, names: found } = named.get(cell.propertyId)!
        const value = decode(cell)
        const text = (Array.isArray(value) ? value as readonly string[] : [value as string])
          .flatMap((id) => found.get(id) ?? []).join(', ')
        if (text) note(matches, cell.rowId, property, text)
      }
    }

    /** Titles of linked rows. The side of a relation that was made second reads the links the other way round. */
    const readRelations = async (titled: readonly TitledPage[], matches: Matches): Promise<void> => {
      if (!relations.length || !titled.length) return
      const titles = new Map(titled.map(({ id, title }) => [id, title]))
      const ids = [...titles.keys()]
      /** Row, then property, then the titles that hold the word. */
      const found = new Map<string, Map<string, { readonly property: Column; readonly names: string[] }>>()
      const add = (rowId: string, property: Column, target: string): void => {
        const ofRow = found.get(rowId) ?? new Map<string, { readonly property: Column; readonly names: string[] }>()
        const ofProperty = ofRow.get(property.id) ?? { property, names: [] }
        ofProperty.names.push(titles.get(target)!)
        found.set(rowId, ofRow.set(property.id, ofProperty))
      }

      const first = new Map(relations.filter(({ config }) => !config.relation!.inverseOf).map((property) => [property.id, property]))
      if (first.size) {
        for (const link of await bases.listBackLinks([...first.keys()], ids)) add(link.rowId, first.get(link.propertyId)!, link.targetId)
      }
      const second = new Map(relations.filter(({ config }) => config.relation!.inverseOf).map((property) => [property.config.relation!.inverseOf!, property]))
      if (second.size) {
        for (const link of await bases.listLinks([...second.keys()], ids)) add(link.targetId, second.get(link.propertyId)!, link.rowId)
      }
      for (const [rowId, ofRow] of found) {
        for (const { property, names: linkedTitles } of ofRow.values()) note(matches, rowId, property, linkedTitles.sort().join(', '))
      }
    }

    const byId = new Map(properties.filter(({ type }) => CONTEXT_TYPES.has(type)).map((property) => [property.id, property]))
    /** The text of such a value: a date, or the names behind the ids of options and people. */
    const said = (property: Column, value: Json): string => {
      if (property.type === 'date') return plainText(property.type, value)
      const known = property.type === 'person' ? names : optionsOf(property)
      return (Array.isArray(value) ? value as readonly string[] : [value as string]).flatMap((id) => known.find((item) => item.id === id)?.name ?? []).join(', ')
    }

    return {
      any: properties.length > 0,
      /** By row, what its excerpt names besides the matches. Only for rows that the reader may see. */
      async context(rowIds: readonly string[]): Promise<Matches> {
        const found: Matches = new Map()
        if (!byId.size || !rowIds.length) return found
        for (const cell of await bases.cellsOfRows([...rowIds])) {
          const property = byId.get(cell.propertyId)
          const text = property ? said(property, decode(cell)) : ''
          if (property && text) note(found, cell.rowId, property, text)
        }
        return found
      },
      async matches(term: string): Promise<Matches> {
        const matches: Matches = new Map()
        const titled = linked.length || relations.length
          ? (await repository.pagesTitled(term)).filter(({ path, title }) => canRead(path) && holdsWord(title, term))
          : []
        if (textual.size) await readTextual(term, matches)
        await readNamed(term, titled, matches)
        await readRelations(titled, matches)
        return matches
      },
    }
  }

  /**
   * Of these rows, those that say the word in their title, summary or text. The text is the largest of
   * the three, so it is only read for rows that are not known to have the word already.
   */
  const saying = async (rows: readonly SearchedRow[], term: string, known: (row: SearchedRow) => boolean = () => false) => {
    const found = new Map<string, 'title' | 'description' | 'content'>()
    for (const { id, title, description } of rows) {
      if (holdsWord(title, term)) found.set(id, 'title')
      else if (holdsWord(description, term)) found.set(id, 'description')
    }
    const rest = rows.filter((row) => !found.has(row.id) && !known(row)).map(({ id }) => id)
    if (rest.length) {
      for (const { id, content } of await repository.textsHolding(rest, term)) if (holdsWord(content, term)) found.set(id, 'content')
    }
    return found
  }

  const WEIGHT = { title: 10, description: 5, value: 3, content: 1 } as const

  /**
   * `Name: value` for each value that holds a word, once, and then for the dates, choices and people of
   * the row, each in the order of the columns of the Base.
   */
  const excerpt = (matches: readonly Match[], context: readonly Match[], terms: readonly string[]): string => {
    const ordered = (list: readonly Match[]): Match[] => [...new Map(list.map((match) => [match.property.id, match])).values()]
      .sort((a, b) => a.property.position.localeCompare(b.property.position))
    const matched = ordered(matches).slice(0, MAX_EXCERPTS)
    const shown = new Set(matched.map(({ property }) => property.id))
    return [
      ...matched.map(({ property, text }) => `${escapeHtml(property.name)}: ${bestTextWindow(text, terms)}`),
      ...ordered(context).filter(({ property }) => !shown.has(property.id)).slice(0, MAX_EXCERPTS)
        .map(({ property, text }) => `${escapeHtml(property.name)}: ${escapeHtml(text)}`),
    ].join(' · ')
  }

  return {
    async find(query, filters, canRead) {
      const parsed = parseSearchQuery(query)
      const wanted = [...new Set([...parsed.positive, ...parsed.phrases])].slice(0, MAX_TERMS)
      if (!wanted.length) return NOTHING
      const values = await open(canRead)
      if (!values.any) return NOTHING

      const inValues: Matches[] = []
      for (const term of wanted) inValues.push(await values.matches(term))
      const unwanted: Matches[] = []
      const excluded = [...new Set(parsed.negative)].slice(0, MAX_TERMS)
      for (const term of excluded) unwanted.push(await values.matches(term))

      const ids = [...new Set([...inValues, ...unwanted].flatMap((matches) => [...matches.keys()]))]
      if (!ids.length) return NOTHING
      // Access comes first: what follows sees only rows whose values the reader may see.
      const readable = (await repository.rows(ids)).filter((row) => canRead(row.path) && canRead(row.basePath))
      /** The values of the row's own Base that hold a word: the Base that was just checked. */
      const own = (matches: Matches, { id, baseId }: SearchedRow): Match[] => (matches.get(id) ?? []).filter(({ property }) => property.baseId === baseId)
      const ruledOut = new Set(readable.filter((row) => unwanted.some((matches) => own(matches, row).length)).map(({ path }) => path))

      let rows = readable.filter((row) => !ruledOut.has(row.path) && inValues.some((matches) => own(matches, row).length) && matchesFilters(row, filters))
      /** Where each word was found, for the order of the hits. */
      const weights = new Map<string, number>()
      for (const [index, term] of wanted.entries()) {
        if (!rows.length) break
        const matches = inValues[index]!
        const said = await saying(rows, term, (row) => own(matches, row).length > 0)
        rows = rows.filter((row) => said.has(row.id) || own(matches, row).length)
        for (const row of rows) {
          const place = said.get(row.id)
          const weight = Math.max(place ? WEIGHT[place] : 0, own(matches, row).length ? WEIGHT.value : 0)
          weights.set(row.id, (weights.get(row.id) ?? 0) + weight)
        }
      }
      for (const term of excluded) {
        if (!rows.length) break
        const said = await saying(rows, term)
        for (const { id, path } of rows) if (said.has(id)) ruledOut.add(path)
        rows = rows.filter(({ id }) => !said.has(id))
      }

      const context = await values.context(rows.map(({ id }) => id))
      // Marked in the excerpt as it is written there.
      const marked = [...wanted, ...wanted.flatMap((term) => asStoredDate(term)?.replace(/^-/, '') ?? [])]
      const now = Date.now()
      return {
        ruledOut,
        hits: rows.map((row) => ({
          path: row.path,
          title: row.title,
          icon: row.icon,
          coverUrl: row.coverUrl,
          coverPosition: row.coverPosition,
          snippet: excerpt(inValues.flatMap((matches) => own(matches, row)), own(context, row), marked),
          rank: finalScore({ title: row.title, rank: -(weights.get(row.id) ?? 0), updatedAt: row.updatedAt }, query, now),
          kind: 'property' as const,
          updatedAt: row.updatedAt,
        })),
      }
    },
  }
}
