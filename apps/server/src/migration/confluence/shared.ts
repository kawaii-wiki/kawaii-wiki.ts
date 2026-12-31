/** What the four Confluence adapters do in the same way. */
import { err, ok, validationError, type AppError, type Result } from '@kawaii-wiki/core'
import type {
  MigrationCapability, MigrationFinding, MigrationInventory, MigrationLimits, SourceGrant, SourcePrincipal, SourceSpaceRights,
} from '../adapter.ts'
import type { ContentNode } from './model.ts'
import { isUnsupported } from './emit.ts'
import type { ContentTree } from './tree.ts'
import { safeUrl } from './urls.ts'

const MAX_SPACES = 50
/** Keys of spaces, and of personal spaces, which begin with `~`. */
const SPACE_KEY = /^~?[\p{L}\p{N}._:-]{1,255}$/u

export const parseSpaceKeys = (value: unknown, required: boolean): Result<readonly string[], AppError> => {
  const keys = [...new Set(String(value ?? '').split(/[\s,]+/).filter(Boolean))]
  if (keys.length > MAX_SPACES || !keys.every((key) => SPACE_KEY.test(key))) {
    return err(validationError('Enter the keys of the spaces, such as DOCS, separated by commas', 'spaces'))
  }
  if (required && !keys.length) return err(validationError('Enter the key of at least one space', 'spaces'))
  return ok(keys)
}

/** The address of Jira for issue keys, or nothing. */
export const parseJiraUrl = (value: unknown): Result<string | undefined, AppError> => {
  const given = String(value ?? '').trim()
  if (!given) return ok(undefined)
  const url = safeUrl(given)
  return url && /^https?:/.test(url) ? ok(url) : err(validationError('The address of Jira must start with http:// or https://', 'jiraUrl'))
}

type Support = MigrationCapability['support']

const FEATURES = [
  'text', 'macros', 'hierarchy', 'links', 'files', 'labels', 'blogs', 'restrictions',
  'details', 'comment-count', 'comments', 'history', 'whiteboards',
] as const

/** Every adapter says something about every feature, so that they can be compared. */
export const capabilities = (differences: Partial<Record<(typeof FEATURES)[number], Support>>): MigrationCapability[] => {
  const usual: Record<(typeof FEATURES)[number], Support> = {
    text: 'full', macros: 'partial', hierarchy: 'full', links: 'full', files: 'full', labels: 'full', blogs: 'full',
    restrictions: 'full', details: 'full', 'comment-count': 'full', comments: 'none', history: 'none', whiteboards: 'none',
  }
  return FEATURES.map((feature) => ({ feature, support: differences[feature] ?? usual[feature] }))
}

export interface Counted {
  /** Pages of the source, and those that stand in for other content. */
  readonly pages: number
  readonly standIns: number
  readonly assets: number
  readonly bytes: number
}

/** What every preflight says about a source, besides what is special about it. */
export const inventory = (
  counted: Counted, limits: MigrationLimits, findings: readonly MigrationFinding[], restricted: number,
  source: { readonly sourceId?: string; readonly sourceVersion?: string },
): MigrationInventory => {
  const all: MigrationFinding[] = [...findings]
  const total = counted.pages + counted.assets
  if (!counted.pages) all.push({ severity: 'blocker', code: 'nothing-to-import', message: 'There is no page to import.' })
  if (total > limits.items) {
    all.push({ severity: 'blocker', code: 'too-many-items', message: `The source has more than ${limits.items} pages and files. Import fewer spaces at a time.`, count: total })
  }
  if (restricted) {
    all.push({ severity: 'info', code: 'restricted-pages', message: 'Some pages are restricted. Unless their restrictions are carried over, or there is a space for restricted content, they are held back until an administrator includes them.', count: restricted })
  }
  if (counted.standIns) {
    all.push({
      severity: 'info', code: 'stand-in-pages', count: counted.standIns,
      message: 'Content that this wiki has no place for becomes a page that says what it was and where the original is.',
    })
  }
  all.push({
    severity: 'warning', code: 'space-permissions',
    message: 'Unless a job is told to carry space permissions over, who may read the imported pages is decided by where in this wiki they go.',
  })
  return { ...source, pages: counted.pages, assets: counted.assets, unsupported: 0, bytes: counted.bytes, findings: all }
}

