import { activeLocale } from '@/lib/i18n'
import { locales } from '@/locales'
import { en as templates } from '@/locales/serverErrors/en'

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Templates with their values, for example `Asset must be {size} or smaller`. */
const patterns = templates.filter((template) => template.includes('{')).map((template) => ({
  template,
  pattern: new RegExp(`^${template.split(/(\{\w+\})/).map((part) =>
    part.startsWith('{') ? `(?<${part.slice(1, -1)}>.+)` : escapeRegExp(part)).join('')}$`, 's'),
}))

/** A known server message as a sentence in the interface language, or null for any other text. */
export const localizeServerError = (message: string): string | null => {
  const texts = locales[activeLocale()].serverErrors
  const exact = templates.find((template) => template === message)
  let text: string | null = exact ? texts[exact] : null
  if (!exact) {
    for (const { template, pattern } of patterns) {
      const values = pattern.exec(message)?.groups
      if (values) {
        text = texts[template].replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? '')
        break
      }
    }
  }
  return text && (/[.!?。]$/.test(text) ? text : `${text}.`)
}
