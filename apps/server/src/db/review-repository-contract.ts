/** What every driver's review storage must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { AdminRepository } from '../repositories/admin.ts'
import type { NotificationRepository } from '../repositories/notifications.ts'
import type { PageRecord, PageRevisionRecord, PageWriteRepository } from '../repositories/pages.ts'
import { DuplicateReviewPolicyError, reviewId, type ReviewRecord, type ReviewRepository } from '../repositories/reviews.ts'
import type { SearchIndexer } from '../services/search.ts'

export interface ReviewContractRepositories {
  readonly reviews: ReviewRepository
  readonly pages: PageWriteRepository
  readonly admin: AdminRepository
  readonly notifications: NotificationRepository
}

/** The pages of this contract are not searched. */
export const idleIndexer: SearchIndexer = {
  indexPage: () => {},
  indexPageById: () => {},
  removePage: () => {},
  search: () => { throw new Error('search not exercised here') },
  rebuild: () => {},
  status: () => { throw new Error('status not exercised here') },
}

const DAY = 24 * 60 * 60 * 1000

const makePage = (id: string, more: Partial<PageRecord> = {}): PageRecord => ({
  id, path: `docs/${id}`, title: 'Title', description: 'About', icon: '', coverUrl: '', coverPosition: 'center',
  content: 'Naïve text', renderedHtml: '', toc: '[]', contentType: 'markdown', lifecycle: 'active', status: 'verified',
  labels: '[]', ownerId: null, reviewAt: null, publishAt: null, navOrder: null, pinned: false, spaceKey: 'docs',
  locale: 'und', authorId: 'author', createdAt: 1, updatedAt: 1, ...more,
})

const revisionOf = (page: PageRecord, id: string, action: PageRevisionRecord['action'], createdAt = 1): PageRevisionRecord => ({
  id, pageId: page.id, path: page.path, title: page.title, description: page.description, content: page.content,
  authorId: 'author', action, createdAt,
})

const makeReview = (page: PageRecord, number: number, more: Partial<ReviewRecord> = {}): ReviewRecord => ({
  id: reviewId(page.id, number), pageId: page.id, number, revisionId: `${page.id}-r${number}`, step: 'in-review', version: 1,
  requiredApprovals: 2, separateDuties: true, validDays: 30, remindDays: 7, submittedBy: 'author', submittedAt: 10, pageVersion: page.updatedAt,
  message: '', decidedAt: null, expiresAt: null, ...more,
})

