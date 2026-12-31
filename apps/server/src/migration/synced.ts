/**
 * Content that a source writes once and shows in several places: synced blocks
 * of Notion, and the excerpt-include and include-page macros of Confluence. The
 * converters write what other places show as the source of a synced block, and
 * mark each of those places. The platform makes a reference of this wiki there
 * once it knows which pages come and where; where it cannot, a link stands
 * there. Text only, nothing of the wiki is read here.
 */
import {
  extractSyncedContent, parseMarkdownFrontmatter, readSyncedRegion, syncedReferenceMarkdown, syncedSourceMarkdown, type SyncedRef,
} from '@kawaii-wiki/core'
import { sha256Hex } from './files.ts'

/** A place that shows all of another page. */
export const WHOLE_PAGE = 'page'
/** A place that shows the first excerpt of another page, whatever its name. */
export const FIRST_EXCERPT = 'excerpt'

/** The id of the block of an excerpt, by its name in the source: of two with one name, the first counts. */
export const excerptBlockId = (name: string): string =>
  (name ? `${FIRST_EXCERPT}-${sha256Hex(name).slice(0, 12)}` : FIRST_EXCERPT)

const EXCERPT_ID = /^excerpt(-[0-9a-f]{12})?$/
const PART_ID = /^page(-\d+)?$/

/**
 * What a converter writes on the first line of the fence of a place. It has the
 * form of a placeholder for an address, which no text of a source can take, and
 * a kind of its own, so that nothing takes it for a link.
 */
export const syncedMarker = (externalId: string, block: string): string =>
  `kwref:${Buffer.from(JSON.stringify(['synced', externalId, block, ''])).toString('base64url')}~`

const MARKER_LINE = /^([ \t>]*)kwref:([A-Za-z0-9_-]+)~[ \t]*$/
const OPENING = /^(.*?)(`{3,})synced[ \t]*$/

const readMarker = (encoded: string): { readonly page: string; readonly block: string } | null => {
  try {
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString())
    if (!Array.isArray(value) || value.length !== 4 || value[0] !== 'synced') return null
    const [, page, block] = value
    return typeof page === 'string' && typeof block === 'string' ? { page, block } : null
  } catch {
    return null
  }
}

/** A place in the text of a page that shows content of a page of the source. */
export interface SyncedPlace {
  /** The id of that page in the source. */
  readonly page: string
  /** Which of its blocks: an id, `FIRST_EXCERPT` or `WHOLE_PAGE`. */
  readonly block: string
  /** The first line of its fence and the line after the last. */
  readonly lines: readonly [number, number]
  /** What stands before the fence on its first line, such as a list marker or quote marks. */
  readonly prefix: string
  /** What stands before the lines inside the fence. */
  readonly indent: string
  /** The id of the block that this page offers and in which the place stands. */
  readonly within: string | null
}

export const findSyncedPlaces = (content: string): SyncedPlace[] => {
  if (!content.includes('synced')) return []
  const lines = content.split('\n')
  const found: Array<Omit<SyncedPlace, 'within'>> = []
  // Where each closing fence stands, noted once: looking anew for each place that is never closed takes the square of the page.
  const closings = new Map<string, number[]>()
  lines.forEach((line, index) => {
    const bare = line.replace(/^[ \t>]*/, '')
    if (!/^`{3,}$/.test(bare)) return
    const known = closings.get(bare)
    if (known) known.push(index)
    else closings.set(bare, [index])
  })
  const passed = new Map<string, number>()
  for (let at = 1; at < lines.length; at += 1) {
    const marker = MARKER_LINE.exec(lines[at]!)
    const read = marker && readMarker(marker[2]!)
    const opening = read && OPENING.exec(lines[at - 1]!)
    if (!marker || !read || !opening) continue
    const fence = opening[2]!
    const ends = closings.get(fence) ?? []
    let next = passed.get(fence) ?? 0
    while (next < ends.length && ends[next]! <= at) next += 1
    passed.set(fence, next)
    const end = ends[next]
    if (end === undefined) continue
    found.push({ ...read, lines: [at - 1, end + 1], prefix: opening[1]!, indent: marker[1]! })
    at = end
  }
  if (!found.length) return []
  const blocks = extractSyncedContent(content).blocks
  return found.map((place) => ({
    ...place,
    within: blocks.find(({ lines: [start, end] }) => start < place.lines[0] && place.lines[1] <= end)?.id ?? null,
  }))
}

