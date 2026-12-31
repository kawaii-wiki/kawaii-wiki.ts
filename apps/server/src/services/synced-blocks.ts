/**
 * Synced blocks: what a reference to a block of another page shows, and to whom.
 *
 * A page holds only the reference. The block is read from its source when
 * somebody asks, with that person's rights, so what is stored about the page
 * that refers to it (HTML, search index, revisions, events) never contains it.
 * A block that may not be read answers exactly like one that is not there.
 */
import {
  type AppError,
  type PermissionPolicy,
  type Principal,
  type Result,
  type SyncedRef,
  type SyncedState,
  type SyncedUse,
  MAX_SYNC_DEPTH,
  MAX_SYNCED_EXPANSIONS,
  MAX_SYNCED_OUTPUT,
  MAX_SYNCED_REFERENCES,
  can,
  err,
  extractSyncedContent,
  filledSyncedPlace,
  isClosedSpace,
  isolateSyncedHtml,
  ok,
  restrictionsAt,
  splitAtSyncedPlaces,
  syncedRefKey,
  toPlainText,
  validationError,
  writeOutSynced,
} from '@kawaii-wiki/core'
import type { PageReadRepository, PageRecord } from '../repositories/pages.ts'
import { isPublished, type PageAccessService } from './page-access.ts'
import type { PageService, ShowingPage } from './pages.ts'

/** Blocks that a check of new references looks up before it stops looking. */
const MAX_CHECKED_BLOCKS = 500
/** Blocks of one page whose list of pages is followed through other blocks. The rest list the pages that name them. */
const MAX_FOLLOWED_BLOCKS = 100
const MAX_FOUND_BLOCKS = 20
/** Words of a search that are looked for. Each one costs a look through every block. */
const MAX_SEARCH_WORDS = 8
/** Pages that a warning names. The rest are only counted. */
const MAX_NAMED_PAGES = 5
const FOUND_EXCERPT = 160
/** Characters of a block that are rendered for its excerpt: rendering all of a large one takes long. */
const FOUND_READ = 2000

/** Why not everybody who reads a page that shows a block is able to see it. */
export type SyncedLimit = 'unpublished' | 'restricted'

export interface SyncedBlockSource {
  readonly path: string
  readonly title: string
  readonly canEdit: boolean
  readonly limited?: SyncedLimit
}

export type SyncedBlockAnswer = SyncedRef & (
  | {
      readonly state: 'shown'
      /** The block, with the blocks it shows in their places. */
      readonly html: string
      /** The block as it is written in its source. */
      readonly markdown: string
      /** Changes when the block does, and only then. */
      readonly revision: string
      readonly source: SyncedBlockSource
    }
  | { readonly state: Exclude<SyncedState, 'shown'> }
)

export interface OfferedSyncedBlock {
  readonly id: string
  readonly markdown: string
  /** Pages that show it, of those the reader may read. */
  readonly shownOn: ReadonlyArray<{ readonly path: string; readonly title: string }>
}

export interface PageSyncedBlocks {
  readonly page: string
  readonly path: string
  readonly limited?: SyncedLimit
  readonly blocks: OfferedSyncedBlock[]
}

/** Which blocks of which pages are about to change for the pages that show them. */
export interface SyncedImpactQuery {
  readonly paths: readonly string[]
  /** The pages below those paths too. */
  readonly subtree?: boolean
  /** Only these blocks of the pages. All that they offer, when not given. */
  readonly blocks?: readonly string[]
}

export interface FoundSyncedBlock extends SyncedRef {
  readonly path: string
  readonly title: string
  readonly excerpt: string
  /** How many other pages show it, of those the reader may read. */
  readonly shownOn: number
  readonly limited?: SyncedLimit
}

export interface FoundSyncedBlocks {
  /** The best matches, as many as are listed. */
  readonly blocks: FoundSyncedBlock[]
  /** How many blocks match. */
  readonly total: number
  /** How many blocks there are to search, matching or not. */
  readonly offered: number
}

