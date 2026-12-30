/**
 * Which pages the API reading takes, and in which order: from the top pages
 * down, along what stands on each page and in each database. A cursor is the
 * way from a top page to the page that was read last, so going on after an
 * interruption reads those pages again and not the ones before them.
 */
import { MigrationSourceError } from '../errors.ts'
import { type Found, type NodeRef, type NotionNode, type NotionReader, titleOfPage } from './api.ts'
import { type Json, jsonOf, type NotionClient, stringOf } from './client.ts'
import { notionId } from './ids.ts'
import type { NotionPage } from './model.ts'
import { plainText } from './rich-text.ts'

/** Pages deeper than this below each other are not followed. */
const MAX_DEPTH = 100
/** What one import may ask the search of Notion about. */
const MAX_FOUND = 100_000

export interface Step {
  readonly id: string
  /** Its place among its siblings, to go on from there when the page is gone. */
  readonly at: number
}

export const decodeCursor = (cursor: string | null): readonly Step[] | null => {
  if (!cursor) return null
  const value: unknown = JSON.parse(cursor)
  if (!Array.isArray(value)) return null
  return value.map((step) => ({ id: stringOf(jsonOf(step).id), at: Number(jsonOf(step).at) || 0 }))
}

/** Everything that the connection of the token finds: what may be read, and the titles of what links name. */
export const searchWorkspace = async (client: NotionClient, signal: AbortSignal): Promise<ReadonlyMap<string, Found>> => {
  const found = new Map<string, Found>()
  for (const value of ['page', 'data_source'] as const) {
    signal.throwIfAborted()
    const lists = await client.search('/search', { filter: { property: 'object', value } })
    for (const result of lists.flatMap(({ results }) => results)) {
      if (result.in_trash === true || found.size >= MAX_FOUND) continue
      const createdTime = stringOf(result.created_time)
      if (result.object === 'page') {
        const id = notionId(result.id)
        if (id) found.set(id, { id, kind: 'page', title: titleOfPage(result), createdTime, parent: jsonOf(result.parent) })
      } else if (result.object === 'data_source') {
        const id = notionId(jsonOf(result.parent).database_id)
        // A database with several data sources is one.
        if (id && !found.has(id)) {
          found.set(id, { id, kind: 'database', title: plainText(result.title).trim(), createdTime, parent: jsonOf(result.database_parent) })
        }
      }
    }
  }
  return found
}

interface Above {
  readonly id: string
  readonly kind: 'page' | 'database'
}

export const createPlacer = (client: NotionClient, found: ReadonlyMap<string, Found>) => {
  /** `trashed`: it is in the trash, and so is what stands below it. */
  const fetched = new Map<string, Found | 'trashed' | null>()
  /** The parent of a block that was asked for, since many pages can stand in one block. */
  const blocks = new Map<string, Json | null>()

  /** The page or database that a parent object of the API names, through the blocks in between. */
  const holderOf = async (parent: Json): Promise<Above | null> => {
    let current = parent
    for (let step = 0; step < MAX_DEPTH; step += 1) {
      const type = stringOf(current.type)
      if (type === 'page_id') {
        const id = notionId(current.page_id)
        return id ? { id, kind: 'page' } : null
      }
      if (type === 'database_id' || type === 'data_source_id') {
        let id = notionId(current.database_id)
        if (!id && type === 'data_source_id') {
          const source = notionId(current.data_source_id)
          const described = source ? await client.get(`/data_sources/${source}`, [403, 404]) : null
          id = notionId(jsonOf(described?.parent).database_id)
        }
        return id ? { id, kind: 'database' } : null
      }
      if (type !== 'block_id') return null
      const block = notionId(current.block_id)
      if (!block) return null
      let above = blocks.get(block)
      if (above === undefined) {
        const answer = await client.get(`/blocks/${block}`, [403, 404])
        above = answer ? jsonOf(answer.parent) : null
        blocks.set(block, above)
      }
      if (!above) return null
      current = above
    }
    return null
  }

  const objectOf = async ({ id, kind }: Above): Promise<Found | 'trashed' | null> => {
    const known = found.get(id) ?? fetched.get(id)
    if (known !== undefined) return known
    const object = await client.get(`/${kind === 'page' ? 'pages' : 'databases'}/${id}`, [400, 403, 404])
    const value: Found | 'trashed' | null = !object ? null : object.in_trash === true ? 'trashed' : {
      id, kind, createdTime: stringOf(object.created_time), parent: jsonOf(object.parent),
      title: kind === 'page' ? titleOfPage(object) : plainText(object.title).trim(),
    }
    fetched.set(id, value)
    return value
  }

  /** What a page stands below, from the nearest one up. */
  const ancestors = async (node: Found): Promise<Found[]> => {
    const chain: Found[] = []
    const seen = new Set([node.id])
    let current = node
    while (chain.length < MAX_DEPTH) {
      const holder = await holderOf(current.parent)
      const above = holder && !seen.has(holder.id) ? await objectOf(holder) : null
      if (!above || above === 'trashed') break
      seen.add(above.id)
      chain.push(above)
      current = above
    }
    return chain
  }

  const inOrder = (a: Found, b: Found): number => a.createdTime.localeCompare(b.createdTime, 'en') || a.id.localeCompare(b.id, 'en')

  return {
    /** The top pages of everything that the search finds. */
    async topPages(signal: AbortSignal): Promise<Found[]> {
      const tops = new Map<string, Found>()
      const known = new Map<string, Found>()
      for (const node of found.values()) {
        signal.throwIfAborted()
        const chain = [node]
        let current = node
        let trashed = false
        while (!known.has(current.id) && chain.length < MAX_DEPTH) {
          const holder = await holderOf(current.parent)
          const above = holder && !chain.some(({ id }) => id === holder.id) ? await objectOf(holder) : null
          trashed = above === 'trashed'
          if (!above || above === 'trashed') break
          chain.push(above)
          current = above
        }
        // The page above it that is in the trash takes it along; the walk counts that one.
        if (trashed) continue
        const top = known.get(current.id) ?? current
        for (const { id } of chain) known.set(id, top)
        tops.set(top.id, top)
      }
      return [...tops.values()].sort(inOrder)
    },

    /** The pages of the given ids, without those that stand below another of them. */
    async given(ids: readonly string[], signal: AbortSignal): Promise<NodeRef[]> {
      const wanted = new Set(ids)
      const roots: NodeRef[] = []
      for (const id of ids) {
        signal.throwIfAborted()
        let node = await objectOf({ id, kind: found.get(id)?.kind ?? 'page' })
        if (node === null) {
          fetched.delete(id)
          node = await objectOf({ id, kind: 'database' })
        }
        if (node && node !== 'trashed' && (await ancestors(node)).some((above) => wanted.has(above.id))) continue
        // What cannot be read at all is read once more as a page, which reports why.
        roots.push(node && node !== 'trashed' ? node : { id, kind: 'page', title: '' })
      }
      return roots
    },
  }
}

