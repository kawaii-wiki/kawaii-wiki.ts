import type { en } from './en'

/**
 * A message whose wording depends on `count`. The categories are the CLDR ones
 * returned by `Intl.PluralRules`, so a locale only lists the forms it has:
 * English uses `one`/`other`, Japanese only `other`, Russian also `few`/`many`.
 */
export type PluralMessage = { readonly other: string } & Partial<Readonly<Record<Intl.LDMLPluralRule, string>>>
export type Message = string | PluralMessage
export type MessageCatalog = Readonly<Record<string, Message>>

export type MessageKey = keyof typeof en
/** Plural messages must stay plural in every locale, and plain ones plain. */
export type LocaleMessages = {
  readonly [K in MessageKey]: (typeof en)[K] extends string ? string : PluralMessage
}
