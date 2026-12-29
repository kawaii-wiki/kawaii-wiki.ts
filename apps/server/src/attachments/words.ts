/**
 * How text becomes searchable words, the same for every database.
 *
 * Text becomes a sequence of words with one space between them. Japanese, Chinese
 * and Korean have no spaces to go by, so a run of them becomes its overlapping
 * pairs: 契約書 is 契約, 約書 and, so that its last character can be found alone,
 * 書. A query becomes a sequence in the same way, and matches where a text has
 * the same words next to each other; the last one may be the start of a longer word.
 */
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}ー'
const RUN = new RegExp(`([${CJK}]+)|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+`, 'gu')
/** Longer "words" are data such as Base64. No database indexes them well. */
const MAX_WORD = 64

/** Case, width and Latin accents make no difference. Japanese voicing marks do: か is not が. */
const fold = (text: string): string =>
  text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC').toLowerCase()

const pairs = (run: string, isEnd: boolean): string[] => {
  const characters = [...run]
  const last = characters.at(-1)!
  if (characters.length === 1) return [last]
  const words = characters.slice(1).map((character, index) => characters[index]! + character)
  return isEnd ? words : [...words, last]
}

const split = (text: string, isQuery: boolean): string[] => {
  const runs = [...fold(text).matchAll(RUN)]
  return runs.flatMap((match, index) =>
    match[1] ? pairs(match[1], isQuery && index === runs.length - 1) : [match[0].slice(0, MAX_WORD)])
}

export const wordsOf = (text: string): string => split(text, false).join(' ')

/** The words to look for. Empty when the term has no letters or digits. */
export const queryWords = (term: string): string[] => split(term, true)

export const containsWords = (words: string, query: readonly string[]): boolean =>
  ` ${words}`.includes(` ${query.join(' ')}`)
