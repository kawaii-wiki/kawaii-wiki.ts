/**
 * The SAML 2.0 service provider. `@node-saml/node-saml` parses the messages and
 * checks signatures, conditions, audience, request ids and replays. This adds
 * what it does not enforce yet (recipient, destination, weak algorithms), ties a
 * response to the browser that asked, and reads the person out of the assertion.
 *
 * Sign-ins start here only. A response that answers no request is refused.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { SAML, ValidateInResponseTo, type CacheProvider, type Profile } from '@node-saml/node-saml'
import { DOMParser } from '@xmldom/xmldom'
import { type AppError, err, ok, unauthorized, validationError } from '@kawaii-wiki/core'
import type { AuthProvider } from '../auth-providers.ts'
import { type SamlProviderEnv, hashToken, samlSource } from './config.ts'
import type { ExchangeStore } from './exchanges.ts'
import { safeRedirectPath } from './redirect.ts'

export interface SamlServiceProvider extends AuthProvider {
  readonly acsUrl: string
  readonly metadataUrl: string
  readonly entityId: string
  metadata(): string
  /**
   * Checks a posted response. The ticket it returns is used up by
   * `handleCallback`, which also asks for the cookie of the browser that started.
   */
  /** `maxNodes` is what a response may hold to be read at all. */
  consumeResponse(samlResponse: string, maxNodes?: number): Promise<SamlResponseResult>
}

export type SamlResponseResult =
  | { readonly ok: true; readonly ticket: string }
  /** For the log. The person is only told that it failed. */
  | { readonly ok: false; readonly reason: string }

/** How long somebody may take at the identity provider. */
export const SAML_REQUEST_TTL_MS = 15 * 60_000
const TICKET_TTL_MS = 2 * 60_000
const MAX_ASSERTION_AGE_MS = 10 * 60_000
export const SAML_MAX_RESPONSE_CHARS = 350_000
/**
 * Elements, attributes and namespace declarations, pieces of text, comments and
 * the like. The signature library takes time that grows with the square of this
 * number, on the one thread that serves everybody, before it can tell that a
 * response is forged.
 */
export const SAML_MAX_NODES = 5000
/** A real response nests about ten deep. Canonicalization copies text once for every level above it. */
const MAX_DEPTH = 32
/**
 * Canonicalization writes a namespace declaration again on every element that
 * uses it, and reads a list of prefixes once for every element, so a long one
 * costs memory and time out of all proportion to its length. Real ones are short.
 */
const MAX_REPEATED_CHARS = 256
/** The library joins the lists of one signature, so they are counted together as well. */
const MAX_PREFIX_LIST_CHARS = 1024
const MAX_GROUPS = 500

const PROTOCOL = 'urn:oasis:names:tc:SAML:2.0:protocol'
const SIGNATURE = 'http://www.w3.org/2000/09/xmldsig#'
const BEARER = 'urn:oasis:names:tc:SAML:2.0:cm:bearer'
const TRANSIENT = 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient'
const ALGORITHMS = new Set([
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha384',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha512',
  'http://www.w3.org/2001/04/xmlenc#sha256',
  'http://www.w3.org/2001/04/xmldsig-more#sha384',
  'http://www.w3.org/2001/04/xmlenc#sha512',
])

