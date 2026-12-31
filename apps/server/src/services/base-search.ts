/**
 * Finds the rows of Bases by what stands in their values.
 *
 * Nothing is indexed: the values are read from where they are kept, so what a search finds cannot fall
 * behind a change, a deletion, a restore, a new type of a property or a new restriction.
 *
 * Each value is read once, whatever the number of words, and in batches of rows: between two of them
 * the server answers others, so a large Base makes a search slow without making the wiki stop.
 *
 * A value is shown to whoever may see both the row and the page of its Base, and a title in it, of a
 * linked page or row, only to whoever may see that too. A value of a limited column is shown to whom it
 * is limited to and to no one else. The search asks the same before it counts a match, so hits, excerpts
 * and totals say nothing about what a reader may not see.
 */
import { type BaseProperty, type Json, type Principal, optionsOf } from '@kawaii-wiki/core'
import type { BaseSearchRepository, SearchedRow } from '../repositories/base-search.ts'
import type { BaseCell, BaseRepository } from '../repositories/bases.ts'
import { type LimitSource, limitedProperties } from './base-access.ts'
import { toProperty } from './base-compute.ts'
import { containsCjk, parseSearchQuery } from './search-query.ts'
import { bestTextWindow, escapeHtml, finalScorer, matchesFilters } from './search-support.ts'
import type { SearchFilters, SearchHit } from './search.ts'

/** More words than this do not make a search more precise, only slower. */
const MAX_TERMS = 16
/** To ask the database for more needles than this costs more than to read every value and look here. */
const MAX_NEEDLES = 8
/** How many rows, page titles and page texts are read before the server turns to others. */
const ROW_BATCH = 250
const TITLE_BATCH = 1_000
const TEXT_BATCH = 100
/** How many of the matching values of a row its excerpt shows. */
const MAX_EXCERPTS = 3

const TEXT_TYPES = ['text', 'long_text', 'number', 'url', 'email', 'phone', 'date'] as const
const OPTION_TYPES = ['select', 'status', 'multi_select'] as const
/**
 * Computed values depend on what each reader may see, so they are not searched, and neither are the
 * names of files in values, check marks and the times and people that every page has.
 */
const SEARCHED_TYPES = [...TEXT_TYPES, ...OPTION_TYPES, 'person', 'page', 'relation'] as const
const textual: ReadonlySet<string> = new Set(TEXT_TYPES)
/** What tells rows of the same title apart: their excerpt names these, whether or not a word is in them. */
const CONTEXT_TYPES = new Set<string>(['date', 'select', 'status', 'person'])

const WORD = /[\p{L}\p{N}]/u

/**
 * Says whether a text in lower case has this word, at the start of a word. Scripts without spaces
 * between words, such as Japanese, have it anywhere.
 */
const finderOf = (word: string): ((lower: string) => boolean) => {
  const anywhere = !WORD.test(word[0]!) || containsCjk(word[0]!)
  return (lower) => {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) {
      const before = lower[at - 1]
      if (anywhere || before === undefined || !WORD.test(before) || containsCjk(before)) return true
    }
    return false
  }
}

/** A word of a query, and what it takes to find it. */
interface Term {
  readonly word: string
  /** The form that dates are kept in, when the word names a day or a month. */
  readonly date: string | null
  readonly isIn: (lower: string) => boolean
}

/** Options, people and pages whose name has a word of the query, with the places of those words. */
type Named = Map<string, { readonly name: string; readonly terms: readonly number[] }>

/** A property together with its Base and its place among the columns. */
type Column = BaseProperty & { readonly baseId: string; readonly position: string }

/** One value of a row that holds a word. */
interface Match {
  readonly property: Column
  readonly text: string
}

/** The matches of one word, by row. */
type Matches = Map<string, Match[]>

/** A row with what each word of the query was found in, word by word. */
interface Found {
  readonly row: SearchedRow
  readonly matches: readonly (readonly Match[])[]
}

