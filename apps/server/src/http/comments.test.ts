import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, test } from 'bun:test'
import { unzipSync, strFromU8 } from 'fflate'
import { listBlocks, type PageInput, userMention } from '@kawaii-wiki/core'
import type { CommentView } from '../services/comments.ts'
import type { NotificationView } from '../services/notifications.ts'
import { createCollabHub } from '../realtime/collab.ts'
import { createClient } from '../realtime/collab-test-support.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { type Account, callTool, closeWikis, createWiki, type Json, type Wiki } from './mcp-test-support.ts'

// Each account costs a password hash.
setDefaultTimeout(30_000)
afterEach(() => {
  setSystemTime()
  closeWikis()
})

const TEXT = [
  '# Deployment',
  '',
  'Every release is built twice and compared byte for byte.',
  '',
  'The rollback takes about ten minutes on a quiet day.',
  '',
  '- Ask the operator on duty',
  '- Write down the version',
].join('\n')
const PATH = 'docs/deploy'

type Notification = NotificationView & { readonly payload: Json }

const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('Admin')
  const writer = await wiki.editor(admin, 'Writer')
  const reader = await wiki.account('Rita Reader')
  const addPage = (page: Partial<PageInput> = {}, account: Account = writer) =>
    wiki.must('POST', '/api/pages', account.token, { path: PATH, title: 'Deployment', content: TEXT, status: 'verified', ...page })
  const edit = (content: string, account: Account = writer, path = PATH) =>
    wiki.must('PUT', `/api/page?path=${path}`, account.token, { content })
  const send = (account: Account | null, input: Json) => wiki.request('POST', '/api/page/comments', account?.token, { path: PATH, ...input })
  const comment = async (account: Account, input: Json): Promise<CommentView> => {
    const { status, body } = await send(account, input)
    if (status !== 200) throw new Error(`comment: ${status} ${JSON.stringify(body)}`)
    return body.comment as CommentView
  }
  const change = async (account: Account, method: string, path: string, body?: unknown): Promise<CommentView> =>
    (await wiki.must(method, `/api/page/comments/${path}`, account.token, body)).comment as CommentView
  const list = async (account: Account | null = reader, path = PATH): Promise<CommentView[]> =>
    (await wiki.request('GET', `/api/page/comments?path=${path}`, account?.token)).body.comments as CommentView[]
  const notifications = async (account: Account): Promise<Notification[]> =>
    ((await wiki.must('GET', '/api/notifications', account.token)).notifications as Notification[])
      .filter(({ kind }) => kind === 'comment' || kind === 'mention')
  const told = async (account: Account): Promise<unknown[]> => (await notifications(account)).map(({ kind, payload }) => payload.event ?? kind)
  const blockOf = async (text: string, path = PATH): Promise<string> => {
    const page = (await wiki.must('GET', `/api/page?path=${path}`, admin.token)).page as { renderedHtml: string }
    return listBlocks(page.renderedHtml).find((block) => block.text.includes(text))!.id
  }
  return { wiki, admin, writer, reader, addPage, edit, send, comment, change, list, notifications, told, blockOf }
}

const audited = async (wiki: Wiki, admin: Account, action: string): Promise<Json[]> =>
  (await wiki.must('GET', `/api/admin/audit?action=${action}`, admin.token)).events as Json[]

