/** Kept apart from the rest of writing help, which the editor loads before anybody asks for it. */
import { diffWords } from 'diff'

export interface AiChange {
  readonly kind: 'same' | 'removed' | 'added'
  readonly text: string
}

/** Unchanged bits shorter than this between two changes are read as part of them. */
const BETWEEN = 3

/**
 * What a rewrite changes, in whole words and in stretches that can be read: what
 * went, then what came instead. Differences of spacing alone are not shown.
 */
export const changesOf = (before: string, after: string, locale: string): AiChange[] => {
  const parts = diffWords(before, after, { intlSegmenter: new Intl.Segmenter(locale, { granularity: 'word' }) })
  const changes: AiChange[] = []
  let removed = ''
  let added = ''
  const flush = (): void => {
    if (removed) changes.push({ kind: 'removed', text: removed })
    if (added) changes.push({ kind: 'added', text: added })
    removed = added = ''
  }
  for (const [index, part] of parts.entries()) {
    if (part.removed) removed += part.value
    else if (part.added) added += part.value
    else if ((removed || added) && part.value.trim().length < BETWEEN && !part.value.includes('\n') && index < parts.length - 1) {
      removed += part.value
      added += part.value
    } else {
      flush()
      changes.push({ kind: 'same', text: part.value })
    }
  }
  flush()
  return changes
}