export const checkReviewRepository = async ({ reviews, pages, admin, notifications }: ReviewContractRepositories): Promise<void> => {
  const addPage = async (id: string, more: Partial<PageRecord> = {}): Promise<PageRecord> => {
    const page = makePage(id, more)
    return (await pages.create(page, revisionOf(page, `${id}-created`, 'created')))!
  }
  const submit = (page: PageRecord, review: ReviewRecord): Promise<boolean> => reviews.submit({
    review,
    people: [
      { reviewId: review.id, role: 'author', subjectType: 'user', subjectId: 'author' },
      { reviewId: review.id, role: 'reviewer', subjectType: 'group', subjectId: 'editors' },
    ],
    revision: { ...revisionOf(page, review.revisionId, 'submitted', review.submittedAt) },
    pageUpdatedAt: page.updatedAt,
  })
  const decide = (page: PageRecord, review: ReviewRecord, userId: string, changes: Partial<ReviewRecord> = {}): Promise<boolean> =>
    reviews.decide({
      review,
      pageUpdatedAt: page.updatedAt,
      changes: { step: 'in-review', decidedAt: null, expiresAt: null, ...changes },
      decision: { reviewId: review.id, userId, decision: 'approved', comment: 'Fine', createdAt: 20 },
    })

  // Of two submissions at the same moment one is stored, and one that read an older page is not.
  let page = await addPage('a')
  expect(await reviews.current('a')).toBeUndefined()
  const first = makeReview(page, 1)
  expect((await Promise.all([submit(page, first), submit(page, { ...first, revisionId: 'a-other' })])).filter(Boolean)).toHaveLength(1)
  const stored = (await reviews.current('a'))!
  expect(stored).toMatchObject({ review: { ...first, revisionId: stored.review.revisionId }, textMatches: true, submittedPath: 'docs/a' })
  expect(stored.page).toMatchObject({ id: 'a', path: 'docs/a', status: 'verified', updatedAt: 1 })
  expect(stored.page).not.toHaveProperty('content')
  expect(await submit({ ...page, updatedAt: 99 }, makeReview(page, 2))).toBe(false)
  expect((await reviews.current('a'))!.review.number).toBe(1)
  expect(await reviews.listPeople([first.id])).toHaveLength(2)
  expect(await pages.findRevision('a-r2')).toBeUndefined()

  // Two approvals at the same moment cannot both build on the same state.
  const together = await Promise.all([decide(page, stored.review, 'one'), decide(page, stored.review, 'two')])
  expect(together.filter(Boolean)).toHaveLength(1)
  expect(await reviews.listDecisions([first.id])).toHaveLength(1)
  const { review: once } = (await reviews.current('a'))!
  expect(once.version).toBe(2)
  const [{ userId: approver }] = await reviews.listDecisions([first.id]) as [{ userId: string }]
  expect(await decide(page, once, approver)).toBe(false) // nobody counts twice
  expect(await decide({ ...page, updatedAt: 99 }, once, 'three')).toBe(false)
  expect((await reviews.current('a'))!.review.version).toBe(2)
  expect(await decide(page, once, 'three', { step: 'approved', decidedAt: 100, expiresAt: 100 + 30 * DAY })).toBe(true)
  expect(await reviews.lastApproved('a')).toMatchObject({ number: 1, step: 'approved', decidedAt: 100, version: 3 })
  expect((await reviews.listCurrent('approved')).map(({ review }) => review.id)).toEqual([first.id])
  expect(await reviews.listCurrent('in-review')).toEqual([])

  // Any difference in the text counts, and nothing else does.
  const write = async (changes: Partial<PageRecord>, textAuthorIds?: string[]): Promise<boolean> => {
    const updatedAt = page.updatedAt + 1
    page = (await pages.writeExisting({ pageId: 'a', changes: { ...changes, updatedAt }, revision: null, textAuthorIds }))!
    return (await reviews.current('a'))!.textMatches
  }
  expect(await write({ labels: '["x"]', ownerId: 'someone', status: 'outdated' })).toBe(true)
  expect(await write({ content: 'naïve text' })).toBe(false)
  expect(await write({ content: 'Naive text' })).toBe(false)
  expect(await write({ content: 'Naïve text ' })).toBe(false)
  expect(await write({ content: 'Naïve text' })).toBe(true)
  expect(await write({ title: 'title' })).toBe(false)
  expect(await write({ title: 'Title', description: 'about' })).toBe(false)
  expect(await write({ description: 'About' }, ['typist'])).toBe(true)
  expect(await write({}, ['typist', 'other'])).toBe(true)
  expect((await reviews.textAuthorsAfter('a', 0)).sort()).toEqual(['other', 'typist'])
  expect(await reviews.textAuthorsAfter('a', page.updatedAt)).toEqual([])

  // Only the newest review can be decided on, and an earlier approval is still found.
  const { review: approved } = (await reviews.current('a'))!
  const second = makeReview(page, 2, { submittedAt: 200 })
  expect(await submit(page, second)).toBe(true)
  expect(await decide(page, approved, 'four', { step: 'revoked' })).toBe(false)
  expect((await reviews.lastApproved('a'))!.number).toBe(1)
  expect(await decide(page, second, 'one', { step: 'approved', decidedAt: 300, expiresAt: 300 + 30 * DAY })).toBe(true)

  // Purging history keeps what reviews are about, and remembers the authors of the rest.
  const candidates = await admin.listRevisionCandidates()
  expect(candidates.map(({ id }) => id)).toEqual(['a-created'])
  await admin.deleteRevisions(['a-created', 'a-r2'])
  expect(await pages.findRevision('a-created')).toBeUndefined()
  expect(await pages.findRevision('a-r2')).toMatchObject({ content: 'Naïve text', action: 'submitted' })
  expect((await reviews.textAuthorsAfter('a', 0)).sort()).toEqual(['author', 'other', 'typist'])
  expect(await reviews.textAuthorsAfter('a', 1)).not.toContain('author')

  await checkReminders({ reviews, notifications }, page, write)
  await checkPolicies(reviews)

  // A save that left the text alone makes nobody an author, also when its revision is purged.
  for (const [id, keepsText] of [['a-labels', true], ['a-text', false]] as const) {
    const { path, title, description, content } = page
    page = (await pages.writeExisting({
      pageId: 'a',
      changes: { updatedAt: page.updatedAt + 1 },
      keepsText,
      revision: { id, pageId: 'a', path, title, description, content, authorId: `by-${id}`, action: 'updated', createdAt: page.updatedAt + 1 },
    }))!
  }
  expect(await reviews.listMetadataRevisions('a')).toEqual(['a-labels'])
  await admin.deleteRevisions(['a-labels', 'a-text'])
  expect(await reviews.listMetadataRevisions('a')).toEqual([])
  const textAuthors = await reviews.textAuthorsAfter('a', 0)
  expect(textAuthors).toContain('by-a-text')
  expect(textAuthors).not.toContain('by-a-labels')

  // Imported reviews, and everything else about a page, go with it.
  await reviews.addExternal([])
  const imported = { id: 'x', pageId: 'a', origin: 'https://old.example', textHash: 'h', data: '{}', importedBy: null, importedAt: 5 }
  await reviews.addExternal([imported])
  await reviews.addExternal([{ ...imported, importedAt: 6 }])
  expect(await reviews.listExternal('a')).toEqual([imported])
  expect(await reviews.listExternal()).toHaveLength(1)
  expect(await reviews.listExternal('b')).toEqual([])
  await pages.purge('a', page.path)
  expect(await reviews.current('a')).toBeUndefined()
  expect(await reviews.lastApproved('a')).toBeUndefined()
  expect(await reviews.listExternal('a')).toEqual([])
  expect(await reviews.listPeople([first.id, second.id])).toEqual([])
  expect(await reviews.listDecisions([first.id, second.id])).toEqual([])
  expect(await reviews.textAuthorsAfter('a', 0)).toEqual([])
}

