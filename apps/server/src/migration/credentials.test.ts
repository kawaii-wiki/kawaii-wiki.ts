import { describe, expect, test } from 'bun:test'
import { createContentRedactor, createCredentialBox, createRedactor } from './credentials.ts'

describe('stored credentials', () => {
  const box = createCredentialBox('server secret')
  const secrets = { user: 'someone@example.com', token: 'ATATT-very/secret+value=' }

  test('are encrypted, each time differently', () => {
    const sealed = box.seal('job', secrets)
    expect(sealed).not.toContain('secret')
    expect(sealed).not.toContain('someone')
    expect(sealed).not.toBe(box.seal('job', secrets))
    expect(box.open('job', sealed)).toEqual(secrets)
  })

  test('are of no use in another job, with another secret, or changed', () => {
    const sealed = box.seal('job', secrets)
    expect(() => box.open('other', sealed)).toThrow('cannot be decrypted')
    expect(() => createCredentialBox('another').open('job', sealed)).toThrow('cannot be decrypted')
    const parts = sealed.split('.')
    parts[2] = `${parts[2]!.startsWith('A') ? 'B' : 'A'}${parts[2]!.slice(1)}`
    expect(() => box.open('job', parts.join('.'))).toThrow('cannot be decrypted')
    parts[3] = parts[3]!.slice(0, 4)
    expect(() => box.open('job', parts.join('.'))).toThrow('cannot be decrypted')
    expect(() => box.open('job', '')).toThrow('cannot be decrypted')
  })

  test('disappear from texts in every form in which they are sent', () => {
    const redact = createRedactor(secrets)
    const basic = Buffer.from(`${secrets.user}:${secrets.token}`).toString('base64')
    const text = [
      `Failed for ${secrets.token}`, `https://example.com/?q=${encodeURIComponent(secrets.token)}`, `authorization: Basic ${basic}`,
      JSON.stringify({ token: secrets.token }), Buffer.from(secrets.token).toString('base64url'),
    ].join('\n')
    const redacted = redact(text)
    for (const form of [secrets.token, encodeURIComponent(secrets.token), basic, Buffer.from(secrets.token).toString('base64url')]) {
      expect(redacted).not.toContain(form)
    }
    expect(redacted).toContain('Failed for [redacted]')
  })

  test('are recognised by their place when nobody has named them', () => {
    const redact = createRedactor()
    expect(redact('GET https://me:pass@example.com/a?access_token=abc123&page=2')).toBe('GET https://[redacted]@example.com/a?access_token=[redacted]&page=2')
    expect(redact('Authorization: Bearer abcdef123456')).toBe('Authorization: Bearer [redacted]')
    expect(redact('Basic knowledge and bearer bonds')).toBe('Basic knowledge and bearer bonds')
  })

  test('are removed from content without touching what only looks like one', () => {
    const redact = createContentRedactor(secrets)
    expect(redact(`Call /api?token=EXAMPLE, not ${secrets.token}`)).toBe('Call /api?token=EXAMPLE, not [redacted]')
  })
})
