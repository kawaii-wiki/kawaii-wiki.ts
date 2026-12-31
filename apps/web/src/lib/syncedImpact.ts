/**
 * The warning before blocks disappear from, or change for, the pages that show
 * them. It counts only pages that the person asking can open, and says so.
 */
import { extractSyncedContent } from '@kawaii-wiki/core'
import { Api } from './api'
import { t, type MessageKey } from './i18n'

export interface SyncedImpactOptions {
  /** The pages below the paths too. */
  readonly subtree?: boolean
  /** Only these blocks of the page. */
  readonly blocks?: readonly string[]
}

/** A sentence for the question that is asked, with the names of some of the pages, or '' when no page that can be opened shows a block. */
export const syncedImpactLine = async (paths: readonly string[], key: MessageKey, options: SyncedImpactOptions = {}): Promise<string> => {
  try {
    const { pages, named } = await Api.syncedBlocks.impact(paths, options)
    if (!pages) return ''
    const rest = pages > named.length ? ` ${t('andMore', { count: pages - named.length })}` : ''
    return `${t(key, { count: pages })}\n${t('syncedImpactNames', { names: named.map(({ title }) => title).join(t('listSeparator')) + rest })}`
  } catch {
    return t('syncedImpactUnknown')
  }
}

export const withImpact = (message: string, line: string): string => (line ? `${message}\n\n${line}` : message)

/** Whether a reader would see something: what is left of an emptied heading or list is only its marks. */
const holdsSomething = (markdown: string): boolean => markdown
  .replace(/^\s*(?:#{1,6}|\d+[.)])(?=\s|$)/gm, '')
  .replace(/<br\s*\/?>|&nbsp;|\[[ xX]\]|[\s#>*+_~|:-]/g, '') !== ''

/** The text of each block that a text offers, or '' for one that has nothing to show. */
export const offeredTexts = (markdown: string): ReadonlyMap<string, string> =>
  new Map(markdown.includes('kw:synced')
    ? extractSyncedContent(markdown).blocks.map(({ id, markdown: text }) => [id, holdsSomething(text) ? text.trim() : ''])
    : [])

/** What became of the blocks that a text offered: those that are gone or empty now, and those that read otherwise. */
export const offeredDifference = (before: string, after: string): { readonly gone: string[]; readonly changed: string[] } => {
  const now = offeredTexts(after)
  const offered = [...offeredTexts(before)].filter(([, text]) => text)
  return {
    gone: offered.filter(([id]) => !now.get(id)).map(([id]) => id),
    changed: offered.filter(([id, text]) => now.get(id) && now.get(id) !== text).map(([id]) => id),
  }
}
