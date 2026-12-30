import { describe, expect, test } from 'vitest'
import { applySuggestion } from './aiSuggestion'

const selected = { whole: false, from: 4, text: 'two' }

describe('applySuggestion', () => {
  test('replaces the selected text where it is, also after text before it moved', () => {
    expect(applySuggestion('one two three', selected, '2', 'replace')).toBe('one 2 three')
    expect(applySuggestion('new. one two three', selected, '2', 'replace')).toBe('new. one 2 three')
  })

  test('changes nothing when the sent text is gone or cannot be told apart', () => {
    expect(applySuggestion('one 2wo three', selected, '2', 'replace')).toBeNull()
    expect(applySuggestion('xx two two', { ...selected, from: 0 }, '2', 'replace')).toBeNull()
  })

  test('replaces the whole page only when it is as it was sent', () => {
    const page = { whole: true, from: 0, text: 'all of it' }
    expect(applySuggestion('all of it', page, 'new', 'replace')).toBe('new')
    expect(applySuggestion('all of it, and more', page, 'new', 'replace')).toBeNull()
    expect(applySuggestion('typed meanwhile', { whole: true, from: 0, text: '' }, 'new', 'replace')).toBeNull()
  })

  test('inserts after what was sent, as a paragraph of its own', () => {
    expect(applySuggestion('a\n\nb', { whole: false, from: 0, text: 'a' }, 'x\n', 'insert')).toBe('a\n\nx\n\nb')
    expect(applySuggestion('a\n', { whole: true, from: 0, text: 'a\n' }, 'x', 'insert')).toBe('a\n\nx')
    expect(applySuggestion('', { whole: true, from: 0, text: '' }, 'x', 'insert')).toBe('x')
  })
})
