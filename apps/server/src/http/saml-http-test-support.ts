/** A whole SAML sign-in against the app, as a browser and a provider do it. */
import { inflateRawSync } from 'node:zlib'
import { type AssertionValues, signedResponse } from '../services/identity/saml-test-support.ts'
import type { Wiki } from './identity-test-support.ts'

/** The session token, or null when the sign-in was refused. */
export const samlSignIn = async (wiki: Wiki, privateKey: string, more: Partial<AssertionValues> = {}): Promise<string | null> => {
  const started = await wiki.send('GET', '/api/auth/saml/start')
  const url = new URL(started.headers.get('location')!)
  const request = inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest')!, 'base64')).toString('utf8')
  const origin = wiki.env.auth.publicOrigin
  const xml = signedResponse({
    requestId: /\sID="([^"]+)"/.exec(request)![1]!,
    acsUrl: `${origin}/api/auth/saml/saml/acs`,
    audience: `${origin}/api/auth/saml/saml/metadata`,
    ...more,
  }, privateKey)
  const received = await wiki.send('POST', '/api/auth/saml/saml/acs', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ SAMLResponse: Buffer.from(xml).toString('base64') }).toString(),
  })
  const next = received.headers.get('location')!
  if (!next.startsWith('/api/')) return null
  const done = await wiki.send('GET', next, { headers: { cookie: started.headers.get('set-cookie')!.split(';')[0]! } })
  return /#token=(.+)$/.exec(done.headers.get('location')!)?.[1] ?? null
}
