import { describe, expect, test } from 'vitest'
import { movePreview } from '@/test/spaces'
import { isInsideItself, moveEffects, parentFolder, pathInFolder, pathInSpace } from './pageMove'

describe('page moves', () => {
  test('keeps the last segment when a page changes folder', () => {
    expect(pathInFolder('docs/guide/setup', 'help')).toBe('help/setup')
    expect(pathInFolder('docs/guide/setup', '/help/')).toBe('help/setup')
    expect(pathInFolder('docs/guide/setup', '')).toBe('setup')
    expect(pathInFolder('team/連絡先', parentFolder('team/連絡先'))).toBe('team/連絡先')
  })

  test('recognises a page moved below itself, not a sibling with the same start', () => {
    expect(isInsideItself('docs', 'docs/sub/docs')).toBe(true)
    expect(isInsideItself('docs', 'docs-old/docs')).toBe(false)
  })

  test('keeps the rest of the path when the space changes', () => {
    expect(pathInSpace('docs/guide/setup', 'team')).toBe('team/guide/setup')
    expect(pathInSpace('docs/setup', '')).toBe('setup')
    expect(pathInSpace('about', 'team')).toBe('team/about')
  })

  test('a move within a space only says what becomes of the old address', () => {
    expect(moveEffects(movePreview('docs/a', 'docs/b'), (key) => key).map(({ text }) => text)).toEqual(['The old address leads to the new one.'])
  })

  test('a move into a personal space names what others lose', () => {
    const texts = moveEffects(movePreview('docs/a', '~0123456789abcdef/a', {
      links: { rewritten: [], redirected: [], broken: [{ path: 'docs/b', title: 'B' }, { path: 'docs/c', title: 'C' }], toPersonal: [], redirects: false },
      access: { gainReading: 0, loseReading: 1, gainEditing: 0, loseEditing: 0, publicBefore: false, publicAfter: false },
      endedRows: [{ path: 'docs/a', title: 'A' }],
    }), (key) => key.startsWith('~') ? 'My notes' : key).map(({ text }) => text)
    expect(texts).toEqual([
      'The space changes from docs to My notes.',
      '1 person can no longer read it.',
      '1 page stops being a row of its Base, and its values there are deleted.',
      'The links in 2 other pages lead nowhere afterwards.',
      'The old address stops working.',
    ])
  })
})
