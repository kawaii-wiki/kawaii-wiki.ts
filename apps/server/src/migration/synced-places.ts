/**
 * What becomes of the places of a job that show content of another page: a
 * reference of this wiki where the job, or an earlier one, leaves a block there
 * that can be shown, and otherwise the link that the converter wrote. Who may
 * read the content is not decided here: a reference shows each reader only what
 * that reader may read on the page of the block.
 */
import { extractSyncedContent, MAX_SYNC_DEPTH, type SyncedRef } from '@kawaii-wiki/core'
import type { ContentOriginRepository, MigrationItemRecord, MigrationRepository } from '../repositories/migrations.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { MigrationIssue } from './adapter.ts'
import { type ConflictPolicy, itemIdOf, originIdOf, parseJson, type StagedPage } from './staged.ts'
import { blocksShown, findSyncedPlaces, isOfferedWhole, offeredWhole, type SyncedPlace, writeSyncedPlaces } from './synced.ts'
import type { MigrationTarget } from './target.ts'

/** What planning says about these places; said anew each time, as what is in the wiki changes. */
export const SYNCED_CODES: ReadonlySet<string> = new Set(['synced-linked', 'synced-cycle', 'synced-too-deep'])

/** Blocks that are looked through for one question. A source that needs more gets links. */
const MAX_BLOCKS = 2_000

export interface SyncedPlacesDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem'>
  readonly origins: Pick<ContentOriginRepository, 'find'>
  readonly target: Pick<MigrationTarget, 'pageById' | 'pageByPath' | 'hides'>
}

export interface SyncedPlacesSettings {
  readonly jobId: string
  readonly source: string
  readonly conflicts: ConflictPolicy
  /** Whether the job brings the page of an item, or leaves what an import brought of it where it is. */
  comes(item: MigrationItemRecord): Promise<boolean>
}

/** A page whose blocks can be shown, with the text that it has once the job is applied. */
interface Shown {
  readonly pageId: string
  readonly content: string
  /** It is the text of the job, whose places are not references yet. */
  readonly isStaged: boolean
}

/** `removed`: an earlier import brought it and somebody here has deleted it. */
type View = Shown | 'removed' | null

interface Block {
  readonly page: Shown
  readonly id: string
}

export interface SyncedPlaces {
  /** The text of the page of an item before its places are decided. */
  textOf(item: MigrationItemRecord, staged: StagedPage): Promise<string>
  /**
   * The text with every place as what it can be. `externalId` is the page that
   * has the text; without it, as for an earlier version, nothing is said of
   * circles and of how deep blocks stand.
   */
  write(content: string, externalId: string | null): Promise<{ readonly content: string; readonly issues: MigrationIssue[] }>
}

const lossy = (code: string, message: string): MigrationIssue => ({ severity: 'lossy', code, message })

/** The words of the link that stands for a place, which tell a reader of the report which one is meant. */
const wordsOf = (content: string, { lines: [start, end] }: SyncedPlace): string => {
  const written = content.split('\n').slice(start + 2, end - 1).join(' ')
  return (/\[([^\]]*)\]\(/.exec(written)?.[1] ?? written.replace(/^[ \t>→]+/, '')).slice(0, 200)
}

