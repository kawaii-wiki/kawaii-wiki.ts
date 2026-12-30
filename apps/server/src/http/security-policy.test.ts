import { describe, expect, test } from 'bun:test'
import { shellSecurityPolicy } from './security-policy.ts'

const settings = { drawioUrl: '', embedFrameHosts: [] as string[], customHeadHtml: '' }

describe('security policy of the wiki pages', () => {
  test('frames the video players only, until an administrator allows more', () => {
    expect(shellSecurityPolicy(settings)).toBe(
      "frame-src 'self' https://www.youtube-nocookie.com https://player.twitch.tv https://clips.twitch.tv; object-src 'none'; base-uri 'self'",
    )
    const policy = shellSecurityPolicy({
      ...settings,
      drawioUrl: 'https://draw.example.com/editor/',
      embedFrameHosts: ['player.vimeo.com', '*.example.org'],
    })
    expect(policy).toContain('https://player.vimeo.com https://*.example.org https://draw.example.com; ')
    expect(policy).not.toContain('/editor')
  })

  test('is left out when an administrator added scripts of their own', () => {
    expect(shellSecurityPolicy({ ...settings, customHeadHtml: '<script src="https://tags.example.com/a.js"></script>' })).toBeNull()
  })
})
