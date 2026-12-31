import { describe, expect, test } from 'vitest'
import { t } from './i18n'
import { unsupportedVisualMarkdownFeatures } from './visualMarkdownCapabilities'

describe('what the visual editor cannot edit', () => {
  test('a list after an empty line is not a nested list', () => {
    expect(unsupportedVisualMarkdownFeatures('## Notices\n\n- one\n- two\n\n1. first\n')).toEqual([])
  })

  test('a block of another page is a card here, not source', () => {
    expect(unsupportedVisualMarkdownFeatures('```synced\npage: 0b1f3c1a-2f3e-4f7b-9d1a-5a3f9c2b7e11\nblock: abcd1234\n```\n')).toEqual([])
  })

  test('an indented item is', () => {
    expect(unsupportedVisualMarkdownFeatures('- one\n  - two\n')).toEqual([t('rawNestedLists')])
  })
})