describe('comment threads', () => {
  test('are about the page, a block, or words in it, and take replies', async () => {
    const { wiki, admin, writer, reader, addPage, comment, change, list, blockOf } = await setUp()
    await addPage()
    const onPage = await comment(reader, { body: 'About all of it' })
    expect(onPage).toMatchObject({ threadId: null, anchor: null, deleted: false, importedAt: null })
    const onBlock = await comment(reader, { body: 'Who?', anchor: { blockId: await blockOf('operator') } })
    expect(onBlock.anchor).toMatchObject({ kind: 'list-item', quote: 'Ask the operator on duty', exact: '', state: 'attached' })
    const onWords = await comment(reader, { body: 'Really?', anchor: { blockId: await blockOf('rollback'), exact: 'about ten  minutes' } })
    expect(onWords.anchor).toMatchObject({ quote: 'about ten minutes', exact: 'about ten minutes', prefix: 'The rollback takes ', state: 'attached' })

    const reply = await comment(writer, { body: 'Yes', threadId: onWords.id })
    // An answer to an answer belongs to the same thread.
    expect(await comment(reader, { body: 'Thanks', threadId: reply.id })).toMatchObject({ threadId: onWords.id, anchor: null })
    expect((await list()).map(({ body, threadId }) => [body, threadId])).toEqual([
      ['About all of it', null], ['Who?', null], ['Really?', null], ['Yes', onWords.id], ['Thanks', onWords.id],
    ])

    // The writer may edit the page, so they may also close the threads on it.
    expect((await change(writer, 'POST', `${reply.id}/resolve`)).id).toBe(onWords.id)
    expect((await list()).find(({ id }) => id === onWords.id)?.resolvedAt).toBeNumber()
    expect((await change(reader, 'POST', `${onWords.id}/reopen`)).resolvedAt).toBeNull()
    expect((await audited(wiki, admin, 'comment.reopen'))[0]).toMatchObject({ userId: reader.id, path: PATH, data: { commentId: onWords.id } })

    // Deleting the first comment keeps the discussion below it.
    await wiki.must('DELETE', `/api/page/comments/${onWords.id}`, reader.token)
    const left = await list()
    expect(left.find(({ id }) => id === onWords.id)).toMatchObject({ body: '', deleted: true, authorId: null, authorName: null, anchor: { quote: 'about ten minutes' } })
    for (const { id } of left.filter(({ threadId }) => threadId === onWords.id)) await wiki.must('DELETE', `/api/page/comments/${id}`, admin.token)
    expect((await list()).map(({ id }) => id)).toEqual([onPage.id, onBlock.id])
  })

  test('take their quote from the page, never from the client', async () => {
    const { reader, addPage, send, list, blockOf } = await setUp()
    await addPage()
    const refused = await send(reader, { body: 'x', anchor: { blockId: 'p-000000', exact: 'words that nobody wrote here' } })
    expect(refused.status).toBe(409)
    expect((await send(reader, { body: 'x', anchor: { blockId: 'p-000000' } })).status).toBe(409)
    // The block is gone under this id, but the words are there.
    const moved = await send(reader, { body: 'x', anchor: { blockId: 'p-000000', exact: 'built twice' } })
    expect(moved.body.comment).toMatchObject({ anchor: { blockId: await blockOf('built twice'), quote: 'built twice' } })
    expect((await send(reader, { body: 'x', threadId: 'unknown' })).status).toBe(404)
    expect(await list()).toHaveLength(1)
  })

  test('belong to one page', async () => {
    const { reader, writer, addPage, comment, send } = await setUp()
    await addPage()
    await addPage({ path: 'docs/other', title: 'Other' })
    const thread = await comment(reader, { body: 'Here' })
    expect((await send(writer, { path: 'docs/other', body: 'There', threadId: thread.id })).status).toBe(404)
  })

  test('follow edits by other people, and stay when their place is gone', async () => {
    const { wiki, admin, writer, reader, addPage, edit, comment, change, list, blockOf } = await setUp()
    await addPage()
    const words = await comment(reader, { body: 'Really?', anchor: { blockId: await blockOf('rollback'), exact: 'about ten minutes' } })
    const block = await comment(reader, { body: 'Who?', anchor: { blockId: await blockOf('operator') } })
    const anchorOf = async ({ id }: CommentView) => (await list()).find((entry) => entry.id === id)!.anchor!

    await edit(TEXT.replace('about ten minutes', 'about twenty minutes').replace('# Deployment', '# Deployment\n\nNew first paragraph.'), admin)
    expect(await anchorOf(words)).toMatchObject({ exact: 'about twenty minutes', quote: 'about ten minutes', blockId: await blockOf('rollback'), state: 'changed' })
    expect(await anchorOf(block)).toMatchObject({ state: 'attached' })

    // Several saves later, each a small step, nothing is left of the first words.
    await edit(TEXT.replace('The rollback takes about ten minutes on a quiet day.', 'The rollback takes twenty minutes on a day without traffic.'))
    await edit(TEXT.replace('The rollback takes about ten minutes on a quiet day.', 'A rollback needs twenty minutes when there is no traffic.'))
    expect((await anchorOf(words)).state).not.toBe('detached')

    await edit('# Deployment\n\nSee the other page.')
    const lost = await list()
    expect(lost).toHaveLength(2)
    expect(lost.map(({ body, anchor }) => [body, anchor?.state, anchor?.quote])).toEqual([
      ['Really?', 'detached', 'about ten minutes'], ['Who?', 'detached', 'Ask the operator on duty'],
    ])

    const attached = await change(writer, 'PUT', `${words.id}/anchor`, { blockId: await blockOf('other page'), exact: 'the other page' })
    expect(attached.anchor).toMatchObject({ exact: 'the other page', quote: 'about ten minutes', state: 'changed' })
    expect((await audited(wiki, admin, 'comment.attach'))[0]).toMatchObject({ userId: writer.id, path: PATH })
    // Going back to the old text brings the other one back.
    const { revisions } = await wiki.must('GET', `/api/page/history?path=${PATH}`, admin.token)
    const old = (revisions as Array<{ id: string; content: string }>).find(({ content }) => content === TEXT)!
    await wiki.must('POST', '/api/page/restore-revision', writer.token, { path: PATH, revisionId: old.id })
    expect(await anchorOf(block)).toMatchObject({ state: 'attached', blockId: await blockOf('operator') })
  })

  test('follow two people who type at once, from one autosave to the next', async () => {
    const { wiki, writer, reader, addPage, comment, list, blockOf } = await setUp()
    await addPage()
    const words = await comment(reader, { body: 'Really?', anchor: { blockId: await blockOf('rollback'), exact: 'about ten minutes' } })
    const block = await comment(reader, { body: 'Who?', anchor: { blockId: await blockOf('operator') } })
    const page = await wiki.must('GET', `/api/page?path=${PATH}`, writer.token)
    const stored = { text: TEXT, updatedAt: (page.page as { updatedAt: number }).updatedAt }
    const services = createSqliteDatabaseAdapter(wiki.db).createServices({})
    let saves = 0
    const hub = createCollabHub({
      debounceMs: 5,
      maxWaitMs: 10,
      persist: async (room, text, expectedUpdatedAt, principal) => {
        const saved = await services.pages.saveContent(room, text, principal, expectedUpdatedAt)
        if (!saved.ok) throw new Error(saved.error.message)
        saves += 1
        return saved.value.updatedAt
      },
    })
    try {
      const [first, second] = [createClient(hub, PATH, () => stored), createClient(hub, PATH, () => stored)]
      for (const client of [first, second]) client.connect(null, { id: writer.id, role: 'editor' })
      for (const letter of 'Read this before you begin.\n\n') {
        first.insertBefore('Every release', letter)
        second.insertBefore('The rollback', letter.trim() || ' ')
        await Bun.sleep(3)
      }
      second.insertBefore('operator on duty', 'experienced ')
      await Bun.sleep(200)
      expect(saves).toBeGreaterThan(2)
    } finally {
      hub.stop()
    }
    expect((await list()).map(({ id, anchor }) => [id, anchor?.state, anchor?.exact || anchor?.blockId])).toEqual([
      [words.id, 'attached', 'about ten minutes'], [block.id, 'changed', await blockOf('experienced operator')],
    ])
  })

  test('move with their page, and follow links that a move rewrites', async () => {
    const { wiki, writer, reader, addPage, comment, list, blockOf } = await setUp()
    await addPage()
    await addPage({ path: 'docs/index', title: 'Index', content: 'Read [/docs/deploy](/docs/deploy) before you begin.' })
    const thread = await comment(reader, { body: 'Moves', anchor: { blockId: await blockOf('rollback') } })
    const other = await comment(reader, { path: 'docs/index', body: 'Stays', anchor: { blockId: await blockOf('before', 'docs/index') } })
    await wiki.must('POST', '/api/page/move', writer.token, { oldPath: PATH, newPath: 'ops/deploy' })
    expect(await list(reader, 'ops/deploy')).toMatchObject([{ id: thread.id, anchor: { state: 'attached' } }])
    expect((await list(reader, 'docs/index'))[0]).toMatchObject({ id: other.id, anchor: { blockId: await blockOf('before', 'docs/index') } })
  })
})