const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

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
  /** Every row that the reader may see where a word of the query is in a value, without excerpts. */
  readonly hits: SearchHit[]
  /** Rows that the query rules out with a word that a value of theirs has. */
  readonly ruledOut: ReadonlySet<string>
  /** Gives those of these hits that were found here their excerpts, which are made for no others. */
  addSnippets(hits: readonly SearchHit[]): Promise<SearchHit[]>
}

export interface BaseSearch {
  /**
   * `canRead` says whether the reader may see the page at a path, which is not in the trash. `reader` is
   * who they are, for limited columns: without one, no limited column is searched.
   */
  find(query: string, filters: SearchFilters, canRead: (path: string) => boolean, reader?: Principal | null): Promise<FoundRows>
}

export interface BaseSearchOptions {
  readonly repository: BaseSearchRepository
  readonly bases: Pick<BaseRepository, 'list' | 'findPages' | 'cellsOfRows' | 'listLinks' | 'listBackLinks'>
  readonly users: () => Promise<readonly { readonly id: string; readonly name: string }[]>
}

export const noRows = (): FoundRows => ({ hits: [], ruledOut: new Set(), addSnippets: async (hits) => [...hits] })

export const createBaseSearch = ({ repository, bases, users }: BaseSearchOptions): BaseSearch => {
  /** What one search needs to know about the Bases before it reads any value. */
  const open = async (canRead: (path: string) => boolean, reader: Principal | null) => {
    const records = await repository.properties(SEARCHED_TYPES)
    // Access comes first: nothing is read from a Base whose page the reader may not see.
    const all = records.length ? await bases.list() : []
    const homes = new Map((await bases.findPages([...new Set(all.map(({ pageId }) => pageId))])).map((page) => [page.id, page]))
    const seen = new Set(all.filter(({ pageId }) => {
      const home = homes.get(pageId)
      return home?.lifecycle === 'active' && canRead(home.path)
    }).map(({ id }) => id))
    // Then the limits of columns: what the reader is not to see is not read, so it can neither be found nor rule out.
    const source: LimitSource = {
      listProperties: async (id) => records.filter(({ baseId }) => baseId === id),
      find: async (id) => all.find((base) => base.id === id),
      findPages: async (ids) => ids.flatMap((id) => homes.get(id) ?? []),
    }
    const limited = new Set<string>()
    for (const baseId of new Set(records.filter(({ config }) => config.includes('"access"')).flatMap(({ baseId, config }) => {
      // The other side of a relation is closed with it, and it belongs to another Base.
      const other = (JSON.parse(config) as BaseProperty['config']).relation?.base
      return other ? [baseId, other] : [baseId]
    }))) {
      const own = records.filter((record) => record.baseId === baseId).map(toProperty)
      for (const id of await limitedProperties(reader, baseId, own, source)) limited.add(id)
    }
    const properties: Column[] = records.filter(({ baseId, id }) => seen.has(baseId) && !limited.has(id))
      .map((record) => ({ ...toProperty(record), baseId: record.baseId, position: record.position }))
    const byId = new Map(properties.map((property) => [property.id, property]))
    const ofTypes = (types: readonly string[]): Column[] => properties.filter(({ type }) => types.includes(type))
    // A relation is told of only to whoever can see the Base that it leads to.
    const relations = ofTypes(['relation']).filter(({ config }) => config.relation && seen.has(config.relation.base))
    const names = ofTypes(['person']).length ? await users() : []

    /** The text of such a value: a date, or the names behind the ids of options and people. */
    const said = (property: Column, value: Json): string => {
      if (property.type === 'date') return plainText(property.type, value)
      const known = property.type === 'person' ? names : optionsOf(property)
      return (Array.isArray(value) ? value as readonly string[] : [value as string]).flatMap((id) => known.find((item) => item.id === id)?.name ?? []).join(', ')
    }

    return {
      any: properties.length > 0,
      seen,
      byId,
      names,
      options: ofTypes(OPTION_TYPES),
      linked: ofTypes(['page']),
      relations,
      /** By row, what its excerpt names besides the matches. Only for rows that the reader may see. */
      async context(rowIds: readonly string[]): Promise<Matches> {
        const found: Matches = new Map()
        if (!rowIds.length) return found
        for (const cell of await bases.cellsOfRows([...rowIds])) {
          const property = byId.get(cell.propertyId)
          const text = property && CONTEXT_TYPES.has(property.type) ? said(property, decode(cell)) : ''
          if (property && text) note(found, cell.rowId, property, text)
        }
        return found
      },
    }
  }

  type Values = Awaited<ReturnType<typeof open>>

  const namedBy = (
    terms: readonly Term[],
    candidates: readonly { readonly id: string; readonly name: string }[],
    formsOf: (name: string) => readonly string[] = (name) => [name],
    into: Named = new Map(),
  ): Named => {
    for (const { id, name } of candidates) {
      const forms = formsOf(name).map((form) => form.toLowerCase())
      const held = terms.flatMap((term, index) => (forms.some(term.isIn) ? [index] : []))
      if (held.length) into.set(id, { name, terms: held })
    }
    return into
  }

  /** A person's name is typed with or without the space between its parts, as in 佐藤 花 and 佐藤花. */
  const personForms = (name: string): readonly string[] => [name, name.replace(/\s+/g, '')]

  /** The titles of pages that the reader may see and that have a word of the query. */
  const titlesBy = async (terms: readonly Term[], canRead: (path: string) => boolean): Promise<Named> => {
    const found: Named = new Map()
    for (let after = '';;) {
      const batch = await repository.pagesAfter(after, TITLE_BATCH)
      namedBy(terms, batch.filter(({ lifecycle, path }) => lifecycle === 'active' && canRead(path)).map(({ id, title }) => ({ id, name: title })), undefined, found)
      if (batch.length < TITLE_BATCH) return found
      after = batch.at(-1)!.id
      await pause()
    }
  }

  /** Reads the values of the rows that the reader may see, once, and looks for every word in each. */
  const rowsHolding = async (values: Values, terms: readonly Term[], canRead: (path: string) => boolean): Promise<Found[]> => {
    const titles = values.linked.length || values.relations.length ? await titlesBy(terms, canRead) : new Map() as Named
    const people = namedBy(terms, values.names, personForms)
    /** The names that the ids in a value of this property can stand for. */
    const namedIn = new Map<string, Named>()
    for (const property of values.options) namedIn.set(property.id, namedBy(terms, optionsOf(property)))
    for (const property of values.byId.values()) {
      if (property.type === 'person') namedIn.set(property.id, people)
      else if (property.type === 'page') namedIn.set(property.id, titles)
    }
    for (const [id, named] of namedIn) if (!named.size) namedIn.delete(id)

    // The database narrows the values down only while that is cheaper than to look at them here.
    const needles = [...new Set([
      ...terms.flatMap(({ word, date }) => (date ? [stored(word), date] : [stored(word)])),
      ...[...new Set(namedIn.values())].flatMap((named) => [...named.keys()].map((id) => `"${id}"`)),
    ])]
    const asked = needles.length > MAX_NEEDLES ? [] : needles

    /** The side of a relation that was made second reads the links the other way round. */
    const first = new Map(values.relations.filter(({ config }) => !config.relation!.inverseOf).map((property) => [property.id, property]))
    const second = new Map(values.relations.filter(({ config }) => config.relation!.inverseOf).map((property) => [property.config.relation!.inverseOf!, property]))

    /** The linked rows of these rows whose title has a word: by row, then by property. */
    const linksOf = async (rowIds: readonly string[]) => {
      const found = new Map<string, Map<string, { readonly property: Column; readonly targets: string[] }>>()
      if (!titles.size) return found
      const add = (rowId: string, property: Column, target: string): void => {
        if (!titles.has(target)) return
        const ofRow = found.get(rowId) ?? new Map<string, { readonly property: Column; readonly targets: string[] }>()
        const ofProperty = ofRow.get(property.id) ?? { property, targets: [] }
        ofProperty.targets.push(target)
        found.set(rowId, ofRow.set(property.id, ofProperty))
      }
      if (first.size) {
        for (const link of await bases.listLinks([...first.keys()], rowIds)) add(link.rowId, first.get(link.propertyId)!, link.targetId)
      }
      if (second.size) {
        for (const link of await bases.listBackLinks([...second.keys()], rowIds)) add(link.targetId, second.get(link.propertyId)!, link.rowId)
      }
      return found
    }

    /** Looks for every word in one value. */
    const read = (matches: Match[][], property: Column, cell: BaseCell): void => {
      // A row has one value of each property, so each word finds it at most once.
      if (textual.has(property.type)) {
        const text = plainText(property.type, decode(cell))
        const lower = text.toLowerCase()
        terms.forEach((term, index) => {
          if (term.isIn(lower) || (term.date && property.type === 'date' && text.includes(term.date))) matches[index]!.push({ property, text })
        })
        return
      }
      const named = namedIn.get(property.id)
      if (!named) return
      const value = decode(cell)
      const known = (Array.isArray(value) ? value as readonly string[] : [value as string]).flatMap((id) => named.get(id) ?? [])
      if (!known.length) return
      terms.forEach((_, index) => {
        const text = known.filter((item) => item.terms.includes(index)).map(({ name }) => name).join(', ')
        if (text) matches[index]!.push({ property, text })
      })
    }

    const found: Found[] = []
    for (let after = '';;) {
      const batch = await repository.rowsAfter(after, ROW_BATCH)
      if (!batch.length) return found
      const upto = batch.at(-1)!.id
      const inSight = new Set(batch.filter(({ baseId }) => values.seen.has(baseId)).map(({ id }) => id))
      if (inSight.size) {
        const cells = new Map<string, BaseCell[]>()
        for (const cell of await repository.cellsBetween(after, upto, asked)) {
          if (!inSight.has(cell.rowId) || !values.byId.has(cell.propertyId)) continue
          const ofRow = cells.get(cell.rowId)
          if (ofRow) ofRow.push(cell)
          else cells.set(cell.rowId, [cell])
        }
        const links = await linksOf([...inSight])
        const candidates = [...new Set([...cells.keys(), ...links.keys()])]
        // Each row is asked about before any of its values is decoded.
        const readable = candidates.length
          ? (await repository.rows(candidates)).filter((row) => canRead(row.path) && canRead(row.basePath))
          : []
        for (const row of readable) {
          const matches: Match[][] = terms.map(() => [])
          /** Only values of the row's own Base: the Base that was checked. */
          const own = (property: Column | undefined): property is Column => property?.baseId === row.baseId
          for (const cell of cells.get(row.id) ?? []) {
            const property = values.byId.get(cell.propertyId)
            if (own(property)) read(matches, property, cell)
          }
          for (const { property, targets } of links.get(row.id)?.values() ?? []) {
            if (!own(property)) continue
            terms.forEach((_, index) => {
              const text = targets.map((id) => titles.get(id)!).filter((item) => item.terms.includes(index)).map(({ name }) => name).sort().join(', ')
              if (text) matches[index]!.push({ property, text })
            })
          }
          if (matches.some((ofTerm) => ofTerm.length)) found.push({ row, matches })
        }
      }
      if (batch.length < ROW_BATCH) return found
      after = upto
      await pause()
    }
  }

  const WEIGHT = { title: 10, description: 5, value: 3, content: 1 } as const

  /**
   * Of the rows found by their values, those that have every wanted word in a value, their title,
   * summary or text, each with its weight; and the paths of those that have an excluded word in one
   * of the last three. The text is the largest, so it is only read where it can change something.
   */
  const weigh = async (found: readonly Found[], terms: readonly Term[], wanted: number) => {
    const kept: (Found & { readonly weight: number })[] = []
    const excluded: string[] = []
    const words = terms.map(({ word }) => word)
    const needles = words.length > MAX_NEEDLES ? [] : words
    for (let start = 0; start < found.length; start += TEXT_BATCH) {
      const batch = found.slice(start, start + TEXT_BATCH).map((entry) => {
        const title = entry.row.title.toLowerCase()
        const description = entry.row.description.toLowerCase()
        const places = terms.map(({ isIn }) => (isIn(title) ? 'title' as const : isIn(description) ? 'description' as const : null))
        return { ...entry, places }
      })
      const unsure = batch.filter(({ places, matches }) => places.some((place, index) => !place && (index >= wanted || !matches[index]!.length)))
      const texts = new Map(unsure.length
        ? (await repository.textsHolding(unsure.map(({ row }) => row.id), needles)).map(({ id, content }) => [id, content.toLowerCase()])
        : [])
      for (const { row, matches, places } of batch) {
        const text = texts.get(row.id)
        const placeOf = (index: number) => places[index] ?? (text !== undefined && terms[index]!.isIn(text) ? 'content' as const : null)
        let weight = 0
        let every = true
        for (let index = 0; every && index < wanted; index++) {
          const place = placeOf(index)
          const inValue = matches[index]!.length > 0
          if (!place && !inValue) every = false
          else weight += Math.max(place ? WEIGHT[place] : 0, inValue ? WEIGHT.value : 0)
        }
        if (!every) continue
        if (terms.some((_, index) => index >= wanted && placeOf(index))) excluded.push(row.path)
        else kept.push({ row, matches, weight })
      }
      await pause()
    }
    return { kept, excluded }
  }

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
    async find(query, filters, canRead, reader = null) {
      const parsed = parseSearchQuery(query)
      const wanted = [...new Set([...parsed.positive, ...parsed.phrases])].slice(0, MAX_TERMS)
      if (!wanted.length) return noRows()
      const values = await open(canRead, reader)
      if (!values.any) return noRows()

      const terms: Term[] = [...wanted, ...[...new Set(parsed.negative)].slice(0, MAX_TERMS)]
        .map((word) => ({ word, date: asStoredDate(word), isIn: finderOf(word) }))
      const found = await rowsHolding(values, terms, canRead)
      if (!found.length) return noRows()

      const inAny = (matches: Found['matches'], from: number, to?: number): boolean => matches.slice(from, to).some((ofTerm) => ofTerm.length)
      const ruledOut = new Set(found.filter(({ matches }) => inAny(matches, wanted.length)).map(({ row }) => row.path))
      const { kept, excluded } = await weigh(
        found.filter(({ row, matches }) => !ruledOut.has(row.path) && inAny(matches, 0, wanted.length) && matchesFilters(row, filters)),
        terms,
        wanted.length,
      )
      for (const path of excluded) ruledOut.add(path)

      // Marked in the excerpt as it is written there.
      const marked = [...wanted, ...wanted.flatMap((term) => asStoredDate(term)?.replace(/^-/, '') ?? [])]
      const score = finalScorer(query, Date.now())
      const inValues = new Map<SearchHit, Found>()
      for (const entry of kept) {
        const { row, weight } = entry
        inValues.set({
          path: row.path,
          title: row.title,
          icon: row.icon,
          coverUrl: row.coverUrl,
          coverPosition: row.coverPosition,
          snippet: '',
          rank: score({ title: row.title, rank: -weight, updatedAt: row.updatedAt }),
          kind: 'property' as const,
          updatedAt: row.updatedAt,
        }, entry)
      }
      return {
        ruledOut,
        hits: [...inValues.keys()],
        async addSnippets(hits) {
          const context = await values.context(hits.flatMap((hit) => inValues.get(hit)?.row.id ?? []))
          return hits.map((hit) => {
            const entry = inValues.get(hit)
            if (!entry) return hit
            const { row, matches } = entry
            const beside = (context.get(row.id) ?? []).filter(({ property }) => property.baseId === row.baseId)
            return { ...hit, snippet: excerpt(matches.slice(0, wanted.length).flat(), beside, marked) }
          })
        },
      }
    },
  }
}