/** Where providers put these, when no attribute is configured. */
const EMAIL_ATTRIBUTES = [
  'email', 'mail', 'urn:oid:0.9.2342.19200300.100.1.3',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
]
const NAME_ATTRIBUTES = [
  'displayName', 'name', 'urn:oid:2.16.840.1.113730.3.1.241',
  'http://schemas.microsoft.com/identity/claims/displayname',
  'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
]
const GROUP_ATTRIBUTES = ['groups', 'memberOf', 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups']

const valuesOf = (attributes: Record<string, unknown>, names: readonly string[]): string[] => {
  for (const name of names) {
    if (!Object.hasOwn(attributes, name)) continue
    const raw = attributes[name]
    return (Array.isArray(raw) ? raw : [raw]).filter((value): value is string => typeof value === 'string' && value !== '')
  }
  return []
}

/**
 * More tags and attributes than the limit on nodes allows for: an element has at
 * most two tags and everything else has one mark. It is told from the text, so
 * that such a document is not even parsed.
 */
const hasTooManyMarks = (xml: string, maxNodes: number): boolean => {
  const mark = /<|=\s*["']/g
  let count = 0
  while (count <= 2 * maxNodes && mark.test(xml)) count += 1
  return count > 2 * maxNodes
}

/**
 * Why a document is not one to hand to the signature library, or null. The
 * library works through all of it before it can tell that it is forged, on the
 * one thread that serves everybody.
 */
const refuseShape = (document: Node, maxNodes: number): string | null => {
  const pending = [{ node: document, depth: 0 }]
  let count = 0
  let prefixListChars = 0
  while (pending.length) {
    const { node, depth } = pending.pop()!
    const attributes = (node as Element).attributes
    const attributeCount = attributes?.length ?? 0
    count += 1 + attributeCount
    if (count > maxNodes) return 'too-many-nodes'
    if (depth > MAX_DEPTH) return 'too-deep'
    for (let index = 0; index < attributeCount; index += 1) {
      const { name, value } = attributes.item(index)!
      const repeated = name === 'xmlns' || name.startsWith('xmlns:') || name === 'PrefixList'
      if (repeated && value.length > MAX_REPEATED_CHARS) return 'long-namespace'
      if (name === 'PrefixList') prefixListChars += value.length
      if (prefixListChars > MAX_PREFIX_LIST_CHARS) return 'long-namespace'
    }
    for (let child = node.firstChild; child; child = child.nextSibling) pending.push({ node: child, depth: depth + 1 })
  }
  return null
}

/** Refusals that need no signature check, so they come first. */
const refuseDocument = (xml: string, acsUrl: string, requireDestination: boolean, maxNodes: number): string | null => {
  if (/<!DOCTYPE/i.test(xml)) return 'doctype'
  if (hasTooManyMarks(xml, maxNodes)) return 'too-many-nodes'
  const fail = (): never => { throw new Error('invalid') }
  let root: Element
  let document: Document
  try {
    document = new DOMParser({ errorHandler: { warning: () => {}, error: fail, fatalError: fail } }).parseFromString(xml, 'text/xml')
    root = document.documentElement
    if (root?.localName !== 'Response' || root.namespaceURI !== PROTOCOL) return 'not-a-response'
  } catch {
    return 'not-xml'
  }
  const shape = refuseShape(document, maxNodes)
  if (shape) return shape
  for (const tag of ['SignatureMethod', 'DigestMethod']) {
    const elements = document.getElementsByTagNameNS(SIGNATURE, tag)
    for (let index = 0; index < elements.length; index += 1) {
      if (!ALGORITHMS.has(elements.item(index)!.getAttribute('Algorithm') ?? '')) return 'weak-algorithm'
    }
  }
  const destination = root.getAttribute('Destination')
  if (destination ? destination !== acsUrl : requireDestination) return 'destination'
  return null
}

interface Confirmation {
  readonly $?: { readonly Method?: string }
  readonly SubjectConfirmationData?: ReadonlyArray<{ readonly $?: Record<string, string> }>
}

/** An assertion is for whoever its bearer confirmation names, which has to be this address and still in time. */
const isForThisService = (profile: Profile, acsUrl: string, clockSkewMs: number): boolean => {
  const assertion = (profile.getAssertion?.() as { Assertion?: { Subject?: Array<{ SubjectConfirmation?: Confirmation[] }> } } | undefined)?.Assertion
  return (assertion?.Subject?.[0]?.SubjectConfirmation ?? []).some((confirmation) => {
    const data = confirmation.SubjectConfirmationData?.[0]?.$
    return confirmation.$?.Method === BEARER
      && data?.Recipient === acsUrl
      && Date.parse(data.NotOnOrAfter ?? '') + clockSkewMs > Date.now()
  })
}

interface PendingRequest {
  /** Hash of the cookie of the browser that asked. */
  readonly binding: string
  readonly redirectAfter: string | null
}

interface Ticket extends PendingRequest {
  readonly subject: string
  readonly email: string
  readonly name: string
  readonly groups: readonly string[]
}

const sameHash = (left: string, right: string): boolean =>
  left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right))

const failed = (): AppError => unauthorized('Single sign-on failed')

