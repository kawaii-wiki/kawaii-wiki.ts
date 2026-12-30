/**
 * SAML, LDAP and SCIM settings. They come from the environment only, like the
 * OIDC providers, so that keys and passwords are never stored in the database or
 * sent to a browser. A setting that would be unsafe or cannot work stops the
 * start with a message that names it.
 */
import { createHash, createPublicKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { type Role, normalizePath } from '@kawaii-wiki/core'
import { FilterParser } from 'ldapts'

type EnvSource = Record<string, string | undefined>

const ROLES: readonly string[] = ['admin', 'editor', 'viewer'] satisfies Role[]

/** How accounts of one source are matched, made and mapped to groups and roles. */
export interface DirectoryPolicy {
  readonly emailDomains: readonly string[]
  /** Whether a sign-in may be linked to an existing account that has its address. */
  readonly linkByEmail: boolean
  readonly allowRegistration: boolean
  readonly defaultRole: Role
  /** Name of a group at the source to the key of a wiki group. */
  readonly groupMap: ReadonlyMap<string, string>
  readonly roleMap: ReadonlyMap<string, Role>
}

export interface SamlProviderEnv extends DirectoryPolicy {
  readonly id: string
  readonly label: string
  readonly entryPoint: string
  readonly idpIssuer: string
  /** PEM certificates or public keys. More than one while the provider rotates its key. */
  readonly idpCerts: readonly string[]
  readonly spEntityId: string | null
  readonly wantResponseSigned: boolean
  readonly clockSkewMs: number
  readonly emailAttribute: string | null
  readonly nameAttribute: string | null
  readonly groupsAttribute: string | null
  /** Instead of the NameID, the attribute that names the person for good. */
  readonly subjectAttribute: string | null
  readonly warnings: readonly IdentityWarning[]
}

export interface LdapProviderEnv extends DirectoryPolicy {
  readonly id: string
  readonly label: string
  readonly url: string
  readonly startTls: boolean
  readonly tlsVerify: boolean
  readonly caCert: string | null
  readonly bindDn: string | null
  readonly bindPassword: string | null
  readonly baseDn: string
  readonly userFilter: string
  readonly uniqueAttribute: string
  readonly emailAttribute: string
  readonly nameAttribute: string
  readonly groupBaseDn: string | null
  readonly groupFilter: string
  readonly groupNameAttribute: string
  readonly syncIntervalMs: number
  readonly maxDeactivations: number
  readonly timeoutMs: number
  readonly warnings: readonly IdentityWarning[]
}

export interface ScimEnv extends DirectoryPolicy {
  /** SHA-256 of the accepted tokens: the current one, and the previous one during a rotation. */
  readonly tokenHashes: readonly string[]
  readonly adoptExisting: boolean
  /** The `auth_accounts` provider whose sign-ins are linked to provisioned accounts in advance. */
  readonly linkProvider: string | null
  readonly linkAttribute: 'externalId' | 'userName'
  readonly warnings: readonly IdentityWarning[]
}

export interface IdentityEnv {
  readonly saml: readonly SamlProviderEnv[]
  readonly ldap: readonly LdapProviderEnv[]
  readonly scim: ScimEnv | null
}

export type IdentityWarning =
  | 'ldap-plaintext'
  | 'ldap-unverified-tls'
  | 'saml-unsigned-response'
  | 'saml-certificate-expired'
  | 'link-by-email'
  | 'admin-role-map'

export const NO_IDENTITY: IdentityEnv = { saml: [], ldap: [], scim: null }

export const SCIM_SOURCE = 'scim'
export const samlSource = (id: string): string => `saml:${id}`
export const ldapSource = (id: string): string => `ldap:${id}`

/** Groups that roles decide, so no source may map onto them. */
const BUILT_IN_GROUPS = new Set(['admins', 'editors', 'viewers', 'guests'])

export const isBuiltInGroup = (key: string): boolean => BUILT_IN_GROUPS.has(key)

/** Names of LDAP and SCIM groups are compared without case, as those protocols do. */
export const caselessName = (name: string): string =>
  // The Kelvin, Angstrom and Ohm signs would turn into the letters that they look like.
  /[\u212A\u212B\u2126]/.test(name) ? name : name.normalize('NFC').toLowerCase()

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

const text = (source: EnvSource, key: string): string | null => source[key]?.trim() || null

const required = (source: EnvSource, key: string): string => {
  const value = text(source, key)
  if (!value) throw new Error(`${key} is required.`)
  return value
}

const flag = (source: EnvSource, key: string, fallback: boolean): boolean => {
  const value = text(source, key)?.toLowerCase()
  if (!value) return fallback
  if (value === 'true' || value === '1' || value === 'yes') return true
  if (value === 'false' || value === '0' || value === 'no') return false
  throw new Error(`${key} must be true or false.`)
}

const integer = (source: EnvSource, key: string, fallback: number, max: number): number => {
  const value = text(source, key)
  if (value === null) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) {
    throw new Error(`${key} must be a whole number from 0 to ${max}.`)
  }
  return parsed
}