describe('without access to the page', () => {
  test('its comments, quotes and notifications are out of reach, also of those who wrote them', async () => {
    const { wiki, admin, writer, reader, addPage, comment, list, notifications, blockOf } = await setUp()
    await addPage()
    const thread = await comment(reader, { body: 'SECRET-BODY', anchor: { blockId: await blockOf('rollback'), exact: 'ten minutes' } })
    await comment(writer, { body: 'An answer', threadId: thread.id })
    expect(await notifications(reader)).toMatchObject([{ path: PATH, payload: { event: 'reply', commentId: expect.any(String), threadId: thread.id, title: 'Deployment', author: 'Writer' } }])

    await wiki.must('PUT', `/api/page?path=${PATH}`, admin.token, { title: 'SECRET-TITLE', status: 'draft' })
    expect(await list()).toBeUndefined()
    expect(await notifications(reader)).toEqual([])
    const changes = () => [
      wiki.request('PUT', `/api/page/comments/${thread.id}`, reader.token, { body: 'x' }),
      wiki.request('POST', `/api/page/comments/${thread.id}/resolve`, reader.token),
      wiki.request('POST', `/api/page/comments/${thread.id}/reopen`, reader.token),
      wiki.request('PUT', `/api/page/comments/${thread.id}/anchor`, reader.token, { blockId: 'heading' }),
      wiki.request('DELETE', `/api/page/comments/${thread.id}`, reader.token),
    ]
    const refusals = await Promise.all([...changes(), wiki.request('POST', `/api/page/comments/unknown/resolve`, reader.token)])
    // The same answer as for a comment that never was.
    for (const { status, body } of refusals) expect({ status, body }).toEqual({ status: 404, body: refusals.at(-1)!.body })
    expect(JSON.stringify(wiki.events)).not.toContain('SECRET-BODY')

    // An editor still finds it, under its new title.
    expect((await notifications(writer))[0]).toMatchObject({ path: PATH, payload: { title: 'SECRET-TITLE' } })

    // A rule for the path refuses as it does for the page.
    await wiki.must('PUT', `/api/page?path=${PATH}`, admin.token, { status: 'verified' })
    await wiki.must('POST', '/api/admin/page-rules', admin.token, { subjectType: 'user', subjectId: reader.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: PATH })
    for (const { status, body } of await Promise.all(changes())) {
      expect(status).toBe(403)
      expect(JSON.stringify(body)).not.toMatch(/SECRET|ten minutes/)
    }
    expect(await notifications(reader)).toEqual([])
  })

  test('nobody is told, named or offered as a mention', async () => {
    const { wiki, admin, writer, reader, addPage, comment, notifications, told } = await setUp()
    await addPage({ status: 'draft' })
    const written = await comment(writer, { body: `${userMention({ id: reader.id, name: 'Rita Reader' })} and @rita.reader` })
    expect(written.mentionedUsers).toEqual([])
    expect(await notifications(reader)).toEqual([])
    const suggest = async (account: Account, query: string) => wiki.request('GET', `/api/mentions?${query}`, account.token)
    expect((await suggest(writer, `path=${PATH}&q=rita&in=comment`)).body).toEqual({ users: [], pages: [] })
    // Its text will be read later, so there the reader can be mentioned.
    expect((await suggest(writer, `path=${PATH}&q=rita`)).body.users).toEqual([{ id: reader.id, name: 'Rita Reader' }])
    // A hidden page is not offered, and asking about it is like asking about none.
    expect((await suggest(reader, `path=${PATH}&q=depl`)).status).toBe(404)
    expect((await suggest(reader, 'path=docs/none&q=depl')).status).toBe(404)
    await addPage({ path: 'docs/open', title: 'Open' })
    expect((await suggest(reader, 'path=docs/open&q=deploy')).body).toEqual({ users: [], pages: [] })
    expect((await suggest(writer, 'path=docs/open&q=deploy')).body.pages).toEqual([{ path: PATH, title: 'Deployment' }])
    expect((await wiki.request('GET', '/api/mentions?path=docs/open&q=rita')).status).toBe(401)

    // A page rule against one person.
    await wiki.deny(admin, 'page:read', 'docs/', 'viewers')
    await comment(writer, { path: 'docs/open', body: userMention({ id: reader.id, name: 'Rita Reader' }) })
    expect(await told(reader)).toEqual([])
    expect((await suggest(writer, 'path=docs/open&q=rita')).body.users).toEqual([])
  })
})