const checkReminders = async (
  { reviews, notifications }: Pick<ReviewContractRepositories, 'reviews' | 'notifications'>,
  page: PageRecord,
  write: (changes: Partial<PageRecord>) => Promise<boolean>,
): Promise<void> => {
  const id = reviewId('a', 2)
  const end = 300 + 30 * DAY
  const never = Number.MAX_SAFE_INTEGER
  const due = async (now: number, changedSince = never): Promise<boolean> =>
    (await reviews.listReminderCandidates(now, changedSince)).some(({ review }) => review.id === id)

  expect(await due(end - 8 * DAY)).toBe(false)
  expect(await due(end - 7 * DAY)).toBe(true)
  expect(await due(300, page.updatedAt)).toBe(true) // written to lately
  expect(await due(300, page.updatedAt + 100)).toBe(false)

  // Several servers find the same reminder. One of them stores it, with its notifications.
  const reminder = { reviewId: id, kind: 'expiring', dueAt: end, claimedAt: 1_000, publishedAt: null } as const
  const claims = await Promise.all(['n1', 'n2', 'n3'].map((notificationId) => reviews.claimReminder(reminder, [{
    id: notificationId, userId: 'owner', kind: 'review', path: 'docs/a', message: 'Ends soon', payload: '{}', readAt: null, createdAt: 1,
  }])))
  expect(claims.filter(Boolean)).toHaveLength(1)
  expect(await notifications.listByUser('owner', 10)).toHaveLength(1)
  expect(await due(end - 7 * DAY)).toBe(false)
  expect(await due(end)).toBe(true)

  // One that was not published is taken over once, and only after a while.
  expect(await reviews.listUnpublishedReminders(1_000)).toEqual([])
  expect(await reviews.listUnpublishedReminders(1_001)).toEqual([reminder])
  const takeovers = await Promise.all([reviews.reclaimReminder(reminder, 2_000), reviews.reclaimReminder(reminder, 2_001)])
  expect(takeovers.filter(Boolean)).toHaveLength(1)
  await reviews.markReminderPublished(reminder, 3_000)
  expect(await reviews.listUnpublishedReminders(never)).toEqual([])
  expect(await reviews.reclaimReminder(reminder, 4_000)).toBe(false)
  expect((await reviews.findCurrentByReview(id))!.page.id).toBe('a')

  // An earlier review date of the page is another end, with its own reminders.
  expect(await write({ reviewAt: 300 + 10 * DAY })).toBe(true)
  expect(await due(300 + 2 * DAY)).toBe(false)
  expect(await due(300 + 3 * DAY)).toBe(true)
  await reviews.claimReminder({ ...reminder, kind: 'expired', dueAt: 300 + 10 * DAY }, [])
  expect(await due(300 + 10 * DAY)).toBe(false)
  expect(await write({ reviewAt: 200 })).toBe(true) // from before the approval, so it does not count
  expect(await due(300 + 10 * DAY)).toBe(false)
  expect(await due(end)).toBe(true)
  await reviews.claimReminder({ ...reminder, kind: 'outdated', dueAt: 0 }, [])
  expect(await due(300, 0)).toBe(false)
}

const checkPolicies = async (reviews: ReviewRepository): Promise<void> => {
  const policy = {
    id: 'p1', pathPrefix: 'docs', requiredApprovals: 2, separateDuties: true, reviewers: [{ type: 'group', id: 'editors' }],
    validDays: null, remindDays: 14, createdAt: 1, updatedAt: 1,
  } as const
  await reviews.savePolicy(policy)
  await reviews.savePolicy({ ...policy, id: 'p2', pathPrefix: '', separateDuties: false, validDays: 90, reviewers: [] })
  expect(await reviews.savePolicy({ ...policy, id: 'p3', requiredApprovals: 1 }).then(() => null, (error) => error))
    .toBeInstanceOf(DuplicateReviewPolicyError)
  await reviews.savePolicy({ ...policy, validDays: 30, updatedAt: 2 })
  const [whole, docs, ...others] = await reviews.listPolicies()
  expect(others).toEqual([])
  expect(whole).toMatchObject({ id: 'p2', pathPrefix: '', separateDuties: false, validDays: 90, reviewers: [] })
  expect(docs).toEqual({ ...policy, reviewers: [...policy.reviewers], validDays: 30, updatedAt: 2 })
  await reviews.deletePolicy('p2')
  expect((await reviews.listPolicies()).map(({ id }) => id)).toEqual(['p1'])
}
