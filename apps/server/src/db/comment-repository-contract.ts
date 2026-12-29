/** What every driver's storage of comment threads must do. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { CommentAnchorRecord, CommentRecord, CommentRepository } from '../repositories/comments.ts'
import type { NotificationRepository } from '../repositories/notifications.ts'
import type { PageRecord, PageWriteRepository } from '../repositories/pages.ts'

export interface CommentContractRepositories {
  readonly comments: CommentRepository
  readonly notifications: NotificationRepository
  readonly pages: PageWriteRepository
}

const makePage = (id: string): PageRecord => ({
  id, path: `docs/${id}`, title: `Title ${id}`, description: '', icon: '', coverUrl: '', coverPosition: 'center',
  content: '', renderedHtml: '', toc: '[]', contentType: 'markdown', lifecycle: 'active', status: 'verified',
  labels: '[]', ownerId: null, reviewAt: null, publishAt: null, navOrder: null, pinned: false, spaceKey: 'docs',
  locale: 'und', authorId: null, createdAt: 1, updatedAt: 1,
})

const makeComment = (id: string, pageId: string, more: Partial<CommentRecord> = {}): CommentRecord => ({
  id, pageId, path: `docs/${pageId}`, body: `Text of ${id}`, authorId: 'somebody', resolvedAt: null, createdAt: 10, updatedAt: 10, ...more,
})

const makeAnchor = (commentId: string, pageId: string, more: Partial<CommentAnchorRecord> = {}): CommentAnchorRecord => ({
  commentId, pageId, blockId: 'p-4f8a21', kind: 'paragraph', quote: '二時に “run” 😀', exact: '二時に “run” 😀',
  prefix: 'before ', suffix: ' after', blockText: 'x'.repeat(2000), position: 3, lost: false, version: 1, createdAt: 10, updatedAt: 10, ...more,
})

const ids = (rows: ReadonlyArray<{ readonly comment: CommentRecord }>): string[] => rows.map(({ comment }) => comment.id)

export const checkCommentRepository = async ({ comments, notifications, pages }: CommentContractRepositories): Promise<void> => {
  const addPage = async (id: string): Promise<void> => {
    const page = makePage(id)
    await pages.create(page, {
      id: `${id}-created`, pageId: id, path: page.path, title: page.title, description: '', content: '', authorId: null, action: 'created', createdAt: 1,
    })
  }
  await addPage('one')
  await addPage('two')

  // A thread with its anchor and replies, which come back exactly as they were stored.
  const anchor = makeAnchor('root', 'one')
  await comments.insert(makeComment('root', 'one'), anchor)
  await comments.insert(makeComment('plain', 'one', { createdAt: 11 }))
  expect(await comments.insertReply(makeComment('reply', 'one', { createdAt: 12 }), 'root')).toBe(true)
  expect(await comments.insertReply(makeComment('late', 'one', { createdAt: 13 }), 'missing')).toBe(false)
  expect(ids(await comments.listByPageId('one'))).toEqual(['root', 'plain', 'reply'])
  expect(await comments.listDetails('one')).toEqual({
    anchors: [anchor], replies: [{ commentId: 'reply', threadId: 'root', pageId: 'one' }], sources: [],
  })
  expect(await comments.findThreadId('reply')).toBe('root')
  expect(await comments.findThreadId('root')).toBeNull()
  expect(await comments.findAnchor('root')).toEqual(anchor)
  expect(await comments.findAnchor('plain')).toBeUndefined()

  // Anchors follow only from the version that was read.
  await comments.moveAnchors([{ ...anchor, exact: 'moved', version: 2 }])
  await comments.moveAnchors([{ ...anchor, exact: 'too late', version: 2 }, { ...anchor, exact: 'again', lost: true, version: 3 }])
  expect(await comments.findAnchor('root')).toMatchObject({ exact: 'again', lost: true, version: 3 })
  await comments.saveAnchor(makeAnchor('root', 'one', { exact: 'by hand', version: 4 }))
  await comments.saveAnchor(makeAnchor('plain', 'one', { kind: 'list-item' }))
  expect((await comments.listDetails('one')).anchors.map(({ commentId, exact }) => [commentId, exact]).sort())
    .toEqual([['plain', '二時に “run” 😀'], ['root', 'by hand']])

  expect(await comments.resolve('root', 20, 20)).toBe(true)
  expect(await comments.resolve('root', null, 21)).toBe(true)
  expect(await comments.findById('root')).toMatchObject({ resolvedAt: null, updatedAt: 21 })

  // A comment with replies leaves a place for them, and goes with the last one.
  expect(await comments.delete('root')).toBe(true)
  expect(await comments.findById('root')).toMatchObject({ body: '', authorId: null })
  expect(await comments.findAnchor('root')).toBeDefined()
  expect(await comments.delete('reply')).toBe(true)
  expect(await comments.findById('root')).toBeUndefined()
  expect(await comments.delete('root')).toBe(false)
  expect(await comments.listDetails('one')).toMatchObject({ anchors: [{ commentId: 'plain' }], replies: [] })
  expect(await comments.delete('plain')).toBe(true)
  expect(await comments.listDetails('one')).toEqual({ anchors: [], replies: [], sources: [] })

  // Deleting a reply leaves a thread alone whose first comment is still there.
  await comments.insert(makeComment('kept', 'one'))
  await comments.insertReply(makeComment('answer', 'one'), 'kept')
  await comments.delete('answer')
  expect(ids(await comments.listByPageId('one'))).toEqual(['kept'])

  const source = { pageId: 'two', authorName: 'Someone else', importedBy: 'admin', importedAt: 50 }
  const imported = [
    { comment: makeComment('old', 'two', { authorId: null, resolvedAt: 5 }), threadId: null, anchor: makeAnchor('old', 'two'), source: { commentId: 'old', ...source } },
    { comment: makeComment('old-reply', 'two', { createdAt: 11 }), threadId: 'old', anchor: null, source: { commentId: 'old-reply', ...source } },
  ]
  expect(await comments.importMissing(imported)).toBe(2)
  await comments.updateBody('old', 'Changed here', 60)
  expect(await comments.importMissing([...imported, { ...imported[1]!, comment: makeComment('older', 'two'), source: { commentId: 'older', ...source } }])).toBe(1)
  expect(await comments.findById('old')).toMatchObject({ body: 'Changed here', resolvedAt: 5 })
  const details = await comments.listDetails('two')
  expect(details.sources.map(({ commentId, authorName }) => [commentId, authorName]).sort())
    .toEqual([['old', 'Someone else'], ['old-reply', 'Someone else'], ['older', 'Someone else']])
  expect(ids(await comments.listAll()).sort()).toEqual(['kept', 'old', 'old-reply', 'older'])
  expect((await comments.listDetails()).replies).toHaveLength(2)

  // Notifications know a comment by its id, wherever its page is now.
  const notification = { id: 'comment:old:reader', userId: 'reader', kind: 'comment', path: 'docs/two', message: 'First', payload: '{}', readAt: null, createdAt: 1 }
  await notifications.insertOnce(notification)
  await notifications.insertOnce({ ...notification, message: 'Second' })
  expect((await notifications.listByUser('reader', 10)).map(({ message }) => message)).toEqual(['First'])
  const target = { path: 'docs/two', title: 'Title two', status: 'verified', publishAt: null, lifecycle: 'active' } as const
  expect(await notifications.findCommentPages(['old', 'gone'])).toEqual([{ commentId: 'old', ...target }])
  expect(await notifications.findPagesById(['two', 'gone'])).toEqual([{ pageId: 'two', ...target }])
  expect(await notifications.findCommentPages([])).toEqual([])

  // A page that is purged takes everything along.
  await pages.purge('two', 'docs/two')
  expect(await comments.listDetails('two')).toEqual({ anchors: [], replies: [], sources: [] })
  expect(await notifications.findCommentPages(['old'])).toEqual([])
}