describe('where a rule hides the comments of a readable page', () => {
  test('they are not listed, found, changed or announced, and nobody is mentioned to them', async () => {
    const { wiki, admin, writer, reader, addPage, send, comment, list, notifications, told } = await setUp()
    await addPage()
    const own = await comment(reader, { body: 'Mine' })
    await comment(writer, { body: 'zebrasecret', threadId: own.id })
    expect(await told(reader)).toEqual(['reply'])
    const search = async (query: string, account: Account | null = reader) => (await wiki.request('GET', `/api/search?q=${query}`, account?.token)).body
    expect(await search('zebrasecret')).toMatchObject({ total: 1, hits: [{ kind: 'comment' }] })

    await wiki.deny(admin, 'comment:read', 'docs', 'viewers')
    const { comments, policy } = await wiki.must('GET', `/api/page/comments?path=${PATH}`, reader.token)
    expect(comments).toEqual([])
    expect(policy).toMatchObject({ visible: false, manageable: false })
    expect(await search('zebrasecret')).toMatchObject({ total: 0, hits: [] })
    expect(await search('rollback')).toMatchObject({ total: 1, hits: [{ path: PATH, kind: 'page' }] })
    expect(await notifications(reader)).toEqual([])
    for (const { status, body } of await Promise.all([
      wiki.request('PUT', `/api/page/comments/${own.id}`, reader.token, { body: 'x' }),
      wiki.request('POST', `/api/page/comments/${own.id}/resolve`, reader.token),
      wiki.request('POST', `/api/page/comments/${own.id}/reopen`, reader.token),
      wiki.request('PUT', `/api/page/comments/${own.id}/anchor`, reader.token, { blockId: 'deployment' }),
      wiki.request('DELETE', `/api/page/comments/${own.id}`, reader.token),
    ])) {
      expect(status).toBe(403)
      expect(JSON.stringify(body)).not.toContain('Mine')
    }

    const mention = userMention({ id: reader.id, name: 'Rita Reader' })
    expect((await comment(writer, { body: `${mention} and @rita.reader`, threadId: own.id })).mentionedUsers).toEqual([])
    expect((await wiki.must('GET', `/api/mentions?path=${PATH}&q=rita&in=comment`, writer.token)).users).toEqual([])
    expect(await notifications(reader)).toEqual([])

    // Writing is a permission of its own. The answer holds what the person sent.
    expect((await send(reader, { body: 'A word from me' })).body.comment).toMatchObject({ body: 'A word from me' })
    // Everybody else goes on as before.
    expect(await list(writer)).toHaveLength(4)
    expect(await search('zebrasecret', writer)).toMatchObject({ total: 1 })
    expect(await list(null)).toHaveLength(4)
  })

  test('visitors see comments unless a rule is about them', async () => {
    const { wiki, admin, writer, addPage, comment, list } = await setUp()
    await addPage()
    await addPage({ path: 'open/page' })
    await comment(writer, { body: 'zebrasecret' })
    await comment(writer, { path: 'open/page', body: 'zebrasecret' })
    const found = async () => (await wiki.request('GET', '/api/search?q=zebrasecret&limit=1')).body
    expect(await list(null)).toHaveLength(1)
    expect(await found()).toMatchObject({ total: 2, hasMore: true })
    await wiki.must('POST', '/api/admin/page-rules', admin.token, { subjectType: 'anonymous', subjectId: null, action: 'comment:read', effect: 'deny', matcher: 'prefix', pattern: 'docs' })
    expect(await list(null)).toEqual([])
    expect(await list(null, 'open/page')).toHaveLength(1)
    expect(await found()).toMatchObject({ total: 1, hasMore: false, hits: [{ path: 'open/page' }] })
  })
})

