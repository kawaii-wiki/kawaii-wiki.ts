/** An OpenID provider that answers in place of the network. Restore `fetch` after using it. */
import { generateKeyPairSync, sign } from 'node:crypto'

export const ISSUER = 'https://id.example.com'

/** An OpenID provider whose code is the nonce of the request that it answers. */
export const openIdProvider = (): void => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` })
    }
    if (input === `${ISSUER}/jwks`) return Response.json({ keys: [publicKey.export({ format: 'jwk' })] })
    const nonce = (init!.body as URLSearchParams).get('code')
    const claims = { iss: ISSUER, sub: 'mallory', aud: 'wiki', exp: Date.now() / 1000 + 60, nonce, email: 'mallory@example.com' }
    const data = `${part({ alg: 'RS256' })}.${part(claims)}`
    return Response.json({ id_token: `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}` })
  }) as unknown as typeof fetch
}
