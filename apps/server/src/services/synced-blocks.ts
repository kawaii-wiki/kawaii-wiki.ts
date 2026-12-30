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
  isolateSyncedHtml,
  ok,
  splitAtSyncedPlaces,
  syncedRefKey,
  validationError,
  writeOutSynced,
} from '@kawaii-wiki/core'
import type { PageReadRepository, PageRecord } from '../repositories/pages.ts'
import type { PageAccessService } from './page-access.ts'
import type { PageService } from './pages.ts'

/** Blocks that a check of new references looks up before it stops looking. */
const MAX_CHECKED_BLOCKS = 500

export interface SyncedBlockSource {
  readonly path: string
  readonly title: string
  readonly canEdit: boolean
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
  readonly blocks: OfferedSyncedBlock[]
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
  }): Promise<AppError | null>
}

export interface SyncedBlockOptions {
  readonly pages: Pick<PageService, 'findById' | 'syncedUses'>
  readonly access: Pick<PageAccessService, 'canSee' | 'read' | 'visible'>
  readonly revisions: Pick<PageReadRepository, 'listRevisions'>
  readonly markdown: () => { render(content: string): string }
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

export const createSyncedBlockService = ({ pages, access, revisions, markdown }: SyncedBlockOptions): SyncedBlockService => {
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

  return {
    async resolve(reader, refs) {
      const answering = readingAs(reader)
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
          source: { path: page.path, title: page.title, canEdit: can(reader, 'page:update', { path: page.path }) },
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
      const users = offered.length
        ? await access.visible(reader, (await pages.syncedUses()).filter((other) => other.uses.some((use) => use.page === page.id)))
        : []
      // One pass over the references answers for every block, however many of both there are.
      const shownOn = new Map(offered.map((block) => [block.id, new Map<string, { path: string; title: string }>()]))
      for (const other of users) {
        for (const use of other.uses) {
          if (use.page === page.id) shownOn.get(use.block)?.set(other.id, { path: other.path, title: other.title })
        }
      }
      return ok({
        page: page.id,
        path: page.path,
        blocks: offered.map((block) => ({
          id: block.id,
          markdown: block.markdown,
          shownOn: [...shownOn.get(block.id)!.values()],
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
        if (height === null) return validationError('These synced blocks would show each other', 'content')
        if (height + 1 + (showers.get(holder) ?? 0) > MAX_SYNC_DEPTH) {
          return validationError(`Synced blocks can be nested at most ${MAX_SYNC_DEPTH} deep`, 'content')
        }
      }
      return null
    },
  }
}