describe('mentions', () => {
  test('of a chosen account reach that account, also when names are alike', async () => {
    const { wiki, writer, addPage, comment, told } = await setUp()
    const register = async (address: string): Promise<Account> => {
      const { body } = await wiki.request('POST', '/api/auth/register', undefined, { email: `${address}@example.test`, name: 'Sam', password: 'password' })
      return { token: body.token as string, id: (body.user as Json).id as string }
    }
    const [first, second] = [await register('one'), await register('two')]
    await addPage()
    const chosen = await comment(writer, { body: `Ask ${userMention({ id: second.id, name: 'Sam' })}.` })
    expect(chosen.mentionedUsers).toEqual([{ id: second.id, name: 'Sam' }])
    expect([await told(first), await told(second)]).toEqual([[], ['mention']])

    // A typed name that two people have means nobody.
    const typed = await comment(writer, { body: 'Ask @sam.' })
    expect(typed).toMatchObject({ mentions: ['sam'], mentionedUsers: [] })
    expect([await told(first), await told(second)]).toEqual([[], ['mention']])
    expect((await comment(writer, { body: '@rita.reader?' })).mentionedUsers).toMatchObject([{ name: 'Rita Reader' }])

    // An account that is found by its address is told, but the answer does not confirm the address.
    expect((await comment(writer, { body: '@two, please' })).mentionedUsers).toEqual([])
    expect(await told(second)).toEqual(['mention', 'mention'])
  })

  test('tell each person once, with the most personal reason, and never the writer', async () => {
    const { wiki, writer, reader, addPage, comment, change, told, notifications } = await setUp()
    await addPage()
    const mention = userMention({ id: writer.id, name: 'Writer' })
    // The writer owns the page and is mentioned twice.
    const thread = await comment(reader, { body: `${mention} ${mention} look` })
    expect(await told(writer)).toEqual(['mention'])
    expect(await told(reader)).toEqual([])
    await change(reader, 'PUT', thread.id, { body: `${mention} look again` })
    expect(await told(writer)).toEqual(['mention'])

    const plain = await comment(writer, { body: 'Nobody yet' })
    expect(await told(reader)).toEqual([])
    await change(writer, 'PUT', plain.id, { body: `Now ${userMention({ id: reader.id, name: 'Rita Reader' })}` })
    expect(await told(reader)).toEqual(['mention'])

    // Several answers to a thread that was not looked at yet are one entry.
    for (const body of ['One', 'Two', 'Three']) await comment(writer, { body, threadId: thread.id })
    expect(await told(reader)).toEqual(['reply', 'mention'])
    await wiki.must('POST', '/api/notifications/read', reader.token, {})
    await comment(writer, { body: 'Four', threadId: thread.id })
    expect(await told(reader)).toEqual(['reply', 'reply', 'mention'])
    expect(JSON.stringify(await notifications(reader))).not.toContain('Four')
  })

  test('answers are announced after an unread one was deleted', async () => {
    const { wiki, writer, reader, addPage, comment, told } = await setUp()
    await addPage()
    const thread = await comment(reader, { body: 'A question' })
    const first = await comment(writer, { body: 'One', threadId: thread.id })
    await wiki.must('DELETE', `/api/page/comments/${first.id}`, writer.token)
    expect(await told(reader)).toEqual([])
    await comment(writer, { body: 'Two', threadId: thread.id })
    await comment(writer, { body: 'Three', threadId: thread.id })
    expect(await told(reader)).toEqual(['reply'])
  })

  test('are told to somebody who heard of the comment before the edit that names them', async () => {
    const { writer, reader, addPage, comment, change, told } = await setUp()
    await addPage()
    const { id } = await comment(reader, { body: 'Hello' })
    expect(await told(writer)).toEqual(['comment'])
    const mention = userMention({ id: writer.id, name: 'Writer' })
    for (const body of [`Hello ${mention}`, 'Hello', `Hello again ${mention}`]) await change(reader, 'PUT', id, { body })
    expect(await told(writer)).toEqual(expect.arrayContaining(['comment', 'mention']))
    expect(await told(writer)).toHaveLength(2)
  })

  test('are listed by name for programs, chosen or typed, without any address', async () => {
    const { wiki, admin, writer, reader, addPage, comment, change } = await setUp()
    await addPage()
    const mention = userMention({ id: reader.id, name: 'Rita Reader' })
    const written = await comment(writer, { body: `${mention}, @writer and @rita.reader` })
    expect(written.mentions).toEqual(['writer', 'rita.reader'])
    expect((await change(writer, 'PUT', written.id, { body: `Only ${mention}` })).mentions).toEqual(['rita.reader'])
    expect(await audited(wiki, admin, 'comment.create')).toMatchObject([{ data: { mentions: ['writer', 'rita.reader'] } }])

    // Nobody is behind a link to an unknown account, and a name that is an address stays private.
    const { body } = await wiki.request('POST', '/api/auth/register', undefined, { email: 'solo@example.test', name: 'solo@example.test', password: 'password' })
    const solo = (body.user as Json).id as string
    expect((await comment(writer, { body: `${userMention({ id: solo, name: 'S' })} ${userMention({ id: 'nobody', name: 'Nobody' })}` })).mentions).toEqual([])
  })

  test('in a page that comes back from the trash are not told again', async () => {
    const { wiki, admin, reader, addPage, edit, told } = await setUp()
    const mention = userMention({ id: reader.id, name: 'Rita Reader' })
    await addPage({ content: `Ask ${mention} first.` })
    expect(await told(reader)).toEqual(['mention'])
    // The next day, the same mention would be news.
    setSystemTime(new Date(Date.now() + 3 * 86_400_000))
    await wiki.must('DELETE', `/api/page?path=${PATH}`, admin.token)
    await wiki.must('POST', '/api/page/restore', admin.token, { path: PATH })
    expect(await told(reader)).toEqual(['mention'])
    await edit('Ask nobody.')
    await edit(`Ask ${mention} after all.`)
    expect(await told(reader)).toEqual(['mention', 'mention'])
  })

  test('in the text of a page tell people when they can read it, and not again', async () => {
    const { wiki, writer, reader, addPage, edit, told, notifications } = await setUp()
    const mention = userMention({ id: reader.id, name: 'Rita Reader' })
    await addPage({ status: 'draft', content: `${mention} wrote this.` })
    expect(await told(reader)).toEqual([])
    await wiki.must('PUT', `/api/page?path=${PATH}`, writer.token, { status: 'verified' })
    expect(await notifications(reader)).toMatchObject([{ kind: 'mention', path: PATH, message: 'Writer mentioned you on Deployment', payload: { title: 'Deployment', author: 'Writer' } }])
    await edit(`${mention} wrote this, and more.`)
    await edit('Nobody wrote this.')
    await edit(`${mention} wrote this after all.`)
    expect(await told(reader)).toEqual(['mention'])
    // Code shows how to mention somebody, and mentions nobody.
    await addPage({ path: 'docs/help', content: `\`${mention}\`` })
    expect(await told(reader)).toEqual(['mention'])
  })

  test('are limited in number', async () => {
    const { reader, addPage, send } = await setUp()
    await addPage()
    const many = Array.from({ length: 21 }, (_, index) => userMention({ id: `user-${index}`, name: `N${index}` })).join(' ')
    expect((await send(reader, { body: many })).status).toBe(422)
  })
})

