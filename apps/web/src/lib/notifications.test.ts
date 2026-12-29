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

  test('falls back to the stored sentence for older rows and unknown kinds', () => {
    setLocale('ja')
    expect(notificationMessage({ kind: 'page', message: 'Home was updated', payload: { action: 'updated' } })).toBe('Home was updated')
    expect(notificationMessage({ kind: 'page', message: 'Home was archived', payload: { action: 'archived', title: 'Home' } })).toBe('Home was archived')
  })
})
