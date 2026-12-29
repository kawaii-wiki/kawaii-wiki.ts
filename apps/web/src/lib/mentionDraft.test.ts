import { describe, expect, test } from 'vitest'
import { bodyOf, draftOf, mentionQueryAt } from './mentionDraft'

const ANA = '11111111-1111-4111-8111-111111111111'
const ANA_SILVA = '22222222-2222-4222-8222-222222222222'
const OTHER_ANA = '33333333-3333-4333-8333-333333333333'

describe('text with mentions while it is written', () => {
  test('shows names, and keeps the accounts that were chosen', () => {
    const body = `[@Ana](/_u/${ANA}) and [@Ana Silva](/_u/${ANA_SILVA}), see [the guide](/docs/guide).`
    const draft = draftOf(body)
    expect(draft.text).toBe('@Ana and @Ana Silva, see [the guide](/docs/guide).')
    expect(bodyOf(draft)).toBe(body)
  })

  test('tells two people with one name apart', () => {
    const body = `[@Ana](/_u/${ANA}) or [@Ana](/_u/${OTHER_ANA})?`
    expect(draftOf(body).text).toBe(`@Ana or [@Ana](/_u/${OTHER_ANA})?`)
    expect(bodyOf(draftOf(body))).toBe(body)
  })

  test('makes no mention out of a longer word, an address, or a name nobody chose', () => {
    const people = new Map([['Ana', ANA]])
    for (const text of ['@Anabel knows', 'ana@Ana.example', '@Rita knows']) expect(bodyOf({ text, people })).toBe(text)
  })

  test('finds a Japanese name without a space after it', () => {
    expect(bodyOf({ text: '@山田さん、確認お願いします', people: new Map([['山田', ANA]]) })).toBe(`[@山田](/_u/${ANA})さん、確認お願いします`)
  })
})

describe('what is typed after an @', () => {
  test('is everything up to the caret, with one space at most', () => {
    expect(mentionQueryAt('ask @ri', 7)).toEqual({ start: 4, query: 'ri' })
    expect(mentionQueryAt('ask @Rita Rea now', 13)).toEqual({ start: 4, query: 'Rita Rea' })
    expect(mentionQueryAt('（@山', 3)).toEqual({ start: 1, query: '山' })
  })

  test('is nothing in an address or without an @', () => {
    for (const text of ['rita@example', 'ask ri', 'ask @', '@one two three']) expect(mentionQueryAt(text, text.length)).toBeNull()
  })
})
