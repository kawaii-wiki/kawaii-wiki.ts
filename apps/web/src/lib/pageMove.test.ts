import { describe, expect, test } from 'vitest'
import { isInsideItself, parentFolder, pathInFolder } from './pageMove'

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
})
