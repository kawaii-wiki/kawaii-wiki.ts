// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { EXPECTATIONS, FILTER_EXPECTATIONS } from '@kawaii-wiki/core'
import { locales, type Locale } from '@/locales'
import { en as templates } from '@/locales/serverErrors/en'
import { friendlyErrorMessage } from './friendlyErrors'
import { setLocale } from './i18n'
import { localizeServerError } from './serverErrors'

const repository = resolve(import.meta.dirname, '../../../..')
const serverSources = ['apps/server/src', 'packages/core/src'].flatMap((directory) =>
  readdirSync(join(repository, directory), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => readFileSync(join(repository, directory, file), 'utf8')))

/** `${value}` in the server's code and `{name}` in ours both stand for some value. */
const shape = (text: string): string => text.replace(/\$?\{[^{}]*\}/g, '{}')

/** For these, the general sentence about a conflict says more than the message does. */
const covered = new Set([
  'Page "{}" changed outside the collaborative editor',
  'Page "{}" changed since you opened it; reload the latest version before saving.',
])
/** Passed on from another call, so the pattern below does not find them. */
const indirect = [
  'Could not fetch URL',
  'Link request not found',
  'Request body could not be read',
  'The directory could not be reached',
  'The row has no title',
  'The AI provider took too long to answer',
  'The AI provider refused this request',
  'The AI provider is limiting requests; try again later',
  'The AI provider is not on this network, and only local providers are allowed',
  'The AI provider could not be reached or gave no usable answer',
  'Too many AI requests are running; try again in a moment',
  'The daily limit of AI requests is used up; try again tomorrow',
  'Too many AI requests; try again in a minute',
]

afterEach(() => setLocale('en'))

describe('server errors', () => {
  test('every refusal of the server has a text, and every text is still in use', () => {
    const refusal = /\b(?:validationError|conflict|forbidden|unauthorized)\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`([^`]*)`)/g
    const used = new Set([
      ...indirect,
      ...serverSources.flatMap((source) => [...source.matchAll(refusal)].map((match) => shape(match[1] ?? match[2] ?? match[3]!))),
    ].filter((text) => !covered.has(text)))
    for (const text of indirect) expect(serverSources.some((source) => source.includes(text))).toBe(true)

    // What the types and the filters of a Base expect is a list of its own, so that each can be a whole sentence.
    const spelledOut = [...used].flatMap((text) => {
      if (text === '"{}" needs {}') return EXPECTATIONS.map((expected) => `"{}" needs ${expected}`)
      if (text === 'The filter on "{}" needs {}') return FILTER_EXPECTATIONS.map((expected) => `The filter on "{}" needs ${expected}`)
      return [text]
    })
    expect(spelledOut.sort()).toEqual([...new Set(templates.map(shape))].sort())
  })

  test.each(Object.keys(locales) as Locale[])('%s keeps the values of every message', (locale) => {
    const names = (text: string): string => (text.match(/\{\w+\}/g) ?? []).sort().join()
    expect(templates.filter((template) => names(locales[locale].serverErrors[template]) !== names(template))).toEqual([])
  })

  test('are shown as sentences in the interface language', () => {
    expect(localizeServerError('Asset must be 10 MB or smaller')).toBe('Asset must be 10 MB or smaller.')
    expect(localizeServerError('something else')).toBeNull()

    setLocale('ja')
    expect(localizeServerError('Asset must be 10 MB or smaller')).toBe('アセットは10 MB以下にしてください。')
    expect(localizeServerError('A deleted page exists here at "docs/a"; restore it from Trash or purge it first.'))
      .toBe('「docs/a」には削除したページが残っています。ゴミ箱から復元するか、完全に削除してください。')
  })

  test('a wrong password is not reported as a missing sign-in', () => {
    expect(friendlyErrorMessage({ kind: 'unauthorized', message: 'Invalid email or password' })).toBe('Invalid email or password.')
    expect(friendlyErrorMessage({ kind: 'unauthorized', message: 'Authentication required' })).toBe('Please sign in before continuing.')
  })

  test('developer output of the API schema is not shown', () => {
    expect(friendlyErrorMessage({ kind: 'validation', message: '{"type":"validation"}' })).toBe('Please check the highlighted input and try again.')
    expect(friendlyErrorMessage({ kind: 'validation', message: 'New rule' })).toContain('New rule')
  })
})
