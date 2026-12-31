/**
 * The cookie that lets a browser load files for a signed-in reader. `<img>`,
 * `<video>` and download links cannot send the `Authorization` header that the
 * web app puts on its other requests.
 *
 * It signs in `GET` and `HEAD` of `/assets/*` and nothing else, so no request
 * that changes something is ever made with a cookie. It does not hold the session
 * token, which works on the whole API: it names the session, signed with a key of
 * its own, and the account is asked on every request, as for the token.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export interface AssetSession {
  readonly userId: string
  /** When the session was signed in. Ending the sessions of an account refuses older ones. */
  readonly sessionAt: number
  /** In seconds, as `exp` of the session token. */
  readonly expiresAt: number
}

/** `HttpOnly`: which session is reading. */
const SESSION_COOKIE = 'kawaii_asset'
/**
 * Goes with it, and scripts can delete it. The web app does so the moment somebody
 * signs out, which therefore holds also when the server cannot be reached. It is
 * random and kept nowhere else, so what was deleted cannot be made again.
 */
const LIVE_COOKIE = 'kawaii_asset_live'

const attributes = (maxAge: number, secure: boolean): string =>
  `SameSite=Strict; Path=/assets; Max-Age=${maxAge}${secure ? '; Secure' : ''}`

/** All of them: a parent domain can set a cookie of the same name. */
const cookieValues = (request: Request, name: string): string[] =>
  (request.headers.get('cookie') ?? '').split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1))

/**
 * Whether a page of another origin asks, to show or read the file itself.
 * `SameSite=Strict` stops other sites, but not a neighbouring subdomain. Browsers
 * send `Origin` with a cross-origin `fetch`, and `Sec-Fetch-*` over HTTPS. A
 * person who follows a link sees the file, and the page with the link gets nothing.
 */
const fromAnotherOrigin = (request: Request): boolean => {
  if (request.headers.has('origin')) return true
  const site = request.headers.get('sec-fetch-site')
  if (site === null || site === 'same-origin' || site === 'none') return false
  return request.headers.get('sec-fetch-mode') !== 'navigate' || request.headers.get('sec-fetch-dest') !== 'document'
}

export const createAssetSessions = (secret: string) => {
  const key = createHmac('sha256', secret).update('kawaii-wiki asset session').digest()
  const signatureOf = (payload: string): string => createHmac('sha256', key).update(payload).digest('base64url')
  const hashOf = (live: string): string => createHash('sha256').update(live).digest('base64url')

  const sign = ({ userId, sessionAt, expiresAt }: AssetSession, live: string): string => {
    const payload = Buffer.from(JSON.stringify([userId, sessionAt, expiresAt, hashOf(live)])).toString('base64url')
    return `${payload}.${signatureOf(payload)}`
  }

  /** What a signed value says, when one of the `live` values is the other half of it. */
  const verify = (value: string, live: readonly string[]): AssetSession | null => {
    const [payload, signature, ...rest] = value.split('.')
    if (!payload || !signature || rest.length) return null
    const expected = Buffer.from(signatureOf(payload))
    const given = Buffer.from(signature)
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    const [userId, sessionAt, expiresAt, liveHash] = JSON.parse(Buffer.from(payload, 'base64url').toString()) as [string, number, number, string]
    if (!live.some((half) => hashOf(half) === liveHash)) return null
    return expiresAt * 1000 > Date.now() ? { userId, sessionAt, expiresAt } : null
  }

  return {
    /** The values of `Set-Cookie`, good for as long as the session token. */
    cookies(session: AssetSession, secure: boolean): string[] {
      const live = randomBytes(32).toString('base64url')
      const value = sign(session, live)
      const rest = attributes(Math.max(0, session.expiresAt - Math.floor(Date.now() / 1000)), secure)
      return [`${SESSION_COOKIE}=${value}; HttpOnly; ${rest}`, `${LIVE_COOKIE}=${live}; ${rest}`]
    },

    clearedCookies(secure: boolean): string[] {
      return [`${SESSION_COOKIE}=; HttpOnly; ${attributes(0, secure)}`, `${LIVE_COOKIE}=; ${attributes(0, secure)}`]
    },

    /** The session that the cookies of this request name. The caller asks whether it still holds. */
    read(request: Request): AssetSession | null {
      if (fromAnotherOrigin(request)) return null
      const live = cookieValues(request, LIVE_COOKIE)
      for (const value of cookieValues(request, SESSION_COOKIE)) {
        const session = verify(value, live)
        if (session) return session
      }
      return null
    },
  }
}

export type AssetSessions = ReturnType<typeof createAssetSessions>
