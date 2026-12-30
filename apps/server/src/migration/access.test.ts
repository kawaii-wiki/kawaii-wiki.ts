import { describe, expect, test } from 'bun:test'
import type { SpaceMember, SpaceRole } from '@kawaii-wiki/core'
import { restrictionRecord, type PageRestrictionRecord } from '../repositories/page-restrictions.ts'
import { isCovered, isTightEnough, meetMembers, restrictionOfPage, tightened } from './access.ts'

const user = (subjectId: string, role: SpaceRole = 'viewer'): SpaceMember => ({ subjectType: 'user', subjectId, role })
const group = (subjectId: string, role: SpaceRole = 'viewer'): SpaceMember => ({ subjectType: 'group', subjectId, role })
const everyone: SpaceMember = { subjectType: 'everyone', subjectId: null, role: 'viewer' }
const standing = (members: readonly SpaceMember[], scope: 'page' | 'subtree' = 'subtree'): PageRestrictionRecord =>
  restrictionRecord({ path: 'docs/a', scope, members }, null, 1)

describe('what restrictions of a source become', () => {
  test('those who may view can view, and only those whom the edit restriction also names can edit', () => {
    expect(restrictionOfPage([[user('a'), group('hr')]], null))
      .toEqual({ scope: 'subtree', members: [user('a'), group('hr')] })
    // One whom only the edit restriction names does not get in.
    expect(restrictionOfPage([[user('a'), group('hr')]], [group('hr'), user('b')]))
      .toEqual({ scope: 'subtree', members: [user('a'), group('hr', 'editor')] })
  })

  test('restrictions from above and of the page all hold, and nobody is guessed to be in a group', () => {
    expect(restrictionOfPage([[user('a'), group('hr')], [user('a'), user('b')]], null))
      .toEqual({ scope: 'subtree', members: [user('a')] })
    // `b` may be in the group, but who is in it can change.
    expect(restrictionOfPage([[group('hr')], [user('b')]], null)).toEqual({ why: 'nobody' })
    expect(restrictionOfPage([[]], null)).toEqual({ why: 'nobody' })
  })

  test('more than a restriction holds is not cut down to some of them', () => {
    const many = Array.from({ length: 101 }, (_, index) => user(`u${index}`))
    expect(restrictionOfPage([many], null)).toEqual({ why: 'too-many' })
  })

  test('an edit restriction alone leaves the page readable, and binds the page only', () => {
    expect(restrictionOfPage([], [user('a')])).toEqual({ scope: 'page', members: [user('a', 'editor'), everyone] })
    expect(restrictionOfPage([], [])).toEqual({ scope: 'page', members: [everyone] })
    // Too many to name: nobody edits, rather than all.
    const many = Array.from({ length: 100 }, (_, index) => user(`u${index}`))
    expect(restrictionOfPage([], many)).toEqual({ scope: 'page', members: [everyone] })
    expect(restrictionOfPage([], null)).toBeNull()
  })

  test('two lists together leave no more than each does', () => {
    expect(meetMembers([[user('a', 'editor'), everyone], [user('a'), user('b', 'editor')]]))
      .toEqual([user('a'), user('b')])
    expect(meetMembers([[user('a', 'editor')], [user('b')]])).toEqual([])
  })

  test('what stands at a path is only ever made tighter', () => {
    const wanted = { path: 'docs/a', scope: 'subtree' as const, members: [user('a'), user('b', 'editor')] }
    expect(isTightEnough([], wanted)).toBe(false)
    expect(isTightEnough([standing([user('a')])], wanted)).toBe(true)
    // Wider by a person, by a role, and by not holding for what is below.
    expect(isTightEnough([standing([user('a'), user('c')])], wanted)).toBe(false)
    expect(isTightEnough([standing([user('a', 'editor')])], wanted)).toBe(false)
    expect(isTightEnough([standing([user('a')], 'page')], wanted)).toBe(false)
    expect(tightened([standing([user('a', 'editor'), user('c')], 'page')], wanted))
      .toEqual({ path: 'docs/a', scope: 'subtree', members: [user('a')] })
  })

  test('a page is covered when each view restriction of the source is kept by one that holds there', () => {
    const views = [[user('a'), user('b')], [user('a'), user('c')]]
    expect(isCovered([standing([user('a')])], views)).toBe(true)
    expect(isCovered([standing([user('a'), user('b')]), standing([user('c')])], views)).toBe(true)
    expect(isCovered([standing([user('a'), user('b')])], views)).toBe(false)
    expect(isCovered([], views)).toBe(false)
  })
})