export interface Walked {
  readonly page: NotionPage
  readonly cursor: string
}

/** What a walk has passed, for the remarks about the whole reading. */
export interface Walk {
  readonly seen: Set<string>
  trashed: number
}

const unreadable = (ref: NodeRef, error: MigrationSourceError): NotionNode => ({
  title: ref.title,
  children: [],
  page: async (place) => ({
    id: ref.id, title: ref.title || 'Untitled', ...place,
    blocks: [], issues: [], files: [], problem: { code: 'notion-page-unreadable', message: error.message },
  }),
})

export async function* walk(
  reader: NotionReader, roots: readonly NodeRef[], resume: readonly Step[] | null, state: Walk, signal: AbortSignal,
): AsyncGenerator<Walked> {
  const read = async (ref: NodeRef): Promise<NotionNode | null> => {
    try {
      return await reader.read(ref)
    } catch (error) {
      // One page that Notion will not give does not end the job. A refused token does.
      if (!(error instanceof MigrationSourceError) || error.retryable || !['source-answer', 'notion-not-found'].includes(error.code)) throw error
      return unreadable(ref, error)
    }
  }

  /** `done` is the rest of the way below a page that an earlier attempt has read, and null for a new one. */
  async function* visit(
    ref: NodeRef, above: { parentId?: string; trail: readonly string[]; rank: number; top: string },
    way: readonly Step[], done: readonly Step[] | null,
  ): AsyncGenerator<Walked> {
    signal.throwIfAborted()
    if (state.seen.has(ref.id)) return
    state.seen.add(ref.id)
    const node = await read(ref)
    if (!node) {
      state.trashed += 1
      return
    }
    const trail = [...above.trail, node.title]
    if (!done) yield { page: await node.page({ ...above, trail }), cursor: JSON.stringify(way) }
    if (way.length >= MAX_DEPTH) return

    const [next, ...rest] = done ?? []
    const found = next ? node.children.findIndex(({ id }) => id === next.id) : -1
    const start = next ? (found >= 0 ? found : Math.min(next.at, node.children.length)) : 0
    for (let at = start; at < node.children.length; at += 1) {
      const child = node.children[at]!
      yield* visit(child, { parentId: ref.id, trail, rank: at, top: above.top }, [...way, { id: child.id, at }],
        found >= 0 && at === found ? rest : null)
    }
  }

  const [first, ...rest] = resume ?? []
  const found = first ? roots.findIndex(({ id }) => id === first.id) : -1
  const start = first ? (found >= 0 ? found : Math.min(first.at, roots.length)) : 0
  for (let at = start; at < roots.length; at += 1) {
    const root = roots[at]!
    yield* visit(root, { trail: [], rank: at, top: root.id }, [{ id: root.id, at }], found >= 0 && at === found ? rest : null)
  }
}
