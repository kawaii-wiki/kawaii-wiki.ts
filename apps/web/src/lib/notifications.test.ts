import { afterEach, describe, expect, test } from 'vitest'
import { setLocale } from './i18n'
import { notificationMessage } from './notifications'

describe('notification text', () => {
  afterEach(() => setLocale('en'))

  test('is written in the reader language from the recorded details', () => {
    setLocale('ja')
    expect(notificationMessage({ kind: 'page', message: 'Home was updated', payload: { action: 'updated', title: 'Home' } })).toBe('「Home」が更新されました')
    expect(notificationMessage({ kind: 'comment', message: 'Aoi commented on Home', payload: { title: 'Home', author: 'Aoi' } })).toContain('Aoi')
    expect(notificationMessage({ kind: 'comment', message: 'Someone commented on Home', payload: { title: 'Home', author: null } })).not.toContain('Someone')
  })

  test('names what happened to a review, and when an approval ends', () => {
    const until = Date.UTC(2030, 0, 2)
    const review = (payload: Record<string, unknown>) =>
      notificationMessage({ kind: 'review', message: 'stored', payload: { title: 'Guide', author: null, until: null, ...payload } })
    expect(review({ event: 'requested', author: 'Aoi' })).toBe('Aoi asks you to review Guide')
    expect(review({ event: 'expired', until })).toContain('2030')
    expect(review({ event: 'something new' })).toBe('stored')
  })

  test('falls back to the stored sentence for older rows and unknown kinds', () => {
    setLocale('ja')
    expect(notificationMessage({ kind: 'page', message: 'Home was updated', payload: { action: 'updated' } })).toBe('Home was updated')
    expect(notificationMessage({ kind: 'page', message: 'Home was archived', payload: { action: 'archived', title: 'Home' } })).toBe('Home was archived')
  })
})
