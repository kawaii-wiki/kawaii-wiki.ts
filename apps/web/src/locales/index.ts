import { en } from './en'
import { ja } from './ja'
import type { LocaleMessages } from './types'

/**
 * Every interface language. To add one, copy `en.ts`, translate it, and register
 * it here; the type checker rejects a catalog with missing or unknown keys.
 */
export const locales = {
  en: { name: 'English', messages: en },
  ja: { name: '日本語', messages: ja },
} as const satisfies Record<string, { readonly name: string; readonly messages: LocaleMessages }>

export type Locale = keyof typeof locales
export type { LocaleMessages, Message, MessageKey, PluralMessage } from './types'