/**
 * The text with each place as the references that `answer` gives for it, one
 * below the other, or as what the converter wrote there to stand instead.
 */
export const writeSyncedPlaces = (
  content: string, places: readonly SyncedPlace[], answer: (place: SyncedPlace) => readonly SyncedRef[] | null,
): string => {
  const lines = content.split('\n')
  const out: string[] = []
  let done = 0
  for (const place of places) {
    const [start, end] = place.lines
    out.push(...lines.slice(done, start))
    done = end
    // Below its first line, a list item goes on with spaces where its marker was.
    const next = place.prefix.replace(/[-*+]|\d{1,9}[.)]/g, (marker) => ' '.repeat(marker.length))
    const refs = answer(place)
    if (refs) {
      const written = refs.map(syncedReferenceMarkdown).join('\n\n').split('\n')
      out.push(...written.map((line, index) => (line ? `${index ? next : place.prefix}${line}` : next.trimEnd())))
    } else {
      const [first = '', ...rest] = lines.slice(start + 2, end - 1)
      out.push(`${place.prefix}${first.slice(place.indent.length)}`, ...rest)
    }
  }
  out.push(...lines.slice(done))
  return out.join('\n')
}

/** The regions that stand in the text itself, not inside a list, a quote or a box. */
const topRegions = (lines: readonly string[]): Array<{ readonly start: number; readonly end: number }> => {
  const found: Array<{ start: number; end: number }> = []
  let fence = ''
  for (let line = 0; line < lines.length; line += 1) {
    const run = /^(`{3,}|~{3,})(.*)$/.exec(lines[line]!)
    if (fence) {
      if (run && run[1]!.startsWith(fence) && !run[2]!.trim()) fence = ''
      continue
    }
    if (run) {
      fence = run[1]!
      continue
    }
    const region = readSyncedRegion((at) => lines[at] ?? null, line, lines.length)
    if (!region) continue
    found.push({ start: line, end: region.end })
    line = region.end - 1
  }
  return found
}

/**
 * The text of a page with all of it offered, for a page that other pages show as
 * a whole: what stands between its excerpts becomes blocks of its own. Null
 * when an excerpt stands inside a list or a box, which no block can hold.
 */
export const offeredWhole = (content: string): string | null => {
  const body = parseMarkdownFrontmatter(content).content
  const lines = body.split('\n')
  const regions = topRegions(lines)
  if (extractSyncedContent(body).blocks.length !== regions.length) return null
  const written: string[] = []
  let parts = 0
  let done = 0
  const part = (end: number): void => {
    const between = lines.slice(done, end).join('\n').trim()
    if (!between) return
    parts += 1
    written.push(syncedSourceMarkdown(parts === 1 ? WHOLE_PAGE : `${WHOLE_PAGE}-${parts}`, between))
  }
  for (const { start, end } of regions) {
    part(start)
    written.push(lines.slice(start, end).join('\n'))
    done = end
  }
  part(lines.length)
  return `${content.slice(0, content.length - body.length)}${written.join('\n\n')}`
}

/** Whether the page offers parts of itself for places that show all of it. */
export const isOfferedWhole = (content: string): boolean => extractSyncedContent(content).blocks.some(({ id }) => PART_ID.test(id))

/** The ids of the blocks of this text that a place shows, in order, or null when it offers nothing for it. */
export const blocksShown = (content: string, block: string): string[] | null => {
  const offered = extractSyncedContent(content).blocks
  if (block === FIRST_EXCERPT) {
    const first = offered.find(({ id }) => EXCERPT_ID.test(id))
    return first ? [first.id] : null
  }
  if (block !== WHOLE_PAGE) return offered.some(({ id }) => id === block) ? [block] : null
  const parts = offered.filter(({ id }) => PART_ID.test(id) || EXCERPT_ID.test(id))
  if (!parts.length) return null
  if (!parts.some(({ id }) => PART_ID.test(id))) {
    // A page of nothing but excerpts has no parts of its own. One with words between them offers only the excerpts.
    const body = parseMarkdownFrontmatter(content).content
    const offset = content.split('\n').length - body.split('\n').length
    const isOutside = body.split('\n').some((line, at) =>
      line.trim() !== '' && !parts.some(({ lines: [start, end] }) => start <= at + offset && at + offset < end))
    if (isOutside) return null
  }
  return [...parts].sort((left, right) => left.lines[0] - right.lines[0]).map(({ id }) => id)
}