export const createSyncedPlaces = (
  { jobs, origins, target }: SyncedPlacesDeps, { jobId, source, conflicts, comes }: SyncedPlacesSettings,
): SyncedPlaces => {
  /** All of a page is offered when a place of this job shows all of it, or one of an earlier job did. */
  const stagedText = (staged: StagedPage, page: PageRecord | null): string =>
    (staged.includedWhole || (page && isOfferedWhole(page.content)) ? offeredWhole(staged.content) ?? staged.content : staged.content)

  const originOf = async (externalId: string) => (await origins.find([originIdOf(source, externalId)]))[0]

  /** Whether the job writes its version over what was changed or put there here. */
  const takesSource = (item: MigrationItemRecord, page: PageRecord): boolean => {
    const { resolution } = parseJson<StagedPage>(item.data)
    const take = resolution?.version === page.updatedAt ? resolution.take : null
    return take === 'source' || (conflicts === 'replace' && take !== 'target')
  }

  const viewOf = async (externalId: string): Promise<View> => {
    const item = await jobs.findItem(itemIdOf(jobId, externalId))
    if (item?.reason === 'target-deleted') return 'removed'
    const staged = item?.kind === 'page' && item.data && item.state !== 'failed' ? item : null
    const isComing = staged ? await comes(staged) : false
    // Held back because of who may see it: nothing is made to show it from elsewhere.
    if (item && !isComing && item.reason?.startsWith('restricted')) return null
    const written = (page: PageRecord | null, pageId: string): Shown =>
      ({ pageId, content: stagedText(parseJson<StagedPage>(staged!.data), page), isStaged: true })
    const origin = await originOf(externalId)
    if (origin) {
      if (origin.kind !== 'page') return null
      const page = await target.pageById(origin.targetId)
      if (page?.lifecycle !== 'active') return 'removed'
      if (await target.hides(page.path)) return null
      const isWritten = isComing
        && (page.updatedAt === origin.targetVersion || (origin.sourceHash !== staged!.sourceHash && takesSource(staged!, page)))
      return isWritten ? written(page, page.id) : { pageId: page.id, content: page.content, isStaged: false }
    }
    if (!staged || !isComing || !staged.targetPath) return null
    const there = await target.pageByPath(staged.targetPath)
    // Another page at its path keeps it out, unless the job writes over that one.
    if (there && there.id !== staged.targetId) {
      return there.lifecycle === 'active' && takesSource(staged, there) && !await target.hides(there.path) ? written(there, there.id) : null
    }
    return await target.hides(staged.targetPath) ? null : written(there ?? null, staged.targetId)
  }

  /** The questions of one text, which ask for the same pages again and again. */
  const reading = () => {
    const views = new Map<string, Promise<View>>()
    const view = (externalId: string): Promise<View> => {
      const known = views.get(externalId) ?? viewOf(externalId)
      views.set(externalId, known)
      return known
    }
    const keyOf = ({ page, id }: Block): string => `${page.pageId}#${id}`
    const below = new Map<string, Promise<Block[]>>()

    /** The blocks that a place shows, when they can be. */
    const shownBy = async (place: SyncedPlace): Promise<Block[] | 'removed' | null> => {
      const found = await view(place.page)
      if (found === 'removed' || !found) return found
      return blocksShown(found.content, place.block)?.map((id) => ({ page: found, id })) ?? null
    }

    /** What stands inside a block and is shown from another one. */
    const inside = async ({ page, id }: Block): Promise<Block[]> => {
      const found: Block[] = []
      if (page.isStaged) {
        for (const place of findSyncedPlaces(page.content).filter(({ within }) => within === id)) {
          const shown = await shownBy(place)
          if (shown && shown !== 'removed') found.push(...shown)
        }
        return found
      }
      // What is in the wiki names pages by their ids.
      for (const use of extractSyncedContent(page.content).uses.filter(({ within }) => within === id)) {
        const other = await target.pageById(use.page)
        if (other) found.push({ page: { pageId: other.id, content: other.content, isStaged: false }, id: use.block })
      }
      return found
    }
    const childrenOf = (block: Block): Promise<Block[]> => {
      const known = below.get(keyOf(block)) ?? inside(block)
      below.set(keyOf(block), known)
      return known
    }

    /** Whether showing `from` shows `to` in the end. Too much to look through counts as a circle. */
    const reaches = async (from: Block, to: Block): Promise<boolean> => {
      const goal = keyOf(to)
      const seen = new Set<string>()
      const open = [from]
      for (let block = open.pop(); block; block = open.pop()) {
        const key = keyOf(block)
        if (key === goal) return true
        if (seen.has(key)) continue
        seen.add(key)
        if (seen.size > MAX_BLOCKS) return true
        open.push(...await childrenOf(block))
      }
      return false
    }

    /**
     * How many blocks stand on each other below and with this one, once the
     * places that would make a circle or too deep a pile are links.
     */
    const heights = new Map<string, number>()
    const heightOf = async (block: Block, above: Set<string>): Promise<number> => {
      const key = keyOf(block)
      const known = heights.get(key)
      if (known !== undefined) return known
      if (above.has(key)) return 0
      above.add(key)
      let highest = 0
      for (const child of await childrenOf(block)) {
        if (await reaches(child, block)) continue
        const height = await heightOf(child, above)
        if (height < MAX_SYNC_DEPTH) highest = Math.max(highest, height)
      }
      above.delete(key)
      heights.set(key, highest + 1)
      return highest + 1
    }

    return { view, shownBy, reaches, heightOf }
  }

  return {
    async textOf(item, staged) {
      const origin = await originOf(item.externalId)
      const page = origin?.kind === 'page' ? await target.pageById(origin.targetId) : null
      return stagedText(staged, page ?? null)
    },

    async write(content, externalId) {
      const places = findSyncedPlaces(content)
      if (!places.length) return { content, issues: [] }
      const { view, shownBy, reaches, heightOf } = reading()
      const self = externalId === null ? null : await view(externalId)
      const issues: MigrationIssue[] = []
      const answers = new Map<SyncedPlace, readonly SyncedRef[]>()
      for (const place of places) {
        const shown = await shownBy(place)
        const words = `“${wordsOf(content, place)}”`
        if (shown === 'removed') {
          issues.push(lossy('link-removed', `The target of a link was imported earlier and is not in the wiki any more: ${words}`))
          continue
        }
        if (!shown) {
          issues.push(lossy('synced-linked', `Content shown from another page could not become a synced block, so a link stands there: ${words}`))
          continue
        }
        // Only a place inside a block can be part of a circle or of a pile of blocks.
        if (place.within && self && self !== 'removed') {
          const holder = { page: self, id: place.within }
          let refused: MigrationIssue | null = null
          for (const block of shown) {
            if (await reaches(block, holder)) {
              refused = lossy('synced-cycle', `Content from another page would show itself here, so a link stands there: ${words}`)
            } else if (await heightOf(block, new Set()) >= MAX_SYNC_DEPTH) {
              refused = lossy('synced-too-deep', `Synced blocks stand at most ${MAX_SYNC_DEPTH} deep, so a link stands here: ${words}`)
            }
            if (refused) break
          }
          if (refused) {
            issues.push(refused)
            continue
          }
        }
        answers.set(place, shown.map((block) => ({ page: block.page.pageId, block: block.id })))
      }
      return { content: writeSyncedPlaces(content, places, (place) => answers.get(place) ?? null), issues }
    },
  }
}
