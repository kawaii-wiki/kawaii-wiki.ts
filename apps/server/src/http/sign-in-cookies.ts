/**
 * Cookies that tie a sign-in through a provider to the browser that asked for
 * it. Without them a link from somebody else could sign a person in to that
 * somebody's account: the provider's way back to the wiki, or
 * `/_login#token=…` itself.
 */
import { timingSafeEqual } from 'node:crypto'
import { hashToken } from '../services/identity/config.ts'

export const secureOrigin = (url: string): boolean => url.startsWith('https:')

type SignInCookie = 'sso' | 'oidc' | 'handover'

/** `__Host-` keeps a sibling subdomain from setting it, which browsers only allow over HTTPS. */
const cookieName = (secure: boolean, what: SignInCookie): string => `${secure ? '__Host-' : ''}kawaii_${what}`

export const signInCookie = (secure: boolean, what: SignInCookie, value: string, maxAge: number): string =>
  `${cookieName(secure, what)}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`

export const signInCookieValue = (request: Request, secure: boolean, what: SignInCookie): string | undefined => {
  const prefix = `${cookieName(secure, what)}=`
  return request.headers.get('cookie')?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(prefix))?.slice(prefix.length)
}

/** As long as the state is good for. */
const STATE_SECONDS = 600
/** So that sign-ins begun in a few tabs do not undo one another. */
const REMEMBERED_STATES = 5

const startedStates = (request: Request, secure: boolean): string[] =>
  signInCookieValue(request, secure, 'oidc')?.split('.') ?? []

export const rememberState = (request: Request, secure: boolean, state: string): string => signInCookie(
  secure, 'oidc', [hashToken(state), ...startedStates(request, secure)].slice(0, REMEMBERED_STATES).join('.'), STATE_SECONDS,
)

export const startedState = (request: Request, secure: boolean, state: string): boolean =>
  startedStates(request, secure).includes(hashToken(state))

/** Long enough for the sign-in page to load on a slow line. */
const HAND_OVER_SECONDS = 120

/** Goes out with the redirect that carries the session token to the sign-in page. */
export const handOverCookie = (secure: boolean, token: string): string =>
  signInCookie(secure, 'handover', hashToken(token), HAND_OVER_SECONDS)

/**
 * The kind of cookie that shows the server handed this token to this browser, or
 * undefined. `secure` lists the kinds in use here.
 */
export const handOverKind = (request: Request, secure: readonly boolean[], token: string): boolean | undefined => {
  const expected = Buffer.from(hashToken(token))
  return secure.find((kind) => {
    const given = Buffer.from(signInCookieValue(request, kind, 'handover') ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
}