/** The other pages that are about to change: how many, and a few of them by name. */
export interface SyncedImpact {
  readonly pages: number
  readonly named: ReadonlyArray<{ readonly path: string; readonly title: string }>
}

/** A new reference that is not saved, or that will not be shown, and the line of the text that it begins on. */
export interface SyncedRefusal {
  readonly reason: 'cycle' | 'deep'
  readonly line: number
  readonly error: AppError
}

export interface SyncedBlockService {
  resolve(reader: Principal | null, refs: readonly SyncedRef[]): Promise<SyncedBlockAnswer[]>
  /** HTML with each place filled for this reader, for a file that is given away. */
  inline(reader: Principal | null, html: string): Promise<string>
  /** The same for a public link, which shows a block only when the link opens its source page too. */
  inlineOpen(open: ReadonlySet<string>, html: string): Promise<string>
  /**
   * Writes blocks where Markdown refers to them. What this reader may not read, or
   * what there is no room left for, stays a reference. All that one writer writes
   * is bounded together, so an answer made of several texts takes one writer.
   */
  writer(reader: Principal | null): (content: string) => Promise<string>
  /** The blocks that a page offers to other places. */
  blocksOf(reader: Principal | null, path: string): Promise<Result<PageSyncedBlocks, AppError>>
  /**
   * The other pages that show blocks of these pages, directly or inside a block of their own.
   * Only pages that the reader may read are looked at, counted or named.
   */
  impact(reader: Principal | null, query: SyncedImpactQuery): Promise<SyncedImpact>
  /**
   * Blocks that other places can show. Every word has to be in the block or in the name of its
   * page. The blocks of the page `except` are left out, which is the one being written.
   */
  search(reader: Principal | null, words: string, except?: string): Promise<FoundSyncedBlocks>
  /**
   * Whether a public link for this page would show places that it has to leave empty:
   * blocks of pages that the link does not open. `below` are the pages under it that a
   * link with subpages opens.
   */
  borrows(reader: Principal | null, path: string, below: ReadonlySet<string>): Promise<{ readonly page: boolean; readonly subpages: boolean }>
  /**
   * Why a new text of a page is refused: it would make blocks show each other, or nest
   * them too deeply. Only what this person can read is looked at, so the answer says
   * nothing about other pages. What the text held already is left alone.
   */
  refusal(principal: Principal | null, edit: {
    readonly pageId: string
    readonly content: string
    readonly previous: string
    /** The text was written in a shared editing session, which saves it as it is typed. */
    readonly shared?: boolean
  }): Promise<SyncedRefusal | null>
}

export interface SyncedBlockOptions {
  readonly pages: Pick<PageService, 'findById' | 'syncedUses' | 'syncedOffers'>
  readonly access: Pick<PageAccessService, 'canSee' | 'read' | 'visible'>
  readonly revisions: Pick<PageReadRepository, 'listRevisions'>
  readonly markdown: () => { render(content: string): string }
  /** The rules of access as they are now. */
  readonly policy: () => Promise<PermissionPolicy>
}

/** What keeps a page, and so its blocks, from some of those who read the pages that show them. */
const limitOf = (page: Pick<PageRecord, 'path' | 'status' | 'publishAt'>, rules: PermissionPolicy): { limited?: SyncedLimit } => {
  if (!isPublished(page)) return { limited: 'unpublished' }
  return restrictionsAt(page.path, rules.restrictions).length || isClosedSpace(page.path, rules) ? { limited: 'restricted' } : {}
}

interface SourcePage {
  readonly page: PageRecord
  readonly blocks: ReadonlyMap<string, string>
}

interface Filled {
  readonly state: SyncedState
  readonly html?: string
}

/** The room that a place takes which shows no block. A shown one takes no more around what it shows. */
const placeSize = (ref: SyncedRef): number =>
  Math.max(...(['unavailable', 'cycle', 'deep', 'limit'] as const).map((state) => filledSyncedPlace(ref, state).length))