test('replies count against the limit for comments', async () => {
  const { reader, addPage, comment, send } = await setUp()
  await addPage()
  const thread = await comment(reader, { body: 'First' })
  const answers = []
  for (let index = 0; index < 10; index += 1) answers.push((await send(reader, { body: `Answer ${index}`, threadId: thread.id })).status)
  expect(answers).toEqual([...Array.from({ length: 9 }, () => 200), 429])
})

describe('comments in a backup', () => {
  test('come back with threads, places, state, authors and times', async () => {
    const { wiki, admin, writer, reader, addPage, comment, change, blockOf, list } = await setUp()
    await addPage()
    const thread = await comment(reader, { body: 'Really?', anchor: { blockId: await blockOf('rollback'), exact: 'ten minutes' } })
    await comment(writer, { body: 'Yes', threadId: thread.id })
    await change(writer, 'POST', `${thread.id}/resolve`)
    const gone = await comment(reader, { body: 'Deleted' })
    await comment(writer, { body: 'Answer to something deleted', threadId: gone.id })
    await wiki.must('DELETE', `/api/page/comments/${gone.id}`, reader.token)
    const before = await list()

    const backup = await wiki.must('GET', '/api/export/site', admin.token)
    const zip = await wiki.app.handle(new Request('http://localhost/api/export/site?format=zip', { headers: { authorization: `Bearer ${admin.token}` } }))
    const manifest = JSON.parse(strFromU8(unzipSync(new Uint8Array(await zip.arrayBuffer()))['manifest.json']!)) as Json
    expect(manifest.pages).toEqual(backup.pages)

    // Another wiki, without these accounts.
    const other = createWiki()
    const owner = await other.account('Owner')
    const restore = () => other.must('POST', '/api/import/site', owner.token, { pages: backup.pages })
    await restore()
    const restored = async () => (await other.must('GET', `/api/page/comments?path=${PATH}`, owner.token)).comments as CommentView[]
    const contents = (comments: CommentView[]) => comments.map((comment) => ({ ...comment, importedAt: null }))
    expect(contents(await restored())).toEqual(contents(before))
    expect((await restored()).every(({ importedAt }) => importedAt !== null)).toBe(true)
    await restore()
    expect(await restored()).toHaveLength(before.length)
    // And from there once more.
    const second = await other.must('GET', '/api/export/site', owner.token)
    expect((second.pages as Json[])[0]!.comments).toEqual((backup.pages as Json[])[0]!.comments!)

    // Into the wiki that it came from: only what is missing.
    await wiki.must('DELETE', `/api/page/comments/${thread.id}`, reader.token)
    await wiki.must('POST', '/api/import/site', admin.token, { pages: backup.pages })
    expect((await list()).find(({ id }) => id === thread.id)?.deleted).toBe(true)
  })

  test('are left out where they make no sense, and tell nobody', async () => {
    const { wiki, admin, reader, list, notifications } = await setUp()
    const page = (comments: unknown[]) => ({ path: PATH, title: 'Deployment', content: `${userMention({ id: reader.id, name: 'Rita Reader' })}`, labels: '[]', status: 'verified', comments })
    await wiki.must('POST', '/api/import/site', admin.token, { pages: [page([
      null, 'text', { id: 'no-time', body: 'x' }, { id: 'empty', body: ' ', createdAt: 1 },
      { id: 'reply', threadId: 'missing', body: '@rita.reader', createdAt: 2, authorName: 'Someone' },
      { id: 'odd', body: 'odd anchor', createdAt: 3, anchor: { kind: 'nonsense', blockId: 7 } },
    ])] })
    expect((await list()).map(({ id, threadId, authorName, anchor }) => [id, threadId, authorName, anchor])).toEqual([
      ['reply', null, 'Someone', null], ['odd', null, null, null],
    ])
    expect(await notifications(reader)).toEqual([])
  })
})

