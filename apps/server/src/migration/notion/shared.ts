/** What the two Notion adapters say and count in the same way. */
import type { MigrationCapability, MigrationFinding, MigrationInventory, MigrationLimits } from '../adapter.ts'

type Support = MigrationCapability['support']

const FEATURES = ['text', 'hierarchy', 'links', 'files', 'icons', 'databases', 'comments', 'authors', 'history', 'restrictions'] as const

/** Both say something about every feature, so that the two ways can be compared. */
export const notionCapabilities = (differences: Pick<Record<(typeof FEATURES)[number], Support>, 'comments' | 'authors' | 'icons'>): MigrationCapability[] => {
  const usual: Record<(typeof FEATURES)[number], Support> = {
    text: 'partial', hierarchy: 'full', links: 'full', files: 'full', icons: 'partial', databases: 'partial',
    comments: 'none', authors: 'none', history: 'none', restrictions: 'none',
  }
  const all = { ...usual, ...differences }
  return FEATURES.map((feature) => ({ feature, support: all[feature] }))
}

export interface NotionCounted {
  readonly pages: number
  readonly assets: number
  readonly bases: number
  readonly bytes: number
}

export const countFinding = (
  severity: MigrationFinding['severity'], code: string, message: string, count: number,
): MigrationFinding[] => (count ? [{ severity, code, message, count }] : [])

/** Whether the job has as many items as it may bring, so that counting more is of no use. */
export const isTooMany = ({ pages, assets, bases }: NotionCounted, limits: MigrationLimits): boolean => pages + assets + bases > limits.items

export const notionInventory = (
  counted: NotionCounted, limits: MigrationLimits, allPagesOpen: boolean, findings: readonly MigrationFinding[],
  source: { readonly sourceId?: string; readonly sourceVersion?: string },
): MigrationInventory => {
  const all: MigrationFinding[] = [...findings]
  if (!counted.pages) all.push({ severity: 'blocker', code: 'nothing-to-import', message: 'There is no page to import.' })
  if (isTooMany(counted, limits)) {
    all.push({
      severity: 'blocker', code: 'too-many-items', count: counted.pages + counted.assets + counted.bases,
      message: `The source has more than ${limits.items} pages and files. Import fewer pages at a time.`,
    })
  }
  // Neither way of reading Notion says who may see a page.
  all.push(allPagesOpen
    ? {
        severity: 'warning', code: 'notion-restrictions-assumed-open',
        message: 'Notion does not say who may see its pages. You said that everyone who can read where they go may see all of them.',
      }
    : {
        severity: 'warning', code: 'notion-restrictions-unavailable', count: counted.pages,
        message: 'Notion does not say who may see its pages. All of them are held back until an administrator includes them or names a space for restricted content.',
      })
  return { ...source, pages: counted.pages, assets: counted.assets, bases: counted.bases, unsupported: 0, bytes: counted.bytes, findings: all }
}
