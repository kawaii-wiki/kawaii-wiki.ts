/** What every driver's store of spaces, and its moves of page trees, must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { AssetRepository } from '../repositories/assets.ts'
import type { PageShareRepository } from '../repositories/page-shares.ts'
import { DuplicatePagePathError, type MovePagesWrite, type PageRecord, type PageRevisionRecord, type PageWriteRepository } from '../repositories/pages.ts'
import { reviewId, type ReviewRepository } from '../repositories/reviews.ts'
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
  endedRows: [],
  root: { from: paths[0]![0], to: paths[0]![1] },
})

export const checkPageTreeWrites = async (pages: PageWriteRepository, shares: PageShareRepository): Promise<void> => {
  const shareAt = async (token: string, path: string): Promise<void> =>
    await shares.insert({ token, path, createdBy: 'u1', expiresAt: null, revokedAt: null, createdAt: 1, includeSubpages: false, allowIndexing: false })
  const endOf = async (token: string): Promise<number | null | undefined> => (await shares.findByToken(token))?.revokedAt
  const pathsOf = async (paths: readonly string[]): Promise<Array<string | undefined>> =>
    Promise.all(paths.map(async (path) => (await pages.findByPath(path))?.id))
  const entries = (paths: readonly string[]) => paths.map(page).map((entry) => ({ page: entry, revision: revision(entry, 'created') }))

  const tree = ['docs/a', 'docs/a/b', 'docs/a/b/c', 'docs/link']
  expect((await pages.createAll(entries(tree))).map(({ path }) => path)).toEqual(tree)
  // All or none, also when only the last path is taken.
  await expect(pages.createAll(entries(['docs/new', 'docs/new/child', 'docs/link']))).rejects.toBeInstanceOf(DuplicatePagePathError)
  expect(await pathsOf(['docs/new', 'docs/new/child'])).toEqual([undefined, undefined])

  for (const [token, path] of [['left', 'docs/a'], ['below', 'docs/a/b'], ['stale', 'team/a'], ['other', 'docs/link']] as const) await shareAt(token, path)
  await expect(pages.move(move([['docs/a', 'team/a'], ['docs/a/b', 'docs/link']]))).rejects.toBeInstanceOf(DuplicatePagePathError)
  expect(await pathsOf(['docs/a', 'team/a', 'docs/a/b'])).toEqual(['id-docs/a', undefined, 'id-docs/a/b'])
  expect(await pages.findRedirect('docs/a')).toBeNull()
  expect(await endOf('left')).toBeNull()

  // A tree moves together, and the old paths lead to the new ones.
  const link = page('docs/link')
  const moved = await pages.move({
    ...move([['docs/a', 'team/a'], ['docs/a/b', 'team/a/b'], ['docs/a/b/c', 'team/a/b/c']]),
    rewrittenPages: [{ pageId: link.id, content: '[[team/a]]', renderedHtml: 'new', toc: '[]', updatedAt: 9, revision: revision(link, 'updated') }],
  })
  expect(moved.map(({ path, spaceKey }) => [path, spaceKey])).toEqual([['team/a', 'team'], ['team/a/b', 'team'], ['team/a/b/c', 'team']])
  expect((await pages.findByPath('docs/link'))?.content).toBe('[[team/a]]')
  expect(await pages.findRedirect('docs/a/b/c')).toBe('team/a/b/c')
  // Public links end where the pages were, and where they are now.
  expect(await Promise.all(['left', 'below', 'stale', 'other'].map(endOf))).toEqual([9, 9, 9, null])

  // One level up: each path is free when its turn comes.
  const ids = { 'team/a/b': 'id-docs/a/b', 'team/a/b/c': 'id-docs/a/b/c', 'team/a': 'id-docs/a' }
  await pages.move(move([['team/a', 'team/old'], ['team/a/b', 'team/a'], ['team/a/b/c', 'team/a/b']], ids))
  expect(await pathsOf(['team/old', 'team/a', 'team/a/b', 'team/a/b/c'])).toEqual(['id-docs/a', 'id-docs/a/b', 'id-docs/a/b/c', undefined])
  expect(await pages.findRedirect('team/a')).toBeNull()

  // Into a personal space nothing leads there, neither the last path nor older ones.
  expect(await pages.findRedirect('docs/a')).toBe('team/old')
  await pages.move({ ...move([['team/old', '~0000000000000001/old']], { 'team/old': 'id-docs/a' }), leaveRedirects: false })
  expect(await Promise.all(['team/old', 'docs/a'].map((path) => pages.findRedirect(path)))).toEqual([null, null])

  // The history says when a page came to its path. What is gone for good leaves no link behind.
  expect(await Promise.all([[link.id, 0], ['id-docs/a', 0], ['id-docs/a', 1]].map(([id, since]) => shares.hasMovedSince(id as string, since as number))))
    .toEqual([false, true, false])
  await pages.purge(link.id, link.path)
  expect(await shares.findByToken('other')).toBeUndefined()
  await shareAt('again', 'docs/link')
  await shares.revokeForPath('docs/link', 7)
  await shares.revokeForPath('docs/link', 8)
  expect(await endOf('again')).toBe(7)

  // A restriction that arrives with a copy or a move ends the links that it covers, like any other.
  const members = '[{"subjectType":"user","subjectId":"u1","role":"full"}]'
  await shareAt('copied-over', 'kept/old')
  await shareAt('beside', 'keptx')
  await pages.createAll(entries(['kept']).map((entry) => ({
    ...entry, restrictions: [{ id: 'r1', path: 'kept', scope: 'subtree' as const, members, createdBy: 'u1', createdAt: 1 }],
  })))
  expect([await endOf('copied-over'), await endOf('beside')]).toEqual([expect.any(Number), null])
  await shareAt('carried-over', 'held/old')
  await pages.move(move([['kept', 'held']]))
  expect(await endOf('carried-over')).toEqual(expect.any(Number))
}

/** What a space leaves behind when it is removed for good, and who else still needs its files. Uses keys of its own. */
export const checkSpaceRemains = async (
  pages: PageWriteRepository,
  shares: PageShareRepository,
  reviews: ReviewRepository,
  assets: AssetRepository,
): Promise<void> => {
  const FILE = '0f0e-plan.pdf'
  const add = async (path: string, changes: Partial<PageRecord> = {}): Promise<PageRecord> => {
    const added = { ...page(path), ...changes }
    return (await pages.create(added, revision(added, 'created')))!
  }
  /** A version from when the page was at this path. */
  const addVersion = async (of: PageRecord, path: string, content = ''): Promise<string> => {
    const version = { ...revision({ ...of, path }, 'updated'), content, authorId: `author of ${path}`, createdAt: 5 }
    await pages.writeExisting({ pageId: of.id, changes: { updatedAt: 9 }, revision: version })
    return version.id
  }
  const review = async (of: PageRecord, number: number, path: string): Promise<string> => {
    const version = { ...revision({ ...of, path }, 'submitted'), content: of.content }
    expect(await reviews.submit({
      review: {
        id: reviewId(of.id, number), pageId: of.id, number, revisionId: version.id, step: 'approved', version: 1, requiredApprovals: 1, separateDuties: false,
        validDays: null, remindDays: 7, submittedBy: 'u1', submittedAt: 1, pageVersion: 9, message: '', decidedAt: 2, expiresAt: null,
      },
      people: [{ reviewId: reviewId(of.id, number), role: 'author', subjectType: 'user', subjectId: 'u1' }],
      revision: version,
      pageUpdatedAt: 9,
    })).toBe(true)
    return version.id
  }

  // The keys か, が and か2 are different ones, whatever the database thinks of them.
  const outside = await add('wide/plan')
  const [secret, other, similar] = [await addVersion(outside, 'か/plan'), await addVersion(outside, 'が/plan'), await addVersion(outside, 'か2/plan')]
  const [reviewed, kept] = [await review(outside, 1, 'か'), await review(outside, 2, 'wide/plan')]
  for (const [token, path] of [['remains-1', 'か/plan'], ['remains-2', 'wide/plan']] as const) {
    await shares.insert({ token, path, createdBy: 'u1', expiresAt: null, revokedAt: null, createdAt: 1, includeSubpages: false, allowIndexing: false })
  }
  for (const [fromPath, toPath] of [['か/plan', 'wide/plan'], ['wide/old', 'か/other'], ['が/else', 'wide/plan']] as const) {
    await pages.createRedirect({ fromPath, toPath, createdAt: 1 })
  }
  await pages.forgetSpace('か')
  expect(await Promise.all([secret, reviewed].map((id) => pages.findRevision(id)))).toEqual([undefined, undefined])
  expect((await Promise.all([other, similar, kept].map((id) => pages.findRevision(id)))).map((found) => found?.path)).toEqual(['が/plan', 'か2/plan', 'wide/plan'])
  expect((await reviews.current(outside.id))?.review.number).toBe(2)
  expect(await reviews.listPeople([reviewId(outside.id, 1), reviewId(outside.id, 2)])).toHaveLength(1)
  // Who wrote the text then still may not approve it alone.
  expect(await reviews.textAuthorsAfter(outside.id, 1)).toEqual(['author of か/plan'])
  expect(await Promise.all(['か/plan', 'wide/old', 'が/else'].map((path) => pages.findRedirect(path)))).toEqual([null, null, 'wide/plan'])
  expect([await shares.findByToken('remains-1'), (await shares.findByToken('remains-2'))?.path]).toEqual([undefined, 'wide/plan'])

  // A page in the trash and an archived one use a file as much as others do, but do not decide who may open it.
  await assets.insert({ id: 'file', filename: 'plan.pdf', storageName: FILE, folder: '', mime: 'application/pdf', size: 1, authorId: null, createdAt: 1, deletedAt: null })
  const users = [await add('files/active'), await add('files/archived', { lifecycle: 'archived' }), await add('files/deleted', { lifecycle: 'deleted' })]
  expect([await assets.listUsePaths('file'), await assets.listMentions(FILE)]).toEqual([[], []])
  await assets.insertReferences(users.map(({ id }) => id), 'file')
  expect((await assets.listUsePaths('file')).sort()).toEqual(['files/active', 'files/archived', 'files/deleted'])
  expect(await assets.listAccessPaths(FILE)).toEqual(['files/active'])
  expect((await assets.listPageIdsIn('files')).sort()).toEqual(users.map(({ id }) => id).sort())
  // Neither a cover nor an older version is a use, but both would miss the file.
  await add('files/cover', { coverUrl: `/assets/${FILE}` })
  await addVersion(users[2]!, 'files/before', `[plan](/assets/${FILE})`)
  expect((await assets.listMentions(FILE)).sort()).toEqual(['files/cover', 'files/deleted'])
}