test('MCP clients see threads with their quotes, and can answer and quote', async () => {
  const { wiki, writer, addPage, edit, list } = await setUp()
  await addPage()
  const key = await wiki.key(writer)
  const add = (args: Json) => callTool(wiki, key, 'add_comment', { path: PATH, idempotencyKey: crypto.randomUUID(), ...args })
  const { data } = await add({ body: 'How long?', quote: 'about ten minutes' })
  await add({ body: 'As long as it takes', threadId: data.commentId })
  expect((await callTool(wiki, key, 'list_comments', { path: PATH })).data.comments).toMatchObject([
    { id: data.commentId, body: 'How long?', threadId: null, anchor: { state: 'attached', quote: 'about ten minutes', blockKind: 'paragraph' } },
    { body: 'As long as it takes', threadId: data.commentId, anchor: null },
  ])
  expect((await add({ body: 'x', quote: 'nobody wrote these words' })).refusal).toContain('does not contain this text')
  expect((await add({ body: 'x', threadId: 'unknown' })).refusal).toContain('no comment "unknown"')
  expect((await add({ body: 'x', threadId: data.commentId, quote: 'twice' })).refusal).toContain('not both')
  await edit('Nothing left.')
  expect((await list())[0]!.anchor!.state).toBe('detached')
})

test('a comment that says nothing about threads works as before', async () => {
  const { wiki, reader, addPage } = await setUp()
  await addPage()
  const { comment } = await wiki.must('POST', '/api/page/comments', reader.token, { path: PATH, body: 'Hi @writer' })
  expect(comment).toMatchObject({ path: PATH, body: 'Hi @writer', authorId: reader.id, authorName: 'Rita Reader', mentions: ['writer'], resolvedAt: null })
  const listed = await wiki.must('GET', `/api/page/comments?path=${PATH}`, reader.token)
  expect(listed.policy).toEqual({ mode: 'authenticated', visible: true, writable: true, groupKey: null, manageable: false, archived: false })
})
