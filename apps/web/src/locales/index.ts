import { en } from './en'
import { ja } from './ja'
import { en as serverErrors, type LocaleServerErrors } from './serverErrors/en'
import { ja as jaServerErrors } from './serverErrors/ja'
import type { LocaleMessages } from './types'

/**
 * Every interface language. To add one, copy `ja.ts` and `serverErrors/ja.ts`,
 * translate them, and register them here; the type checker rejects a catalog
 * with missing or unknown keys. `serverErrors` is what the server says in English.
 */
export const locales = {
  en: { name: 'English', messages: en, serverErrors: Object.fromEntries(serverErrors.map((text) => [text, text])) as LocaleServerErrors },
  ja: { name: '日本語', messages: ja, serverErrors: jaServerErrors },
} as const satisfies Record<string, {
  readonly name: string
  readonly messages: LocaleMessages
  readonly serverErrors: LocaleServerErrors
}>

export type Locale = keyof typeof locales
export type { LocaleMessages, Message, MessageKey, PluralMessage } from './types'
