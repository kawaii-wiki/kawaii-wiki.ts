import type { NotificationView } from './api'
import { t, type MessageKey } from './i18n'

const pageMessages: Record<string, MessageKey> = {
  created: 'notificationPageCreated',
  deleted: 'notificationPageDeleted',
  moved: 'notificationPageMoved',
  updated: 'notificationPageUpdated',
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
  const key = item.kind === 'page' ? pageMessages[text(item.payload.action)] : undefined
  return key ? t(key, { title }) : item.message
}
