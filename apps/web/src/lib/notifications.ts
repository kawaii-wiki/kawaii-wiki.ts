import type { NotificationView } from './api'
import { formatDate, t, type MessageKey } from './i18n'

const pageMessages: Record<string, MessageKey> = {
  created: 'notificationPageCreated',
  deleted: 'notificationPageDeleted',
  moved: 'notificationPageMoved',
  updated: 'notificationPageUpdated',
}

const reviewMessages: Record<string, MessageKey> = {
  requested: 'notificationReviewRequested',
  approved: 'notificationReviewApproved',
  'changes-requested': 'notificationReviewChangesRequested',
  withdrawn: 'notificationReviewWithdrawn',
  revoked: 'notificationReviewRevoked',
  expiring: 'notificationReviewExpiring',
  expired: 'notificationReviewExpired',
  outdated: 'notificationReviewOutdated',
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/**
 * Notification text in the reader's language. The server also stores a ready-made
 * English sentence, which covers rows written before it recorded these details.
 */
export const notificationMessage = (item: Pick<NotificationView, 'kind' | 'message' | 'payload'>): string => {
  const title = text(item.payload.title)
  if (!title) return item.message
  if (item.kind === 'comment') {
    const author = text(item.payload.author)
    return author ? t('notificationComment', { author, title }) : t('notificationAnonymousComment', { title })
  }
  if (item.kind === 'review') {
    const { until } = item.payload
    const reviewKey = reviewMessages[text(item.payload.event)]
    return reviewKey
      ? t(reviewKey, { title, author: text(item.payload.author) || t('unknown'), date: typeof until === 'number' ? formatDate(until) : '' })
      : item.message
  }
  const key = item.kind === 'page' ? pageMessages[text(item.payload.action)] : undefined
  return key ? t(key, { title }) : item.message
}