const role = (source: EnvSource, key: string): Role => {
  const value = text(source, key) ?? 'viewer'
  if (!ROLES.includes(value)) throw new Error(`${key} must be admin, editor or viewer.`)
  return value as Role
}

const emailDomains = (source: EnvSource, key: string): readonly string[] => {
  const domains = required(source, key).split(',').map((domain) => domain.trim().toLowerCase()).filter(Boolean)
  const invalid = domains.find((domain) => !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain))
  if (invalid || !domains.length) throw new Error(`${key} must list domain names, such as example.com.`)
  return domains
}

/** `name=value;name=value`. The last `=` parts them, so a name may be a distinguished name. */
const pairs = (source: EnvSource, key: string): ReadonlyArray<readonly [string, string]> =>
  (text(source, key) ?? '').split(';').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const at = entry.lastIndexOf('=')
    const name = entry.slice(0, at).trim()
    const value = entry.slice(at + 1).trim()
    if (at < 1 || !name || !value) throw new Error(`${key} must be written as name=value;name=value.`)
    return [name, value] as const
  })

const groupMap = (source: EnvSource, key: string, nameKey: (name: string) => string): ReadonlyMap<string, string> =>
  new Map(pairs(source, key).map(([name, value]) => {
    if (normalizePath(value) !== value || value.includes('/') || value.length > 80) {
      throw new Error(`${key}: "${value}" is not a group key. Use lowercase letters, digits and hyphens.`)
    }
    if (isBuiltInGroup(value)) throw new Error(`${key} cannot map onto "${value}"; use the role map to give roles.`)
    return [nameKey(name), value]
  }))

const roleMap = (source: EnvSource, key: string, nameKey: (name: string) => string): ReadonlyMap<string, Role> =>
  new Map(pairs(source, key).map(([name, value]) => {
    if (!ROLES.includes(value)) throw new Error(`${key}: "${value}" is not admin, editor or viewer.`)
    return [nameKey(name), value as Role]
  }))

const policyWarnings = (policy: DirectoryPolicy): IdentityWarning[] => [
  ...(policy.linkByEmail ? ['link-by-email' as const] : []),
  ...([...policy.roleMap.values()].includes('admin') ? ['admin-role-map' as const] : []),
]

const directoryPolicy = (source: EnvSource, prefix: string, nameKey: (name: string) => string): DirectoryPolicy => ({
  emailDomains: emailDomains(source, `${prefix}EMAIL_DOMAINS`),
  linkByEmail: flag(source, `${prefix}LINK_BY_EMAIL`, false),
  allowRegistration: flag(source, `${prefix}ALLOW_REGISTRATION`, true),
  defaultRole: role(source, `${prefix}DEFAULT_ROLE`),
  groupMap: groupMap(source, `${prefix}GROUP_MAP`, nameKey),
  roleMap: roleMap(source, `${prefix}ROLE_MAP`, nameKey),
})

/** PEM from the setting or from the file that `_FILE` names. `\n` stands for a line break. */
const pem = (source: EnvSource, key: string): string | null => {
  const file = text(source, `${key}_FILE`)
  const value = text(source, key) ?? (file ? readFileSync(file, 'utf8') : null)
  return value?.replace(/\\n/g, '\n').trim() || null
}

