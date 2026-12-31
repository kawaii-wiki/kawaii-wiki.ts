import { computed, ref } from 'vue'
import type { DateFormatStyle } from '@kawaii-wiki/core'
export type { DateFormatStyle } from '@kawaii-wiki/core'
import { locales, type Locale, type Message, type MessageKey } from '@/locales'
export type { Locale, MessageKey } from '@/locales'
import { readMigratedStorage, writeStorage } from './storage'

const localeStorageKey = 'kawaii-wiki.ts:locale'

export type MessageValues = Readonly<Record<string, string | number>>

const supportedLocales = Object.keys(locales) as Locale[]

/** Interface languages for the language picker, each named in its own language. */
export const localeOptions = supportedLocales.map((value) => ({ value, label: locales[value].name }))

const normalizeLocale = (value: string | null | undefined): Locale | null => {
  const lang = value?.trim().toLowerCase().split('-')[0]
  return supportedLocales.includes(lang as Locale) ? lang as Locale : null
}

const readBrowserLocale = (): Locale => {
  if (typeof window === 'undefined') return 'en'
  const stored = normalizeLocale(readMigratedStorage(localeStorageKey, ['ts-wiki-locale']))
  if (stored) return stored
  return normalizeLocale(window.navigator.language) ?? 'en'
}

const applyDocumentLocale = (locale: Locale): void => {
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}

const currentLocale = ref<Locale>(readBrowserLocale())
applyDocumentLocale(currentLocale.value)
const dateSettings = ref<{
  locale: string
  timezone: string
  dateFormat: DateFormatStyle
}>({
  locale: 'und',
  timezone: 'UTC',
  dateFormat: 'medium',
})

/** The interface language. For site-configured dates use `formatDate` instead. */
export const activeLocale = (): Locale => currentLocale.value

export const setLocale = (next: Locale): void => {
  currentLocale.value = next
  applyDocumentLocale(next)
  writeStorage(localeStorageKey, next)
}

const messageFor = (locale: Locale, key: MessageKey): Message | undefined =>
  (locales[locale].messages as Partial<Record<MessageKey, Message>>)[key]

const selectForm = (locale: Locale, message: Message, count: number): string =>
  typeof message === 'string' ? message : message[new Intl.PluralRules(locale).select(count)] ?? message.other

/** Translate `key`; a plural message picks its form from `values.count`. */
export const t = (key: MessageKey, values: MessageValues = {}): string => {
  const locale = currentLocale.value
  const localized = messageFor(locale, key)
  if (localized === undefined && typeof console !== 'undefined') console.warn(`[i18n] Missing ${locale} message: ${key}`)
  const template = localized === undefined
    ? selectForm('en', messageFor('en', key) ?? key, Number(values.count))
    : selectForm(locale, localized, Number(values.count))
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''))
}

export const setDateFormatSettings = (settings: {
  readonly defaultLocale?: string
  readonly timezone?: string
  readonly dateFormat?: DateFormatStyle
}): void => {
  dateSettings.value = {
    locale: settings.defaultLocale || 'und',
    timezone: settings.timezone || 'UTC',
    dateFormat: settings.dateFormat ?? 'medium',
  }
}

const dateLocale = (): string =>
  dateSettings.value.locale && dateSettings.value.locale !== 'und' ? dateSettings.value.locale : currentLocale.value

export const formatDate = (value: number | Date): string =>
  new Intl.DateTimeFormat(dateLocale(), {
    dateStyle: dateSettings.value.dateFormat,
    timeZone: dateSettings.value.timezone,
  }).format(new Date(value))

export const formatDateTime = (value: number | Date): string =>
  new Intl.DateTimeFormat(dateLocale(), {
    dateStyle: dateSettings.value.dateFormat,
    timeStyle: 'short',
    timeZone: dateSettings.value.timezone,
  }).format(new Date(value))

/**
 * A time as the person at this screen reads a clock, for what they have just done or are about to decide.
 * A site that names no time zone says UTC, which is not where its administrator sits.
 */
export const formatLocalDateTime = (value: number | Date): string =>
  new Intl.DateTimeFormat(dateLocale(), {
    dateStyle: dateSettings.value.dateFormat,
    timeStyle: 'short',
    ...(dateSettings.value.timezone === 'UTC' ? {} : { timeZone: dateSettings.value.timezone }),
  }).format(new Date(value))

export const formatTime = (value: number | Date): string =>
  new Intl.DateTimeFormat(dateLocale(), {
    timeStyle: 'short',
    timeZone: dateSettings.value.timezone,
  }).format(new Date(value))

export const useI18n = () => ({
  locale: computed(() => currentLocale.value),
  setLocale,
  setDateFormatSettings,
  t,
  formatDate,
  formatDateTime,
  formatLocalDateTime,
  formatTime,
})
