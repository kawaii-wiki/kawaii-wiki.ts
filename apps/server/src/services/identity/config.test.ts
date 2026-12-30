import { describe, expect, test } from 'bun:test'
import { generateKeys } from './saml-test-support.ts'
import { caselessName, loadIdentityEnv } from './config.ts'

const ORIGIN = 'https://wiki.example.com'
const load = (source: Record<string, string>, origin = ORIGIN) => loadIdentityEnv(source, ['google'], origin)

const ldap = {
  LDAP_ENABLED: 'true',
  LDAP_URL: 'ldaps://directory.example.com',
  LDAP_BASE_DN: 'ou=people,dc=example,dc=com',
  LDAP_EMAIL_DOMAINS: 'example.com',
}

const saml = {
  SAML_ENABLED: 'true',
  SAML_IDP_SSO_URL: 'https://idp.example.com/sso',
  SAML_IDP_ENTITY_ID: 'https://idp.example.com',
  SAML_IDP_CERT: generateKeys().publicKey,
  SAML_EMAIL_DOMAINS: 'example.com',
}

const scim = { SCIM_ENABLED: 'true', SCIM_TOKEN: 'x'.repeat(32), SCIM_EMAIL_DOMAINS: 'example.com' }

describe('identity settings', () => {
  test('are off unless they are asked for', () => {
    expect(load({})).toEqual({ saml: [], ldap: [], scim: null })
  })

  test('refuse a directory connection that others could read or pose as', () => {
    expect(() => load({ ...ldap, LDAP_URL: 'ldap://directory.example.com' })).toThrow('unencrypted')
    expect(() => load({ ...ldap, LDAP_TLS_SKIP_VERIFY: 'true' })).toThrow('pose as the directory')
    const plain = load({ ...ldap, LDAP_URL: 'ldap://directory.example.com', LDAP_ALLOW_INSECURE: 'true' })
    expect(plain.ldap[0]!.warnings).toEqual(['ldap-plaintext'])
    expect(load({ ...ldap, LDAP_TLS_SKIP_VERIFY: 'true', LDAP_ALLOW_INSECURE: 'true' }).ldap[0]!.warnings).toEqual(['ldap-unverified-tls'])
    const startTls = load({ ...ldap, LDAP_URL: 'ldap://directory.example.com', LDAP_STARTTLS: 'true' })
    expect(startTls.ldap[0]!.warnings).toEqual([])
  })

  test('refuse a half-given search account and filters that cannot work', () => {
    expect(() => load({ ...ldap, LDAP_BIND_DN: 'cn=svc' })).toThrow('LDAP_BIND_PASSWORD')
    expect(() => load({ ...ldap, LDAP_BIND_PASSWORD: 'secret' })).toThrow('LDAP_BIND_DN')
    expect(() => load({ ...ldap, LDAP_URL: 'ldaps://user:secret@directory.example.com' })).toThrow('must not contain')
    expect(() => load({ ...ldap, LDAP_USER_FILTER: '(uid=ann)' })).toThrow('{{username}}')
    expect(() => load({ ...ldap, LDAP_USER_FILTER: '(uid={{username}}' })).toThrow('not an LDAP filter')
    expect(() => load({ ...ldap, LDAP_GROUP_MAP: 'staff=staff' })).toThrow('LDAP_GROUP_BASE_DN')
  })

  test('require the domains that may sign in', () => {
    expect(() => load({ ...ldap, LDAP_EMAIL_DOMAINS: '' })).toThrow('LDAP_EMAIL_DOMAINS')
    expect(() => load({ ...saml, SAML_EMAIL_DOMAINS: '*.example.com' })).toThrow('domain names')
    expect(() => load({ ...scim, SCIM_EMAIL_DOMAINS: '' })).toThrow('SCIM_EMAIL_DOMAINS')
  })

  test('require HTTPS and a key for SAML', () => {
    expect(load(saml).saml[0]).toMatchObject({ id: 'saml', wantResponseSigned: true, clockSkewMs: 60_000, warnings: [] })
    expect(() => load(saml, 'http://wiki.example.com')).toThrow('PUBLIC_ORIGIN')
    expect(() => load({ ...saml, SAML_IDP_SSO_URL: 'http://idp.example.com/sso' })).toThrow('https')
    expect(() => load({ ...saml, SAML_IDP_CERT: 'not a key' })).toThrow('PEM')
    expect(() => load({ ...saml, SAML_CLOCK_SKEW_SECONDS: '3600' })).toThrow('from 0 to 300')
    expect(load({ ...saml, SAML_WANT_RESPONSE_SIGNED: 'false' }).saml[0]!.warnings).toEqual(['saml-unsigned-response'])
  })

  test('never let a group map give the built-in groups', () => {
    for (const key of ['admins', 'editors', 'viewers', 'guests']) {
      expect(() => load({ ...saml, SAML_GROUP_MAP: `Staff=${key}` })).toThrow('role map')
    }
    expect(() => load({ ...saml, SAML_GROUP_MAP: 'Staff=Not A Key' })).toThrow('not a group key')
    expect(load({ ...saml, SAML_ROLE_MAP: 'Wiki admins=admin' }).saml[0]!.warnings).toEqual(['admin-role-map'])
  })

  test('keep provider ids apart', () => {
    expect(() => load({ ...saml, SAML_PROVIDER_ID: 'google' })).toThrow('Two sign-in providers')
    expect(() => load({ ...saml, ...ldap, SAML_PROVIDER_ID: 'corp', LDAP_PROVIDER_ID: 'corp' })).toThrow('Two sign-in providers')
  })

  test('require a long SCIM token and keep only its hash', () => {
    expect(() => load({ ...scim, SCIM_TOKEN: 'short' })).toThrow('at least 32')
    expect(() => load({ ...scim, SCIM_PREVIOUS_TOKEN: 'short' })).toThrow('at least 32')
    expect(() => load({ ...scim, SCIM_LINK_PROVIDER: 'nothing' })).toThrow('not a configured')
    expect(() => load({ ...scim, SCIM_GROUP_MAP: 'a=one;b=one' })).toThrow('two groups onto one')
    expect(JSON.stringify(load(scim))).not.toContain(scim.SCIM_TOKEN)
    expect(load({ ...scim, ...saml, SCIM_LINK_PROVIDER: 'saml' }).scim!.linkProvider).toBe('saml:saml')
  })

  test('compare directory names without case, but not by signs that look like letters', () => {
    expect(caselessName('Finance')).toBe(caselessName('FINANCE'))
    expect(caselessName('Caf\u00e9')).toBe(caselessName('cafe\u0301'))
    expect(caselessName('\u212Aeys')).not.toBe(caselessName('Keys'))
  })
})
