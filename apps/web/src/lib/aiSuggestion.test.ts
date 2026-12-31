import { describe, expect, test } from 'vitest'
import { changesOf } from './aiChanges'
import { addedWhereApplied, aimAt, applySuggestion, targetOf } from './aiSuggestion'

const selected = { whole: false, from: 4, text: 'two' }

describe('addedWhereApplied', () => {
  // The page keeps "![a](ADDRESS tail)" as text, and the visual editor draws it as a picture.
  const page = 'See https://good.example/i.png and ![a](PLACE) here.'
  const target = { whole: false, from: page.indexOf('PLACE'), text: 'PLACE' }
  const added = (written: string) => addedWhereApplied(page, target, 'replace', { edited: written, written, asked: '' })

  // A browser drops the tab, so the address is named as it would be asked for.
  test.each([[' ', ' '], ['\t', '']])('refuses what only the visual editor would load: an address followed by %j and more', (gap, read) => {
    expect(added(`https://good.example/i.png${gap}SECRET`)).toContain(`https://good.example/i.png${read}SECRET`)
  })

  test('refuses an address that a tab hides from the eye', () => {
    expect(added('/\t/evil.example/?d=S')).toContain('//evil.example/?d=S')
    expect(added('ht\ttps://evil.example/x')).toContain('https://evil.example/x')
  })

  test('lets an address of the page stand in the picture', () => {
    expect(added('https://good.example/i.png')).toEqual([])
    expect(added('words only')).toEqual([])
  })
})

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

  test('inserts after the paragraph, list or code block that holds the selection, not into it', () => {
    const at = (content: string, text: string) => applySuggestion(content, { whole: false, from: content.indexOf(text), text }, 'x', 'insert')
    expect(at('one two three\n\nrest', 'two')).toBe('one two three\n\nx\n\nrest')
    expect(at('- a\n- b\n\nrest', 'a')).toBe('- a\n- b\n\nx\n\nrest')
    expect(at('```\ncode\n\nmore\n```\nrest', 'code')).toBe('```\ncode\n\nmore\n```\nrest\n\nx')
  })

  test('takes a selection without a place only where it can be told apart', () => {
    expect(targetOf('one two three', { from: -1, text: 'two' })).toEqual({ target: { whole: false, from: 4, text: 'two' }, selectionUnused: false })
    expect(targetOf('two two', { from: -1, text: 'two' })).toEqual({ target: { whole: true, from: 0, text: 'two two' }, selectionUnused: true })
    expect(targetOf('text', null)).toEqual({ target: { whole: true, from: 0, text: 'text' }, selectionUnused: false })
  })

  test('finds the Markdown behind words selected as they read, marks included', () => {
    const page = '## Steps\n\n- Take the **red** key\n- Open [the box](/docs/box) slowly\n\nDone.\n'
    const sent = (selected: string) => targetOf(page, { from: -1, text: selected }).target.text
    expect(sent('Take the red key\nOpen the box slowly')).toBe('- Take the **red** key\n- Open [the box](/docs/box) slowly')
    expect(sent('red key')).toBe('red** key')
    expect(sent('Steps')).toBe('## Steps')
  })

  test('appends to a page that changed meanwhile, but does not replace it', () => {
    const target = { whole: true, from: 0, text: 'old' }
    expect(applySuggestion('newer', target, 'x', 'insert')).toBe('newer\n\nx')
    expect(applySuggestion('newer', target, 'x', 'replace')).toBeNull()
  })

  test('shows a change as what went and what came, not as scattered pieces', () => {
    expect(changesOf('We will go to the office.', 'We go to the office.', 'en').filter(({ kind }) => kind !== 'same'))
      .toEqual([{ kind: 'removed', text: 'will ' }])
    const changed = changesOf('登録していただくようお願いいたします。', '登録してください。', 'ja')
    expect(changed.filter(({ kind }) => kind === 'removed')).toHaveLength(1)
    expect(changed.filter(({ kind }) => kind === 'added')).toHaveLength(1)
    expect(changesOf('a\nb', 'a\n\nb', 'en').every(({ kind }) => kind === 'same')).toBe(true)
  })

  test('inserts after what was sent, as a paragraph of its own', () => {
    expect(applySuggestion('a\n\nb', { whole: false, from: 0, text: 'a' }, 'x\n', 'insert')).toBe('a\n\nx\n\nb')
    expect(applySuggestion('a\n', { whole: true, from: 0, text: 'a\n' }, 'x', 'insert')).toBe('a\n\nx')
    expect(applySuggestion('', { whole: true, from: 0, text: '' }, 'x', 'insert')).toBe('x')
  })

  test('aims at the page as it is now, and keeps a part that is held while it is still there', () => {
    const held = { whole: false, from: 4, text: 'two' }
    expect(aimAt('one two three', null, held)).toBeNull()
    expect(aimAt('one three', null, held)?.target).toEqual({ whole: true, from: 0, text: 'one three' })
    expect(aimAt('one two four', null, { whole: true, from: 0, text: 'one two' })?.target.text).toBe('one two four')
    expect(aimAt('one two three', { from: -1, text: 'three' }, held)?.target.text).toBe('three')
  })
})
