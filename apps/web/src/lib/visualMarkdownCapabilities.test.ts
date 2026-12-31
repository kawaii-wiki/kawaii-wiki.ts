import { describe, expect, test } from 'vitest'
import { t } from './i18n'
import { unsupportedVisualMarkdownFeatures } from './visualMarkdownCapabilities'

describe('what the visual editor cannot edit', () => {
  test('a list after an empty line is not a nested list', () => {
    expect(unsupportedVisualMarkdownFeatures('## Notices\n\n- one\n- two\n\n1. first\n')).toEqual([])
  })

  test('an indented item is', () => {
    expect(unsupportedVisualMarkdownFeatures('- one\n  - two\n')).toEqual([t('rawNestedLists')])
  })
})
