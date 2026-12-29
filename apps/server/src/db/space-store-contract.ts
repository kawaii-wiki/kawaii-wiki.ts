/** What every driver's store of spaces, and its moves of page trees, must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { PageShareRepository } from '../repositories/page-shares.ts'
import { DuplicatePagePathError, type MovePagesWrite, type PageRecord, type PageRevisionRecord, type PageWriteRepository } from '../repositories/pages.ts'
import type { SpaceMemberRecord, SpaceRecord, SpaceRepository } from '../repositories/spaces.ts'

const space = (key: string, changes: Partial<SpaceRecord> = {}): SpaceRecord => ({
  key, name: key, description: '', icon: '', type: 'team', access: 'site', state: 'active', ownerId: null, personalOf: null,
  settings: '{}', position: 0, version: 1, createdBy: null, createdAt: 1, updatedAt: 1, ...changes,
})
const member = (spaceKey: string, subjectType: SpaceMemberRecord['subjectType'], subjectId: string | null, role: SpaceMemberRecord['role']): SpaceMemberRecord =>
  ({ spaceKey, subjectType, subjectId, role, addedBy: null, createdAt: 1 })
const roles = async (store: SpaceRepository, key: string): Promise<string[]> =>
  (await store.listMembers()).filter(({ spaceKey }) => spaceKey === key).map(({ subjectType, subjectId, role }) => `${subjectType}:${subjectId}=${role}`)

export const checkSpaceRepository = async (store: SpaceRepository): Promise<void> => {
  const revisions = [await store.accessRevision()]
  /** Every process notices a change, because the value is a new one each time. */
  const expectNewRevision = async (): Promise<void> => {
    const revision = await store.accessRevision()
    expect(revisions).not.toContain(revision)
    revisions.push(revision)
  }
  expect(await store.list()).toEqual([])

  const team = space('team', { name: 'チーム 🌸', description: 'x'.repeat(500), position: 2, access: 'members' })
  expect(await store.insert(team, [member('team', 'user', 'u1', 'full'), member('team', 'everyone', null, 'viewer')])).toBe(true)
  await expectNewRevision()
  expect(await store.list()).toEqual([team])
  expect(await roles(store, 'team')).toEqual(['everyone:null=viewer', 'user:u1=full'])

  // A key is taken once, and a person has one personal space, also when two requests come together.
  expect(await store.insert(space('team', { name: 'Other' }), [member('team', 'user', 'u2', 'full')])).toBe(false)
  const personal = await Promise.all(['~0000000000000001', '~0000000000000002'].map((key) =>
    store.insert(space(key, { type: 'personal', personalOf: 'u1', ownerId: 'u1' }), [])))
  expect(personal.filter(Boolean)).toHaveLength(1)
  expect(await roles(store, 'team')).toEqual(['everyone:null=viewer', 'user:u1=full'])
  await expectNewRevision()

  // Of two changes to the same version one wins. The other one changes nothing.
  const changed = await Promise.all([
    store.update('team', 1, { name: 'one' }, [member('team', 'user', 'u1', 'viewer')]),
    store.update('team', 1, { name: 'two' }, [member('team', 'user', 'u2', 'viewer')]),
  ])
  expect(changed.filter(Boolean)).toHaveLength(1)
  const winner = changed[0] ? ['one', 'user:u1=viewer'] : ['two', 'user:u2=viewer']
  const now = (await store.list()).find(({ key }) => key === 'team')!
  expect([now.name, ...await roles(store, 'team')]).toEqual(winner)
  expect(now.version).toBe(2)
  await expectNewRevision()
  expect(await store.update('team', 2, { state: 'archived', updatedAt: 5 })).toBe(true)
  expect(await roles(store, 'team')).toEqual([winner[1]!])
  expect((await store.list()).find(({ key }) => key === 'team')).toMatchObject({ state: 'archived', updatedAt: 5, version: 3, access: 'members' })
  expect(await store.update('gone', 1, { name: 'x' })).toBe(false)
  await expectNewRevision()

  expect(await store.insert(space('first', { position: 1 }), [member('first', 'group', 'editors', 'editor')])).toBe(true)
  expect((await store.list()).filter(({ type }) => type === 'team').map(({ key }) => key)).toEqual(['first', 'team'])
  await expectNewRevision()
  await store.touchAccess()
  await expectNewRevision()
  await store.remove('team')
  await expectNewRevision()
  expect(await roles(store, 'team')).toEqual([])
  expect(await roles(store, 'first')).toEqual(['group:editors=editor'])
}

