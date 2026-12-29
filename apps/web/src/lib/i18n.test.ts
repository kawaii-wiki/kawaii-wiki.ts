import { describe, expect, test } from 'vitest'
import { formatDate, setLocale, t } from './i18n'

describe('i18n', () => {
  test('translates the proof locale', () => {
    setLocale('ja')

    expect(t('save')).toBe('保存')
    expect(t('updated', { date: '2026/07/05' })).toBe('更新 2026/07/05')
    expect(document.documentElement.lang).toBe('ja')
  })

  test('chooses the plural form of the active language', () => {
    setLocale('en')
    expect([0, 1, 2].map((count) => t('searchResultCount', { count }))).toEqual(['0 results', '1 result', '2 results'])

    setLocale('ja')
    expect([1, 2].map((count) => t('searchResultCount', { count }))).toEqual(['1件', '2件'])
  })

  test('formats dates with the viewer locale', () => {
    setLocale('en')
    expect(formatDate(Date.UTC(2026, 6, 5))).toContain('2026')

    setLocale('ja')
    expect(formatDate(Date.UTC(2026, 6, 5))).toContain('2026')
  })
})