/** A rendered block, and all that one showing of it writes before the blocks in it: its places included. */
const measured = (html: string) => {
  const parts = splitAtSyncedPlaces(html)
  const size = parts.text.reduce((sum, part) => sum + isolateSyncedHtml(part, `sync${MAX_SYNCED_EXPANSIONS}`).length, 0)
    + parts.places.reduce((sum, place) => sum + placeSize(place), 0)
  return { ...parts, size }
}

const revisionOf = (markdown: string): string => new Bun.CryptoHasher('sha256').update(markdown).digest('hex').slice(0, 16)

const isActive = (page: PageRecord): boolean => (page.lifecycle ?? 'active') === 'active'

export const createSyncedBlockService = ({ pages, access, revisions, markdown, policy }: SyncedBlockOptions): SyncedBlockService => {
  /**
   * One answer to one request: each page is read once, and all of it together is bounded.
   * What would not fit is not put together first and thrown away.
   */
  const session = (maySee: (page: PageRecord) => Promise<boolean>) => {
    const sources = new Map<string, Promise<SourcePage | null>>()
    const rendered = new Map<string, ReturnType<typeof measured>>()
    let expansions = 0
    // Characters that the answer holds so far, and characters of Markdown that were turned into them.
    let written = 0
    let read = 0

    /** Turning Markdown into something takes time whether or not the result fits, so that is bounded too. */
    const mayRead = (text: string): boolean => {
      if (read + text.length > MAX_SYNCED_OUTPUT) return false
      read += text.length
      return true
    }

    /** Asking for places that lead nowhere is bounded too: only so many pages are looked up. */
    const beyond = (id: string): boolean => !sources.has(id) && sources.size >= MAX_SYNCED_EXPANSIONS

    const sourceOf = (id: string): Promise<SourcePage | null> => {
      const known = sources.get(id)
      if (known) return known
      const loading = pages.findById(id).then(async (page) => {
        if (!page || !isActive(page) || !await maySee(page)) return null
        return { page, blocks: new Map(extractSyncedContent(page.content).blocks.map((block) => [block.id, block.markdown])) }
      })
      sources.set(id, loading)
      return loading
    }

    /** `alongside` is what else the answer holds of the block when it is shown. */
    const expand = async (ref: SyncedRef, above: Set<string>, alongside: (markdown: string) => number = () => 0): Promise<Filled> => {
      const key = syncedRefKey(ref)
      // Neither of these looks at the page, so neither says anything about it.
      if (above.has(key)) return { state: 'cycle' }
      if (above.size >= MAX_SYNC_DEPTH) return { state: 'deep' }
      if (expansions >= MAX_SYNCED_EXPANSIONS || written >= MAX_SYNCED_OUTPUT || beyond(ref.page)) return { state: 'limit' }
      const text = (await sourceOf(ref.page))?.blocks.get(ref.block)
      if (text === undefined) return { state: 'unavailable' }
      let parts = rendered.get(key)
      if (!parts) {
        if (!mayRead(text)) return { state: 'limit' }
        parts = measured(markdown().render(text))
        rendered.set(key, parts)
      }
      const size = parts.size + alongside(text)
      if (written + size > MAX_SYNCED_OUTPUT) return { state: 'limit' }
      written += size
      expansions += 1
      const prefix = `sync${expansions}`
      const own = parts.text.map((part) => isolateSyncedHtml(part, prefix))
      above.add(key)
      let html = own[0]!
      for (const [index, place] of parts.places.entries()) {
        const inner = await expand(place, above)
        html += filledSyncedPlace(place, inner.state, inner.html) + own[index + 1]!
      }
      above.delete(key)
      return { state: 'shown', html }
    }

    const fill = async (html: string): Promise<string> => {
      const { text, places } = splitAtSyncedPlaces(html)
      let filled = text[0]!
      for (const [index, place] of places.entries()) {
        // The places of the page take from the same room as what they show.
        written += placeSize(place)
        const answer = await expand(place, new Set())
        filled += filledSyncedPlace(place, answer.state, answer.html) + text[index + 1]!
      }
      return filled
    }

    const writeOut = async (content: string, above: Set<string>): Promise<string> => {
      const answers = new Map<string, string | null>()
      for (const use of extractSyncedContent(content).uses) {
        const key = syncedRefKey(use)
        if (answers.has(key)) continue
        const text = above.has(key) || above.size >= MAX_SYNC_DEPTH || expansions >= MAX_SYNCED_EXPANSIONS || beyond(use.page)
          ? undefined
          : (await sourceOf(use.page))?.blocks.get(use.block)
        if (text === undefined || written + text.length > MAX_SYNCED_OUTPUT || !mayRead(text)) {
          answers.set(key, null)
          continue
        }
        expansions += 1
        above.add(key)
        answers.set(key, await writeOut(text, above))
        above.delete(key)
      }
      return writeOutSynced(content, (ref) => answers.get(syncedRefKey(ref)) ?? null, (characters) => {
        if (written + characters > MAX_SYNCED_OUTPUT) return false
        written += characters
        return true
      })
    }

    return { sourceOf, expand, fill, writeOut }
  }

  const readingAs = (reader: Principal | null) => session((page) => access.canSee(reader, page))

  /**
   * For each block, the longest chain of blocks that show it, counted over the pages
   * this person can read and no further than the deepest that is allowed. One pass over
   * them for each level answers for every block at once.
   */
  const showerChains = async (principal: Principal | null): Promise<ReadonlyMap<string, number>> => {
    const shows: Array<readonly [shower: string, shown: string]> = []
    for (const page of await access.visible(principal, await pages.syncedUses())) {
      for (const use of page.uses) {
        if (use.within !== null) shows.push([syncedRefKey({ page: page.id, block: use.within }), syncedRefKey(use)])
      }
    }
    let chains = new Map<string, number>()
    for (let level = 0; level < MAX_SYNC_DEPTH; level += 1) {
      const next = new Map(chains)
      for (const [shower, shown] of shows) next.set(shown, Math.max(next.get(shown) ?? 0, (chains.get(shower) ?? 0) + 1))
      chains = next
    }
    return chains
  }

  /** Which pages show the blocks named by these keys, directly or inside blocks of their own, for one reader. */
  const followers = async (reader: Principal | null) => {
    const shows = new Map<string, Array<{ readonly page: ShowingPage; readonly within: string | null }>>()
    for (const page of await access.visible(reader, await pages.syncedUses())) {
      for (const use of page.uses) {
        const key = syncedRefKey(use)
        const known = shows.get(key)
        if (known) known.push({ page, within: use.within })
        else shows.set(key, [{ page, within: use.within }])
      }
    }
    return (blocks: Iterable<string>, through = true): Map<string, ShowingPage> => {
      const found = new Map<string, ShowingPage>()
      // A set also visits what is added while it is walked, and each block once.
      const seen = new Set(blocks)
      for (const key of seen) {
        for (const { page, within } of shows.get(key) ?? []) {
          found.set(page.id, page)
          if (through && within !== null) seen.add(syncedRefKey({ page: page.id, block: within }))
        }
      }
      return found
    }
  }

  return {
    async impact(reader, { paths, subtree, blocks }) {
      const named = new Set(paths)
      const meant = (path: string): boolean =>
        named.has(path) || Boolean(subtree) && path.split('/').some((_, index, parts) => named.has(parts.slice(0, index).join('/')))
      const sources = await access.visible(reader, (await pages.syncedOffers()).filter((page) => meant(page.path)))
      const only = blocks && new Set(blocks)
      const keys = sources.flatMap((page) =>
        page.offers.filter(({ id }) => !only || only.has(id)).map(({ id }) => syncedRefKey({ page: page.id, block: id })))
      if (!keys.length) return { pages: 0, named: [] }
      // What happens to the pages that are named is what is being done.
      const others = [...(await followers(reader))(keys).values()].filter((page) => !meant(page.path))
      const collator = new Intl.Collator(undefined, { numeric: true })
      return {
        pages: others.length,
        named: others.sort((a, b) => collator.compare(a.title, b.title) || collator.compare(a.path, b.path))
          .slice(0, MAX_NAMED_PAGES)
          .map(({ path, title }) => ({ path, title })),
      }
    },

    async search(reader, words, except) {
      const wanted = [...new Set(words.toLocaleLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_SEARCH_WORDS)
      const collator = new Intl.Collator(undefined, { numeric: true })
      const offering = (await access.visible(reader, await pages.syncedOffers())).filter((page) => page.id !== except)
      const showing = await followers(reader)
      /** How many pages other than its own show a block, directly or also inside other blocks. */
      const shownOn = (page: ShowingPage, block: string, through: boolean): number => {
        const found = showing([syncedRefKey({ page: page.id, block })], through)
        return found.size - (found.has(page.id) ? 1 : 0)
      }
      const matches: Array<{ page: ShowingPage; block: string; text: string; named: number; shown: number }> = []
      let offered = 0
      for (const page of offering) {
        const name = `${page.title}\n${page.path}`.toLocaleLowerCase()
        const elsewhere = wanted.filter((word) => !name.includes(word))
        for (const { id, markdown: text } of page.offers) {
          if (!text.trim()) continue
          offered += 1
          if (elsewhere.length) {
            const lower = text.toLocaleLowerCase()
            if (!elsewhere.every((word) => lower.includes(word))) continue
          }
          // Ranked by what counts directly, which costs no walk through blocks that show each other.
          matches.push({ page, block: id, text, named: wanted.length - elsewhere.length, shown: shownOn(page, id, false) })
        }
      }
      matches.sort((a, b) => b.named - a.named || b.shown - a.shown || collator.compare(a.page.path, b.page.path))
      const rules = await policy()
      return {
        total: matches.length,
        offered,
        blocks: matches.slice(0, MAX_FOUND_BLOCKS).map(({ page, block, text }) => ({
          page: page.id,
          block,
          path: page.path,
          title: page.title,
          excerpt: toPlainText(text.slice(0, FOUND_READ)).slice(0, FOUND_EXCERPT),
          shownOn: shownOn(page, block, true),
          ...limitOf(page, rules),
        })),
      }
    },

    async borrows(reader, path, below) {
      const found = await access.read(reader, path)
      if (!found.ok) return { page: false, subpages: false }
      const { page } = found.value
      const showing = await access.visible(reader, await pages.syncedUses())
      // A source that this person may not read counts as outside, so that the answer says nothing about where it is.
      const offering = await access.visible(reader, (await pages.syncedOffers()).filter((other) => below.has(other.id)))
      const inside = new Set([page.id, ...offering.map(({ id }) => id)])
      const own = showing.find((other) => other.id === page.id)
      return {
        page: Boolean(own?.uses.some((use) => use.page !== page.id)),
        subpages: showing.some((other) => (other.id === page.id || below.has(other.id)) && other.uses.some((use) => !inside.has(use.page))),
      }
    },

    async resolve(reader, refs) {
      const answering = readingAs(reader)
      const rules = await policy()
      const unique = [...new Map(refs.map((ref) => [syncedRefKey(ref), { page: ref.page, block: ref.block }])).values()]
      const answers: SyncedBlockAnswer[] = []
      for (const [index, ref] of unique.entries()) {
        // The answer holds the Markdown of a block beside its HTML.
        const filled = index < MAX_SYNCED_REFERENCES
          ? await answering.expand(ref, new Set(), (text) => text.length)
          : { state: 'limit' as const }
        if (filled.state !== 'shown') {
          answers.push({ ...ref, state: filled.state })
          continue
        }
        const { page, blocks } = (await answering.sourceOf(ref.page))!
        const text = blocks.get(ref.block)!
        answers.push({
          ...ref,
          state: 'shown',
          html: filled.html!,
          markdown: text,
          revision: revisionOf(text),
          source: { path: page.path, title: page.title, canEdit: can(reader, 'page:update', { path: page.path }), ...limitOf(page, rules) },
        })
      }
      return answers
    },

    inline: (reader, html) => readingAs(reader).fill(html),

    inlineOpen: (open, html) => session(async (page) => open.has(page.id)).fill(html),

    writer(reader) {
      const writing = readingAs(reader)
      return (content) => writing.writeOut(content, new Set())
    },

    async blocksOf(reader, path) {
      const found = await access.read(reader, path)
      if (!found.ok) return err(found.error)
      const { page } = found.value
      const offered = extractSyncedContent(page.content).blocks
      const showing = offered.length ? await followers(reader) : null
      return ok({
        page: page.id,
        path: page.path,
        ...limitOf(page, await policy()),
        blocks: offered.map((block, index) => ({
          id: block.id,
          markdown: block.markdown,
          shownOn: [...showing!([syncedRefKey({ page: page.id, block: block.id })], index < MAX_FOLLOWED_BLOCKS).values()]
            .filter((other) => other.id !== page.id)
            .map(({ path: at, title }) => ({ path: at, title })),
        })),
      })
    },

    async refusal(principal, { pageId, content, previous, shared }) {
      const next = extractSyncedContent(content)
      const inBlocks = (uses: readonly SyncedUse[]) => uses.filter((use) => use.within !== null)
      if (!inBlocks(next.uses).length) return null
      const nameOf = (use: SyncedUse): string => `${use.within} ${syncedRefKey(use)}`
      // By now a shared session has saved what was typed, so it is compared with an older text: the latest of the history.
      const saved = shared ? (await revisions.listRevisions(pageId))[0]?.content ?? previous : previous
      const before = new Set(inBlocks(extractSyncedContent(saved).uses).map(nameOf))
      const added = inBlocks(next.uses).filter((use) => !before.has(nameOf(use)))
      if (!added.length) return null

      const answering = readingAs(principal)
      const own = new Map(next.blocks.map((block) => [block.id, block.markdown]))
      const refsOf = new Map<string, readonly SyncedRef[] | null>()
      const inside = async (ref: SyncedRef): Promise<readonly SyncedRef[] | null> => {
        const key = syncedRefKey(ref)
        let known = refsOf.get(key)
        if (known === undefined) {
          if (refsOf.size >= MAX_CHECKED_BLOCKS) return null
          const text = ref.page === pageId ? own.get(ref.block) : (await answering.sourceOf(ref.page))?.blocks.get(ref.block)
          known = text === undefined ? null : extractSyncedContent(text).uses
          refsOf.set(key, known)
        }
        return known
      }

      // How many blocks stand on each other from here down, or null when one of them shows itself.
      const heights = new Map<string, number>()
      const heightOf = async (ref: SyncedRef, above: Set<string>): Promise<number | null> => {
        const key = syncedRefKey(ref)
        if (above.has(key)) return null
        const known = heights.get(key)
        if (known !== undefined) return known
        const refs = await inside(ref)
        if (!refs) return 0
        // Deep enough to be refused whatever follows.
        if (above.size > MAX_SYNC_DEPTH) return 1
        above.add(key)
        let below = 0
        for (const child of refs) {
          const height = await heightOf(child, above)
          if (height === null) return null
          below = Math.max(below, height)
        }
        above.delete(key)
        heights.set(key, below + 1)
        return below + 1
      }

      const showers = await showerChains(principal)
      for (const use of added) {
        const holder = syncedRefKey({ page: pageId, block: use.within! })
        const height = await heightOf(use, new Set([holder]))
        const at = { line: use.lines[0] + 1 }
        if (height === null) return { ...at, reason: 'cycle', error: validationError('These synced blocks would show each other', 'content') }
        if (height + 1 + (showers.get(holder) ?? 0) > MAX_SYNC_DEPTH) {
          return { ...at, reason: 'deep', error: validationError(`Synced blocks can be nested at most ${MAX_SYNC_DEPTH} deep`, 'content') }
        }
      }
      return null
    },
  }
}
