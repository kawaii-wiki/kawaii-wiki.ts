/** What the four Confluence adapters do in the same way. */
import { err, ok, validationError, type AppError, type Result } from '@kawaii-wiki/core'
import type { MigrationCapability, MigrationFinding, MigrationInventory, MigrationLimits } from '../adapter.ts'
import { PAGE_TYPES, type ContentNode } from './model.ts'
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
  readonly pages: number
  readonly assets: number
  readonly unsupported: number
  readonly bytes: number
}

/** What every preflight says about a source, besides what is special about it. */
export const inventory = (
  counted: Counted, limits: MigrationLimits, findings: readonly MigrationFinding[], restricted: number,
  source: { readonly sourceId?: string; readonly sourceVersion?: string },
): MigrationInventory => {
  const all: MigrationFinding[] = [...findings]
  const total = counted.pages + counted.assets + counted.unsupported
  if (!counted.pages) all.push({ severity: 'blocker', code: 'nothing-to-import', message: 'There is no page to import.' })
  if (total > limits.items) {
    all.push({ severity: 'blocker', code: 'too-many-items', message: `The source has more than ${limits.items} pages and files. Import fewer spaces at a time.`, count: total })
  }
  if (restricted) {
    all.push({ severity: 'info', code: 'restricted-pages', message: 'Some pages are restricted. They are held back until an administrator includes them.', count: restricted })
  }
  all.push({
    severity: 'warning', code: 'space-permissions',
    message: 'Permissions of spaces are not copied: who may read the imported pages is decided by where in this wiki they go.',
  })
  return { ...source, ...counted, findings: all }
}

export const countNodes = (tree: ContentTree): { pages: number; unsupported: number; restricted: number } => ({
  pages: tree.nodes.filter((node) => PAGE_TYPES.has(node.type)).length,
  unsupported: tree.nodes.filter(isUnsupported).length,
  restricted: tree.nodes.filter((node) => PAGE_TYPES.has(node.type) && tree.isRestricted(node)).length,
})

export const countFinding = (
  severity: MigrationFinding['severity'], code: string, message: string, count: number,
): MigrationFinding[] => (count ? [{ severity, code, message, count }] : [])

/** Folders only give their titles to paths; everything else becomes items. */
export const emitted = (nodes: readonly ContentNode[]): ContentNode[] => nodes.filter((node) => node.type !== 'folder')