/** Folders only give their titles to paths; everything else becomes items. */
const emitted = (nodes: readonly ContentNode[]): ContentNode[] => nodes.filter((node) => node.type !== 'folder')

export const countNodes = (tree: ContentTree): { pages: number; standIns: number; restricted: number } => ({
  pages: emitted(tree.nodes).length,
  standIns: tree.nodes.filter(isUnsupported).length,
  restricted: emitted(tree.nodes).filter((node) => tree.isRestricted(node)).length,
})

export const countFinding = (
  severity: MigrationFinding['severity'], code: string, message: string, count: number,
): MigrationFinding[] => (count ? [{ severity, code, message, count }] : [])

/** The newest earlier versions of one page that are read, and the most text that they may have together. */
export const MAX_VERSIONS = 200
export const MAX_HISTORY_CHARS = 20 * 1024 * 1024

/** One thing that a space of the source lets somebody do: view it, administer it, or change what is in it. */
export interface SpaceAllowance {
  readonly operation: 'view' | 'admin' | 'create' | 'delete' | 'attach'
  /** Left out for those whom a space here cannot name. */
  readonly principal?: SourcePrincipal
  readonly other?: NonNullable<SourceSpaceRights['others']>[number]
}

/**
 * Whom a space lets in, and with which role here. An editor here can add, change and delete pages and
 * files, so only those who can do all of that in the source are editors; the others only view.
 */
export const spaceRightsOf = (allowances: readonly SpaceAllowance[]): SourceSpaceRights => {
  const found = new Map<string, { principal: SourcePrincipal; operations: Set<SpaceAllowance['operation']> }>()
  const others = new Set<NonNullable<SourceSpaceRights['others']>[number]>()
  for (const { operation, principal, other } of allowances) {
    if (!principal) {
      if (operation === 'view') others.add(other ?? 'unnamed')
      continue
    }
    const id = `${principal.kind}:${principal.key}`
    const known = found.get(id) ?? { principal, operations: new Set<SpaceAllowance['operation']>() }
    known.operations.add(operation)
    found.set(id, known)
  }
  const grants = [...found.values()].flatMap(({ principal, operations }): SourceGrant[] => {
    if (!operations.has('view')) return []
    if (operations.has('admin')) return [{ ...principal, role: 'full' }]
    if (operations.has('create') && operations.has('delete') && operations.has('attach')) return [{ ...principal, role: 'editor' }]
    return [{ ...principal, role: 'viewer', ...(operations.size > 1 ? { partial: true } : {}) }]
  })
  return {
    grants: grants.sort((left, right) => `${left.kind}:${left.key}`.localeCompare(`${right.kind}:${right.key}`)),
    ...(others.size ? { others: [...others].sort() } : {}),
  }
}

/** Who could view a space in the source, as far as it says. */
export interface SpaceReaders {
  readonly spaceKey: string
  readonly groups: readonly string[]
  /** Groups that the source gives no name for. */
  readonly unnamedGroups?: number
  readonly users: number
  readonly anonymous: boolean
}

/** For the person who decides who may read the pages here. */
export const readersFinding = (readers: readonly SpaceReaders[]): MigrationFinding[] => {
  const described = readers.slice(0, 20).flatMap(({ spaceKey, groups, unnamedGroups = 0, users, anonymous }) => {
    const who = [
      ...(groups.length ? [`groups ${groups.slice(0, 10).join(', ')}${groups.length > 10 ? ', …' : ''}`] : []),
      ...(unnamedGroups ? [`groups: ${unnamedGroups}`] : []),
      ...(users ? [`people named one by one: ${users}`] : []),
      ...(anonymous ? ['anonymous visitors'] : []),
    ]
    return who.length ? [`${spaceKey}: ${who.join('; ')}`] : []
  })
  return described.length
    ? [{ severity: 'info', code: 'space-readers', message: `Who could view in Confluence: ${described.join(' | ')}` }]
    : []
}


