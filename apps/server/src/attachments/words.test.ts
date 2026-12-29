import { describe, expect, test } from 'bun:test'
import { containsWords, queryWords, wordsOf } from './words.ts'

const matches = (text: string, term: string): boolean => containsWords(wordsOf(text), queryWords(term))

describe('words of attachments', () => {
  test('splits text the same way every time', () => {
    expect(wordsOf('Hello, WORLD! naïve ＡＢＣ')).toBe('hello world naive abc')
    expect(wordsOf('契約書 第3条')).toBe('契約 約書 書 第 3 条')
    expect(wordsOf('snake_case.pdf')).toBe('snake case pdf')
    expect(wordsOf(' … --- ')).toBe('')
    expect(wordsOf('a'.repeat(1_000))).toBe('a'.repeat(64))
  })

  test('finds the beginning of words, and Japanese anywhere', () => {
    expect(matches('annual report', 'rep')).toBe(true)
    expect(matches('annual report', 'annual rep')).toBe(true)
    expect(matches('annual report', 'port')).toBe(false)
    expect(matches('annual big report', 'annual report')).toBe(false)
    for (const term of ['契', '書', '契約', '約書', '契約書', '書の', 'の第3', '3条']) expect({ term, found: matches('契約書の第3条', term) }).toEqual({ term, found: true })
    for (const term of ['契書', '書約', '第4']) expect({ term, found: matches('契約書の第3条', term) }).toEqual({ term, found: false })
  })

  test('width, case and Latin accents make no difference, voicing marks do', () => {
    expect(matches('ﾃﾞｰﾀﾍﾞｰｽ', 'データ')).toBe(true)
    expect(matches('Café', 'CAFE')).toBe(true)
    expect(matches('かき', 'がき')).toBe(false)
    // Decomposed, as macOS writes file names.
    expect(matches('ガイド'.normalize('NFD'), 'ガイド')).toBe(true)
  })

  test('a term without letters or digits has no words', () => {
    expect(queryWords('%_*"')).toEqual([])
  })
})