export const createSamlServiceProvider = (
  config: SamlProviderEnv,
  { publicOrigin, exchanges }: { readonly publicOrigin: string; readonly exchanges: ExchangeStore },
): SamlServiceProvider => {
  const base = `${publicOrigin}/api/auth/saml/${config.id}`
  const acsUrl = `${base}/acs`
  const metadataUrl = `${base}/metadata`
  const entityId = config.spEntityId ?? metadataUrl
  const stateNamespace = `saml-state:${config.id}`
  const ticketNamespace = `saml-ticket:${config.id}`
  const cacheNamespace = `saml-cache:${config.id}`

  /** Request ids and the ids of assertions that were received, shared by all servers. */
  const cacheProvider = (onSave: (key: string) => void = () => {}): CacheProvider => ({
    async saveAsync(key, value) {
      onSave(key)
      await exchanges.put(cacheNamespace, key, value, SAML_REQUEST_TTL_MS)
      return { createdAt: Date.now(), value }
    },
    getAsync: (key) => exchanges.get(cacheNamespace, key),
    async removeAsync(key) {
      if (key !== null) await exchanges.remove(cacheNamespace, key)
      return key
    },
    consumeAsync: (key) => exchanges.take(cacheNamespace, key),
    saveIfAbsentAsync: (key, value, expiresAtMs) =>
      exchanges.put(cacheNamespace, key, value, Math.max(0, expiresAtMs - Date.now())),
  })

  const serviceProvider = (cache: CacheProvider = cacheProvider()): SAML => new SAML({
    callbackUrl: acsUrl,
    entryPoint: config.entryPoint,
    issuer: entityId,
    audience: entityId,
    idpIssuer: config.idpIssuer,
    idpCert: [...config.idpCerts],
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: SAML_REQUEST_TTL_MS,
    rejectReplayedAssertions: true,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: config.wantResponseSigned,
    acceptedClockSkewMs: config.clockSkewMs,
    maxAssertionAgeMs: MAX_ASSERTION_AGE_MS,
    identifierFormat: null,
    disableRequestedAuthnContext: true,
    cacheProvider: cache,
  })

  return {
    id: config.id,
    label: config.label,
    kind: 'saml',
    acsUrl,
    metadataUrl,
    entityId,

    metadata() {
      return serviceProvider().generateServiceProviderMetadata(null)
    },

    async startLogin(redirectAfter) {
      await exchanges.purge()
      let requestId: string | null = null
      const url = await serviceProvider(cacheProvider((key) => { requestId = key })).getAuthorizeUrlAsync('', {})
      if (!requestId) return err(validationError('Single sign-on failed', 'provider'))
      const browserBinding = randomBytes(32).toString('base64url')
      const pending: PendingRequest = { binding: hashToken(browserBinding), redirectAfter: safeRedirectPath(redirectAfter) }
      await exchanges.put(stateNamespace, requestId, JSON.stringify(pending), SAML_REQUEST_TTL_MS)
      return ok({ url, browserBinding })
    },

    async consumeResponse(samlResponse, maxNodes = SAML_MAX_NODES) {
      const refuse = (reason: string): SamlResponseResult => ({ ok: false, reason })
      if (samlResponse.length > SAML_MAX_RESPONSE_CHARS) return refuse('too-large')
      const xml = Buffer.from(samlResponse, 'base64').toString('utf8')
      const refused = refuseDocument(xml, acsUrl, config.wantResponseSigned, maxNodes)
      if (refused) return refuse(refused)

      let profile: Profile
      try {
        const result = await serviceProvider().validatePostResponseAsync({ SAMLResponse: samlResponse })
        if (result.loggedOut || !result.profile) return refuse('not-a-login')
        profile = result.profile
      } catch (error) {
        // The library's messages name what was wrong, not who it was about.
        return refuse(error instanceof Error ? error.message.slice(0, 200) : 'invalid')
      }

      const requestId = typeof profile.inResponseTo === 'string' ? profile.inResponseTo : null
      if (!requestId) return refuse('unsolicited')
      if (profile.issuer !== config.idpIssuer) return refuse('issuer')
      if (!isForThisService(profile, acsUrl, config.clockSkewMs)) return refuse('recipient')

      const attributes = (profile.attributes ?? {}) as Record<string, unknown>
      let subject: string
      if (config.subjectAttribute) {
        const values = valuesOf(attributes, [config.subjectAttribute])
        if (values.length !== 1) return refuse('no-subject')
        subject = values[0]!
      } else {
        if (profile.nameIDFormat === TRANSIENT) return refuse('transient-name-id')
        subject = profile.nameID ?? ''
      }
      if (!subject) return refuse('no-subject')

      const emails = valuesOf(attributes, config.emailAttribute ? [config.emailAttribute] : EMAIL_ATTRIBUTES)
      if (emails.length > 1) return refuse('more-than-one-email')
      const email = emails[0] ?? (!config.emailAttribute && profile.nameID?.includes('@') ? profile.nameID : '')
      const names = valuesOf(attributes, config.nameAttribute ? [config.nameAttribute] : NAME_ATTRIBUTES)
      const groups = valuesOf(attributes, config.groupsAttribute ? [config.groupsAttribute] : GROUP_ATTRIBUTES)

      const pending = await exchanges.take(stateNamespace, requestId)
      if (!pending) return refuse('unknown-request')
      const ticket = randomBytes(32).toString('base64url')
      const content: Ticket = {
        ...JSON.parse(pending) as PendingRequest,
        subject,
        email,
        name: names[0] ?? '',
        // Only the mapped groups matter, and they are few.
        groups: groups.filter((group) => config.groupMap.has(group) || config.roleMap.has(group)).slice(0, MAX_GROUPS),
      }
      await exchanges.put(ticketNamespace, ticket, JSON.stringify(content), TICKET_TTL_MS)
      return { ok: true, ticket }
    },

    async handleCallback({ ticket, binding }) {
      const value = ticket ? await exchanges.take(ticketNamespace, ticket) : null
      if (!value) return err(failed())
      const content = JSON.parse(value) as Ticket
      if (!binding || !sameHash(hashToken(binding), content.binding)) return err(failed())
      return ok({
        providerId: config.id,
        providerKind: 'saml',
        subject: content.subject,
        email: content.email,
        name: content.name,
        emailVerified: true,
        allowRegistration: config.allowRegistration,
        defaultRole: config.defaultRole,
        directory: { source: samlSource(config.id), policy: config, groups: content.groups },
        redirectAfter: content.redirectAfter,
      })
    },
  } satisfies SamlServiceProvider
}
