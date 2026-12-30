/** A SAML identity provider for tests, with a key made for the run. */
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { SignedXml } from 'xml-crypto'

export const IDP_ENTITY_ID = 'https://idp.example.com/metadata'
export const IDP_SSO_URL = 'https://idp.example.com/sso'

const SHA256 = { signature: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', digest: 'http://www.w3.org/2001/04/xmlenc#sha256' }
export const SHA1 = { signature: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1', digest: 'http://www.w3.org/2000/09/xmldsig#sha1' }
const EXCLUSIVE = 'http://www.w3.org/2001/10/xml-exc-c14n#'
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature'

export const generateKeys = () => generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

export interface AssertionValues {
  readonly requestId: string | null
  readonly acsUrl: string
  readonly audience: string
  readonly issuer?: string
  readonly nameId?: string
  readonly nameIdFormat?: string
  readonly attributes?: Record<string, readonly string[]>
  readonly recipient?: string
  readonly destination?: string | null
  /** Seconds from now. */
  readonly notBefore?: number
  readonly notOnOrAfter?: number
}

const escapeXml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const id = (): string => `_${randomBytes(16).toString('hex')}`
const at = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString()

export const assertionXml = ({
  requestId,
  acsUrl,
  audience,
  issuer = IDP_ENTITY_ID,
  nameId = 'subject-ann',
  nameIdFormat = 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent',
  attributes = { email: ['ann@example.com'], displayName: ['Ann'] },
  recipient = acsUrl,
  notBefore = -30,
  notOnOrAfter = 300,
}: AssertionValues, assertionId = id()): string => {
  const inResponseTo = requestId === null ? '' : ` InResponseTo="${requestId}"`
  const statements = Object.entries(attributes).map(([name, values]) => `<saml:Attribute Name="${escapeXml(name)}">${values
    .map((value) => `<saml:AttributeValue>${escapeXml(value)}</saml:AttributeValue>`).join('')}</saml:Attribute>`).join('')
  return `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${assertionId}" Version="2.0" IssueInstant="${at(0)}">`
    + `<saml:Issuer>${issuer}</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="${nameIdFormat}">${nameId}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">`
    + `<saml:SubjectConfirmationData${inResponseTo} NotOnOrAfter="${at(notOnOrAfter)}" Recipient="${recipient}"/>`
    + `</saml:SubjectConfirmation></saml:Subject>`
    + `<saml:Conditions NotBefore="${at(notBefore)}" NotOnOrAfter="${at(notOnOrAfter)}">`
    + `<saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
    + `<saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${id()}"><saml:AuthnContext>`
    + `<saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>`
    + `</saml:AuthnContext></saml:AuthnStatement>`
    + `<saml:AttributeStatement>${statements}</saml:AttributeStatement>`
    + `</saml:Assertion>`
}

export const responseXml = (values: AssertionValues, assertion: string): string => {
  const destination = values.destination === undefined ? values.acsUrl : values.destination
  return `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"`
    + ` ID="${id()}" Version="2.0" IssueInstant="${at(0)}"`
    + `${destination === null ? '' : ` Destination="${destination}"`}`
    + `${values.requestId === null ? '' : ` InResponseTo="${values.requestId}"`}>`
    + `<saml:Issuer>${values.issuer ?? IDP_ENTITY_ID}</saml:Issuer>`
    + `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`
    + assertion
    + `</samlp:Response>`
}

export const signElement = (
  xml: string,
  element: 'Response' | 'Assertion',
  privateKey: string,
  algorithm: typeof SHA256 = SHA256,
  prefixes: string[] = [],
): string => {
  const xpath = element === 'Response' ? `/*[local-name(.)='Response']` : `//*[local-name(.)='Assertion']`
  const signer = new SignedXml({ privateKey, signatureAlgorithm: algorithm.signature, canonicalizationAlgorithm: EXCLUSIVE })
  signer.addReference({ xpath, transforms: [ENVELOPED, EXCLUSIVE], digestAlgorithm: algorithm.digest, inclusiveNamespacesPrefixList: prefixes })
  signer.computeSignature(xml, { location: { reference: `${xpath}/*[local-name(.)='Issuer']`, action: 'after' } })
  return signer.getSignedXml()
}

export interface Signing {
  readonly response?: boolean
  readonly assertion?: boolean
  readonly algorithm?: typeof SHA256
  /** Namespaces for the signature to carry along, as some providers ask. */
  readonly prefixes?: string[]
}

export const signedResponse = (
  values: AssertionValues,
  privateKey: string,
  { response = true, assertion = true, algorithm = SHA256, prefixes }: Signing = {},
): string => {
  let xml = responseXml(values, assertionXml(values))
  if (assertion) xml = signElement(xml, 'Assertion', privateKey, algorithm, prefixes)
  if (response) xml = signElement(xml, 'Response', privateKey, algorithm, prefixes)
  return xml
}