const PEM_BLOCK = /-----BEGIN (CERTIFICATE|PUBLIC KEY)-----[\s\S]+?-----END \1-----/g

const signingKeys = (source: EnvSource, key: string, now: number): { certs: string[]; expired: boolean } => {
  const value = pem(source, key)
  if (!value) throw new Error(`${key} is required.`)
  const certs = value.match(PEM_BLOCK) ?? []
  if (!certs.length) throw new Error(`${key} must be a PEM certificate or public key.`)
  let expired = false
  for (const cert of certs) {
    try {
      if (cert.includes('BEGIN CERTIFICATE')) expired ||= Date.parse(new X509Certificate(cert).validTo) <= now
      else createPublicKey(cert)
    } catch {
      throw new Error(`${key} holds a block that is not a certificate or public key.`)
    }
  }
  return { certs, expired }
}

const isLoopback = (hostname: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(hostname)

/** https, or http on this machine for trying things out. */
const secureUrl = (value: string, key: string): string => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${key} must be a URL.`)
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw new Error(`${key} must use https.`)
  }
  return value
}

const providerId = (source: EnvSource, key: string, fallback: string): string => {
  const id = (text(source, key) ?? fallback).toLowerCase()
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) throw new Error(`${key} must be up to 64 lowercase letters, digits, "-" or "_".`)
  return id
}

/** The unnumbered provider when it is enabled, then `PREFIX_1_`, `PREFIX_2_` and so on. */
const prefixes = (source: EnvSource, name: 'SAML' | 'LDAP'): ReadonlyArray<{ prefix: string; fallbackId: string }> => {
  const numbered = new Set<number>()
  for (const key of Object.keys(source)) {
    const match = new RegExp(`^${name}_(\\d+)_`).exec(key)
    if (match) numbered.add(Number(match[1]))
  }
  const fallback = name.toLowerCase()
  return [
    ...(flag(source, `${name}_ENABLED`, false) ? [{ prefix: `${name}_`, fallbackId: fallback }] : []),
    ...[...numbered].sort((a, b) => a - b).map((index) => ({ prefix: `${name}_${index}_`, fallbackId: `${fallback}-${index}` })),
  ]
}

const samlProvider = (source: EnvSource, prefix: string, fallbackId: string, publicOrigin: string): SamlProviderEnv => {
  // Responses are posted back to this origin, so it has to be the real one and protected.
  secureUrl(publicOrigin, 'PUBLIC_ORIGIN')
  const id = providerId(source, `${prefix}PROVIDER_ID`, fallbackId)
  const { certs, expired } = signingKeys(source, `${prefix}IDP_CERT`, Date.now())
  const policy = directoryPolicy(source, prefix, (name) => name)
  const wantResponseSigned = flag(source, `${prefix}WANT_RESPONSE_SIGNED`, true)
  return {
    ...policy,
    id,
    label: text(source, `${prefix}PROVIDER_LABEL`) ?? 'SAML',
    entryPoint: secureUrl(required(source, `${prefix}IDP_SSO_URL`), `${prefix}IDP_SSO_URL`),
    idpIssuer: required(source, `${prefix}IDP_ENTITY_ID`),
    idpCerts: certs,
    spEntityId: text(source, `${prefix}SP_ENTITY_ID`),
    wantResponseSigned,
    clockSkewMs: integer(source, `${prefix}CLOCK_SKEW_SECONDS`, 60, 300) * 1000,
    emailAttribute: text(source, `${prefix}EMAIL_ATTRIBUTE`),
    nameAttribute: text(source, `${prefix}NAME_ATTRIBUTE`),
    groupsAttribute: text(source, `${prefix}GROUPS_ATTRIBUTE`),
    subjectAttribute: text(source, `${prefix}SUBJECT_ATTRIBUTE`),
    warnings: [
      ...(wantResponseSigned ? [] : ['saml-unsigned-response' as const]),
      ...(expired ? ['saml-certificate-expired' as const] : []),
      ...policyWarnings(policy),
    ],
  }
}

const attribute = (source: EnvSource, key: string, fallback: string): string => {
  const value = text(source, key) ?? fallback
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(value)) throw new Error(`${key} must be the name of an attribute.`)
  return value
}

const ldapFilter = (source: EnvSource, key: string, fallback: string, placeholders: readonly string[]): string => {
  const filter = text(source, key) ?? fallback
  if (!placeholders.some((placeholder) => filter.includes(placeholder))) {
    throw new Error(`${key} must contain ${placeholders.join(' or ')}.`)
  }
  try {
    FilterParser.parseString(placeholders.reduce((result, placeholder) => result.replaceAll(placeholder, 'x'), filter))
  } catch {
    throw new Error(`${key} is not an LDAP filter.`)
  }
  return filter
}

const ldapProvider = (source: EnvSource, prefix: string, fallbackId: string): LdapProviderEnv => {
  const urlKey = `${prefix}URL`
  const url = required(source, urlKey)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${urlKey} must be an ldap:// or ldaps:// URL.`)
  }
  if (parsed.protocol !== 'ldap:' && parsed.protocol !== 'ldaps:') throw new Error(`${urlKey} must be an ldap:// or ldaps:// URL.`)
  if (parsed.username || parsed.password) throw new Error(`${urlKey} must not contain a name or password.`)

  const startTls = flag(source, `${prefix}STARTTLS`, false)
  if (startTls && parsed.protocol === 'ldaps:') throw new Error(`${prefix}STARTTLS is for ldap:// URLs; ldaps:// is encrypted already.`)
  const tlsVerify = !flag(source, `${prefix}TLS_SKIP_VERIFY`, false)
  const plaintext = parsed.protocol === 'ldap:' && !startTls
  if ((plaintext || !tlsVerify) && !flag(source, `${prefix}ALLOW_INSECURE`, false)) {
    throw new Error(plaintext
      ? `${urlKey} would send passwords unencrypted. Use ldaps://, set ${prefix}STARTTLS=true, or set ${prefix}ALLOW_INSECURE=true.`
      : `${prefix}TLS_SKIP_VERIFY lets anyone pose as the directory. Set ${prefix}CA_CERT instead, or set ${prefix}ALLOW_INSECURE=true.`)
  }

  const bindDn = text(source, `${prefix}BIND_DN`)
  // Not trimmed: a password may begin or end with a space.
  const bindPassword = source[`${prefix}BIND_PASSWORD`] || null
  // A name without a password is an anonymous bind that looks like a signed-in one.
  if (bindDn && !bindPassword) throw new Error(`${prefix}BIND_PASSWORD is required with ${prefix}BIND_DN.`)
  if (!bindDn && bindPassword) throw new Error(`${prefix}BIND_DN is required with ${prefix}BIND_PASSWORD.`)

  const policy = directoryPolicy(source, prefix, caselessName)
  const groupBaseDn = text(source, `${prefix}GROUP_BASE_DN`)
  if (!groupBaseDn && (policy.groupMap.size || policy.roleMap.size)) {
    throw new Error(`${prefix}GROUP_BASE_DN is required to map groups or roles.`)
  }
  return {
    ...policy,
    id: providerId(source, `${prefix}PROVIDER_ID`, fallbackId),
    label: text(source, `${prefix}PROVIDER_LABEL`) ?? 'LDAP',
    url,
    startTls,
    tlsVerify,
    caCert: pem(source, `${prefix}CA_CERT`),
    bindDn,
    bindPassword,
    baseDn: required(source, `${prefix}BASE_DN`),
    userFilter: ldapFilter(source, `${prefix}USER_FILTER`, '(uid={{username}})', ['{{username}}']),
    uniqueAttribute: attribute(source, `${prefix}UNIQUE_ATTRIBUTE`, 'entryUUID'),
    emailAttribute: attribute(source, `${prefix}EMAIL_ATTRIBUTE`, 'mail'),
    nameAttribute: attribute(source, `${prefix}NAME_ATTRIBUTE`, 'displayName'),
    groupBaseDn,
    groupFilter: ldapFilter(source, `${prefix}GROUP_FILTER`, '(member={{dn}})', ['{{dn}}', '{{username}}']),
    groupNameAttribute: attribute(source, `${prefix}GROUP_NAME_ATTRIBUTE`, 'cn'),
    syncIntervalMs: integer(source, `${prefix}SYNC_INTERVAL_MINUTES`, 0, 10_080) * 60_000,
    maxDeactivations: integer(source, `${prefix}SYNC_MAX_DEACTIVATIONS`, 10, 100_000),
    timeoutMs: Math.max(1, integer(source, `${prefix}TIMEOUT_SECONDS`, 10, 120)) * 1000,
    warnings: [
      ...(plaintext ? ['ldap-plaintext' as const] : []),
      ...(!tlsVerify ? ['ldap-unverified-tls' as const] : []),
      ...policyWarnings(policy),
    ],
  }
}

