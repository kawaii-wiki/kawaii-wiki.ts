import { t } from '@/lib/i18n'
import { localizeServerError } from '@/lib/serverErrors'

export interface FriendlyErrorInput {
  readonly kind?: string
  readonly status?: number
  readonly message?: string
  readonly field?: string
}

// A request that does not fit the API's schema is answered with JSON for developers.
const details = (message?: string): string =>
  message && !message.startsWith('{') ? ` ${t('errorDetails', { details: message })}` : ''

export const friendlyErrorMessage = (error: FriendlyErrorInput): string => {
  const specific = error.message && localizeServerError(error.message)
  if (specific) return specific
  if (error.kind === 'validation' || error.status === 422) {
    return `${t('errorValidation')}${details(error.message)}`
  }
  if (error.kind === 'unauthorized' || error.status === 401) return t('errorUnauthorized')
  if (error.kind === 'forbidden' || error.status === 403) return t('errorForbidden')
  if (error.kind === 'not_found' || error.status === 404) return t('errorNotFound')
  if (error.kind === 'conflict' || error.status === 409) return t('errorConflict')
  if (error.kind === 'rate_limited' || error.status === 429) return t('errorRateLimited')
  if (error.kind === 'internal' || (error.status ?? 0) >= 500) return t('errorInternal')
  return `${t('errorUnknown')}${details(error.message)}`
}

/** True for a 409: the caller knows whether that means a taken path or a newer version. */
export const isConflict = (error: unknown): boolean =>
  error instanceof Error && 'kind' in error && error.kind === 'conflict'

export const friendlyError = (error: unknown): string =>
  error instanceof Error
    ? error.message || friendlyErrorMessage({})
    : friendlyErrorMessage({ message: String(error ?? '') })