const page = (path: string): PageRecord => ({
  id: `id-${path}`, path, title: path, description: '', icon: '', coverUrl: '', coverPosition: 'center', content: path, renderedHtml: '', toc: '[]',
  contentType: 'markdown', lifecycle: 'active', status: 'verified', labels: '[]', ownerId: null, reviewAt: null, publishAt: null, navOrder: null,
  pinned: false, spaceKey: path.split('/')[0]!, locale: 'und', authorId: null, createdAt: 1, updatedAt: 1,
})
let revisions = 0
const revision = ({ id, path }: PageRecord, action: PageRevisionRecord['action']): PageRevisionRecord =>
  ({ id: `revision-${revisions += 1}`, pageId: id, path, title: path, description: '', content: '', authorId: null, action, createdAt: 1 })
const move = (paths: ReadonlyArray<readonly [string, string]>, ids: Readonly<Record<string, string>> = {}): MovePagesWrite => ({
  pages: paths.map(([oldPath, newPath]) => {
    const moved = { ...page(oldPath), id: ids[oldPath] ?? `id-${oldPath}` }
    return { pageId: moved.id, oldPath, newPath, spaceKey: newPath.split('/')[0]!, updatedAt: 9, revision: revision({ ...moved, path: newPath }, 'moved') }
  }),
  rewrittenPages: [],
  leaveRedirects: true,
  endSharesAt: null,
  endedRows: [],
})

export const checkPageTreeWrites = async (pages: PageWriteRepository, shares: PageShareRepository): Promise<void> => {
  const pathsOf = async (paths: readonly string[]): Promise<Array<string | undefined>> =>
    Promise.all(paths.map(async (path) => (await pages.findByPath(path))?.id))
  const entries = (paths: readonly string[]) => paths.map(page).map((entry) => ({ page: entry, revision: revision(entry, 'created') }))

  const tree = ['docs/a', 'docs/a/b', 'docs/a/b/c', 'docs/link']
  expect((await pages.createAll(entries(tree))).map(({ path }) => path)).toEqual(tree)
  // All or none, also when only the last path is taken.
  await expect(pages.createAll(entries(['docs/new', 'docs/new/child', 'docs/link']))).rejects.toBeInstanceOf(DuplicatePagePathError)
  expect(await pathsOf(['docs/new', 'docs/new/child'])).toEqual([undefined, undefined])

  await shares.insert({ token: 'share', path: 'docs/a', createdBy: 'u1', expiresAt: null, revokedAt: null, createdAt: 1 })
  await expect(pages.move(move([['docs/a', 'team/a'], ['docs/a/b', 'docs/link']]))).rejects.toBeInstanceOf(DuplicatePagePathError)
  expect(await pathsOf(['docs/a', 'team/a', 'docs/a/b'])).toEqual(['id-docs/a', undefined, 'id-docs/a/b'])
  expect(await pages.findRedirect('docs/a')).toBeNull()

  // A tree moves together, and the old paths lead to the new ones.
  const link = page('docs/link')
  const moved = await pages.move({
    ...move([['docs/a', 'team/a'], ['docs/a/b', 'team/a/b'], ['docs/a/b/c', 'team/a/b/c']]),
    rewrittenPages: [{ pageId: link.id, content: '[[team/a]]', renderedHtml: 'new', toc: '[]', updatedAt: 9, revision: revision(link, 'updated') }],
  })
  expect(moved.map(({ path, spaceKey }) => [path, spaceKey])).toEqual([['team/a', 'team'], ['team/a/b', 'team'], ['team/a/b/c', 'team']])
  expect((await pages.findByPath('docs/link'))?.content).toBe('[[team/a]]')
  expect(await pages.findRedirect('docs/a/b/c')).toBe('team/a/b/c')
  expect((await shares.findByToken('share'))?.revokedAt).toBeNull()

  // One level up: each path is free when its turn comes.
  const ids = { 'team/a/b': 'id-docs/a/b', 'team/a/b/c': 'id-docs/a/b/c', 'team/a': 'id-docs/a' }
  await pages.move(move([['team/a', 'team/old'], ['team/a/b', 'team/a'], ['team/a/b/c', 'team/a/b']], ids))
  expect(await pathsOf(['team/old', 'team/a', 'team/a/b', 'team/a/b/c'])).toEqual(['id-docs/a', 'id-docs/a/b', 'id-docs/a/b/c', undefined])
  expect(await pages.findRedirect('team/a')).toBeNull()

  // Into a personal space nothing leads there, neither the last path nor older ones, and public links end.
  await shares.insert({ token: 'second', path: 'team/old', createdBy: 'u1', expiresAt: null, revokedAt: null, createdAt: 1 })
  expect(await pages.findRedirect('docs/a')).toBe('team/old')
  await pages.move({ ...move([['team/old', '~0000000000000001/old']], { 'team/old': 'id-docs/a' }), leaveRedirects: false, endSharesAt: 42 })
  expect(await Promise.all(['team/old', 'docs/a'].map((path) => pages.findRedirect(path)))).toEqual([null, null])
  expect((await shares.findByToken('second'))?.revokedAt).toBe(42)
}