const MIN_SCIM_TOKEN_LENGTH = 32

const scimEnv = (source: EnvSource, linkTargets: ReadonlyMap<string, string>): ScimEnv | null => {
  if (!flag(source, 'SCIM_ENABLED', false)) return null
  const tokens = [required(source, 'SCIM_TOKEN'), ...(text(source, 'SCIM_PREVIOUS_TOKEN') ? [text(source, 'SCIM_PREVIOUS_TOKEN')!] : [])]
  if (tokens.some((token) => token.length < MIN_SCIM_TOKEN_LENGTH)) {
    throw new Error(`SCIM_TOKEN and SCIM_PREVIOUS_TOKEN must be at least ${MIN_SCIM_TOKEN_LENGTH} characters. "openssl rand -base64 32" makes one.`)
  }
  const linkId = text(source, 'SCIM_LINK_PROVIDER')?.toLowerCase() ?? null
  if (linkId && !linkTargets.has(linkId)) throw new Error(`SCIM_LINK_PROVIDER "${linkId}" is not a configured sign-in provider.`)
  const linkAttribute = text(source, 'SCIM_LINK_ATTRIBUTE') ?? 'externalId'
  if (linkAttribute !== 'externalId' && linkAttribute !== 'userName') throw new Error('SCIM_LINK_ATTRIBUTE must be externalId or userName.')
  const policy: DirectoryPolicy = {
    emailDomains: emailDomains(source, 'SCIM_EMAIL_DOMAINS'),
    linkByEmail: false,
    allowRegistration: true,
    defaultRole: role(source, 'SCIM_DEFAULT_ROLE'),
    groupMap: groupMap(source, 'SCIM_GROUP_MAP', caselessName),
    roleMap: roleMap(source, 'SCIM_ROLE_MAP', caselessName),
  }
  if (new Set(policy.groupMap.values()).size !== policy.groupMap.size) {
    throw new Error('SCIM_GROUP_MAP cannot map two groups onto one wiki group.')
  }
  return {
    ...policy,
    tokenHashes: tokens.map(hashToken),
    adoptExisting: flag(source, 'SCIM_ADOPT_EXISTING', false),
    linkProvider: linkId ? linkTargets.get(linkId)! : null,
    linkAttribute,
    warnings: policyWarnings(policy),
  }
}

export const loadIdentityEnv = (source: EnvSource, oidcIds: readonly string[], publicOrigin: string): IdentityEnv => {
  const saml = prefixes(source, 'SAML').map(({ prefix, fallbackId }) => samlProvider(source, prefix, fallbackId, publicOrigin))
  const ldap = prefixes(source, 'LDAP').map(({ prefix, fallbackId }) => ldapProvider(source, prefix, fallbackId))
  const ids = [...oidcIds, ...saml.map(({ id }) => id), ...ldap.map(({ id }) => id)]
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index)
  if (duplicate) throw new Error(`Two sign-in providers have the id "${duplicate}".`)
  const linkTargets = new Map([
    ...oidcIds.map((id) => [id, id] as const),
    ...saml.map(({ id }) => [id, samlSource(id)] as const),
    ...ldap.map(({ id }) => [id, ldapSource(id)] as const),
  ])
  return { saml, ldap, scim: scimEnv(source, linkTargets) }
}
