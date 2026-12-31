import { describe, expect, test } from 'bun:test'
import { linkWordsOf, migrationReference, referencesIn, replaceReferences } from './references.ts'

describe('references between things in a source', () => {
  const reference = { kind: 'page', externalId: 'page:日本語 (1).md', fallback: '../a b.md', suffix: '#x' } as const

  test('have the words of the first link to each thing, also below a long line of brackets', () => {
    const link = (externalId: string, words: string) => `[${words}](${migrationReference({ ...reference, externalId })})`
    const text = `${'['.repeat(40_000)}\n${link('a', 'first')} ${link('a', 'second')} ${link('b', ' other ')}`
    expect([...linkWordsOf(text)]).toEqual([['page:a', 'first'], ['page:b', 'other']])
  })

  test('survive in a text and are replaced by an address', () => {
    const text = `[a](${migrationReference(reference)}) and <img src="${migrationReference({ ...reference, kind: 'asset' })}">`
    expect(referencesIn(text)).toEqual([reference, { ...reference, kind: 'asset' }])
    expect(replaceReferences(text, ({ kind, suffix }) => `/${kind}${suffix}`)).toBe('[a](/page#x) and <img src="/asset#x">')
  })

  test('leave a wiki link as it was when its label is the address', () => {
    const link = (label: string) => `[[${migrationReference({ kind: 'page', externalId: 'x', fallback: 'docs/a' })}|${label}]]`
    expect(replaceReferences(link('docs/a'), ({ fallback }) => fallback)).toBe('[[docs/a]]')
    expect(replaceReferences(link('Read this'), () => '/new/a')).toBe('[[/new/a|Read this]]')
  })

  test('are not found in a text that only looks alike', () => {
    for (const text of ['kwref:abc~', 'kwref:~', `kwref:${Buffer.from('["page"]').toString('base64url')}~`, `kwref:${Buffer.from('["x","","",""]').toString('base64url')}~`]) {
      expect(referencesIn(text)).toEqual([])
      expect(replaceReferences(text, () => 'replaced')).toBe(text)
    }
  })
})
