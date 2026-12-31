/**
 * `<img>`, `<video>` and download links cannot send the token that `lib/api` puts
 * on its requests, so the server also gives the browser a cookie that reads files
 * and does nothing else. This keeps it in step with the stored token.
 */
import { readonly, ref } from 'vue'

/** The half of the cookie that scripts can delete. Without it the server refuses the other half. */
const LIVE_COOKIE = 'kawaii_asset_live'

const changes = ref(0)
/** Goes up when the server has answered, so that a picture that was asked for too early can load again. */
export const assetSessionChanges = readonly(changes)

/** Navigation waits for the answer, so a server that gives none is left alone after this. */
const ANSWER_MS = 10_000

let settled: Promise<void> = Promise.resolve()

/** Once this resolves, the pictures of what is shown next can be asked for. */
export const assetSessionSettled = (): Promise<void> => settled

/** Stops the cookie at once, also when the server cannot be reached. */
export const dropAssetSession = (): void => {
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${LIVE_COOKIE}=; Path=/assets; Max-Age=0; SameSite=Strict${secure}`
}

/** Asked of the page's own address, which is where the addresses of pictures lead. */
const ask = async (token: string | null): Promise<void> => {
  await fetch(new URL('/api/auth/asset-session', window.location.origin), {
    signal: AbortSignal.timeout(ANSWER_MS),
    ...(token ? { method: 'POST', headers: { authorization: `Bearer ${token}` } } : { method: 'DELETE' }),
  })
}

/**
 * Brings the cookie in line with the token that `current` returns: asks for one,
 * or has it taken away. One request at a time, and again when the token changed
 * while the server was answering, so that an old session never comes back.
 */
export const syncAssetSession = (current: () => string | null): Promise<void> => {
  settled = settled.then(async () => {
    for (;;) {
      const token = current()
      // A wiki that cannot be reached leaves pictures missing until the next try, and nothing else.
      await ask(token).catch(() => {})
      if (current() === token) break
      dropAssetSession()
    }
    changes.value += 1
  })
  return settled
}
