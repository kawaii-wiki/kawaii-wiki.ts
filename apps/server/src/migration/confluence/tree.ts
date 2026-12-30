/**
 * The content tree of the spaces of a source: where each page belongs, and what
 * links by title or id lead to. Holds names only, never texts. The source may
 * be hostile, so walking up is guarded against loops.
 */
import type { ContentNode, Space } from './model.ts'
import { PAGE_TYPES } from './model.ts'

/** A path names no more parents than this. Restrictions are looked for in all of them. */
const MAX_PATH_PARENTS = 100

export interface ContentTree {
  readonly spaces: readonly Space[]
  readonly nodes: readonly ContentNode[]
  byId(id: string): ContentNode | undefined
  /** A page by its title, or a blog post by its title and posting date. */
  byTitle(spaceKey: string, title: string, day?: string): ContentNode | undefined
  /** Whether more than one page has this title, so that a link by it could mean another. */
  isAmbiguous(spaceKey: string, title: string, day?: string): boolean
  childrenOf(id: string): readonly ContentNode[]
  topOf(spaceKey: string): readonly ContentNode[]
  home(spaceKey: string): ContentNode | undefined
  /** Path below the folder of the job: space, parents, title. The home page of a space is the space itself. */
  pathOf(node: ContentNode): string
  /** Place among its siblings. */
  rankOf(node: ContentNode): number
  /**
   * Seen by some people only: by its own restrictions, by those of a parent, or
   * because a parent is not there to be asked.
   */
  isRestricted(node: ContentNode): boolean
  /** The id of the page whose restrictions this one is under, itself or a parent; `?…` when that cannot be known. */
  restrictedBy(node: ContentNode): string | null
  /**
   * The node and everything above it, outermost first. Null when not everything
   * above is there to be asked: something is missing, is a loop, or lies too deep.
   */
  chainOf(node: ContentNode): readonly ContentNode[] | null
  /** Whether the title of `other` may stand on the page of `node`: whoever may see that page may see `other`. */
  mayName(other: ContentNode, node: ContentNode): boolean
}

const segment = (title: string): string => title.replaceAll('/', ' ').trim()

const titleKey = (spaceKey: string, title: string, day = ''): string =>
  `${spaceKey.toLowerCase()}\n${day}\n${title.trim().toLowerCase()}`

const byPlace = (a: ContentNode, b: ContentNode): number =>
  (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)
  || a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en')

export const createContentTree = (spaces: readonly Space[], nodes: readonly ContentNode[]): ContentTree => {
  const ids = new Map(nodes.map((node) => [node.id, node]))
  const titles = new Map<string, ContentNode>()
  const shared = new Set<string>()
  const children = new Map<string, ContentNode[]>()
  const tops = new Map<string, ContentNode[]>()
  const ranks = new Map<string, number>()
  const homes = new Map(spaces.map((space) => [space.key, space.homeId]))

  for (const node of nodes) {
    if (PAGE_TYPES.has(node.type)) {
      const title = titleKey(node.spaceKey, node.title, node.type === 'blogpost' ? node.day : '')
      if (titles.has(title)) shared.add(title)
      else titles.set(title, node)
    }
    const parent = node.parentId !== undefined && ids.has(node.parentId) ? node.parentId : undefined
    const list = parent === undefined ? tops : children
    const key = parent ?? node.spaceKey
    const siblings = list.get(key)
    if (siblings) siblings.push(node)
    else list.set(key, [node])
  }
  for (const siblings of [...children.values(), ...tops.values()]) {
    siblings.sort(byPlace).forEach((node, index) => ranks.set(node.id, index))
  }

  const ancestors = (node: ContentNode): ContentNode[] => {
    const found: ContentNode[] = []
    const seen = new Set([node.id])
    for (let next = node.parentId; next !== undefined && found.length < MAX_PATH_PARENTS;) {
      const parent = ids.get(next)
      if (!parent || seen.has(parent.id)) break
      seen.add(parent.id)
      found.unshift(parent)
      next = parent.parentId
    }
    return found
  }

  // Where the restriction of each node comes from: the nearest node, itself or above, that is restricted,
  // `?` with what is missing when the parents do not lead to a top, or nothing. Found once per node.
  const barriers = new Map<string, string | null>()
  const barrierOf = (node: ContentNode): string | null => {
    const walked = new Set<string>()
    let found: string | null = null
    for (let next = node; ;) {
      const known = barriers.get(next.id)
      if (known !== undefined) {
        found = known
        break
      }
      walked.add(next.id)
      if (next.restricted === true) {
        found = next.id
        break
      }
      if (next.parentId === undefined) break
      const parent = ids.get(next.parentId)
      if (!parent || walked.has(parent.id)) {
        found = parent ? '?loop' : `?${next.parentId}`
        break
      }
      next = parent
    }
    for (const id of walked) barriers.set(id, found)
    return found
  }

  const pathOf = (node: ContentNode): string => {
    const space = segment(node.spaceKey)
    if (node.type === 'blogpost') return [space, 'blog', ...(node.day?.split('-') ?? []), segment(node.title)].join('/')
    const home = homes.get(node.spaceKey)
    if (node.id === home) return space
    const above = ancestors(node).filter(({ id }) => id !== home)
    return [space, ...above.map(({ title }) => segment(title)), segment(node.title)].join('/')
  }

  return {
    spaces,
    nodes,
    byId: (id) => ids.get(id),
    byTitle: (spaceKey, title, day) => titles.get(titleKey(spaceKey, title, day)),
    isAmbiguous: (spaceKey, title, day) => shared.has(titleKey(spaceKey, title, day)),
    childrenOf: (id) => children.get(id) ?? [],
    topOf: (spaceKey) => tops.get(spaceKey) ?? [],
    home: (spaceKey) => {
      const id = homes.get(spaceKey)
      return id === undefined ? undefined : ids.get(id)
    },
    pathOf,
    rankOf: (node) => ranks.get(node.id) ?? 0,
    isRestricted: (node) => barrierOf(node) !== null,
    restrictedBy: barrierOf,
    chainOf(node) {
      const above = ancestors(node)
      return (above[0] ?? node).parentId === undefined ? [...above, node] : null
    },
    mayName(other, node) {
      const barrier = barrierOf(other)
      return barrier === null || barrier === barrierOf(node)
    },
  }
}
