import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PageInput, Principal } from '@kawaii-wiki/core'
import { createDb, type DB } from '../db/client.ts'
import { createSqliteAdminRepository } from '../db/repositories/admin.ts'
import { createSqliteAuthzRepository } from '../db/repositories/authz.ts'
import { createSqliteReviewRepository } from '../db/repositories/reviews.ts'
import { createEventBus } from '../realtime/bus.ts'
import type { Services } from '../services/index.ts'
import { createReviewReminderService, type ReviewReminderEvent } from '../services/review-reminders.ts'
import type { PageReviewView, ReviewOverview, ReviewSummary, WaitingReview } from '../services/reviews.ts'
import type { AutomationEvent } from '../services/webhooks.ts'
import { createGitSyncHandlers } from '../storage/git-sync.ts'
import { createApp, type App } from './app.ts'
import { createSqliteDatabaseAdapter } from './database-adapter.ts'
import { callTool } from './mcp-test-support.ts'
import { announceReviewReminder } from './review-events.ts'
import { testEnv } from './test-support.ts'

const TIMEOUT_MS = 30_000
const DAY = 24 * 60 * 60 * 1000
const silent = { info: () => {}, warn: () => {}, error: () => {} }

interface Account {
  readonly id: string
  readonly token: string
}

const open: Array<() => void> = []
afterEach(() => { for (const close of open.splice(0)) close() })

const createWiki = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reviews-'))
  const db: DB = createDb(':memory:')
  const database = createSqliteDatabaseAdapter(db)
  const app: App = createApp({ database, env: testEnv(dir), logger: silent })
  // What another server instance on the same database would run.
  const services: Services = database.createServices({})
  open.push(() => {
    app.server?.stop(true)
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const request = (method: string, path: string, account: Account | null, body?: unknown): Promise<Response> =>
    app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: {
        ...(body === undefined || body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...(account ? { authorization: `Bearer ${account.token}` } : {}),
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    }))
  const send = async <T = any>(method: string, path: string, account: Account | null, body?: unknown): Promise<T> => {
    const response = await request(method, path, account, body)
    if (response.status !== 200) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`)
    return await response.json() as T
  }
  const status = async (...args: Parameters<typeof request>): Promise<number> => (await request(...args)).status
  const error = async (...args: Parameters<typeof request>): Promise<{ kind: string; message: string }> =>
    (await (await request(...args)).json() as { error: { kind: string; message: string } }).error

  const register = async (name: string): Promise<Account> => {
    const { token, user } = await send('POST', '/api/auth/register', null, { email: `${name}@example.com`, name, password: 'password' })
    return { id: user.id, token }
  }
  const admin = await register('Admin')
  const editor = async (name: string): Promise<Account> => {
    const account = await register(name)
    await send('PUT', '/api/admin/users/role', admin, { userId: account.id, role: 'editor' })
    return account
  }
  const addPage = (account: Account, page: Partial<PageInput> & { path: string }) =>
    send('POST', '/api/pages', account, { title: 'Guide', content: 'First text', status: 'verified', ...page })
  const reviewOf = (path: string, account: Account | null): Promise<PageReviewView> => send('GET', `/api/page/review?path=${path}`, account)
  const summaryOf = async (path: string): Promise<ReviewSummary | null> =>
    (await send('GET', `/api/page?path=${path}`, admin)).review
  const submit = (account: Account, path: string, more: Record<string, unknown> = {}): Promise<{ review: ReviewSummary }> =>
    send('POST', '/api/page/review/submit', account, { path, ...more })
  const decision = async (action: string, account: Account, path: string, more: Record<string, unknown> = {}) =>
    [`/api/page/review/${action}`, account, { path, revisionId: (await summaryOf(path))?.revisionId ?? 'none', ...more }] as const
  const decide = async (...args: Parameters<typeof decision>): Promise<{ review: ReviewSummary }> => send('POST', ...await decision(...args))
  const refusal = async (...args: Parameters<typeof decision>) => error('POST', ...await decision(...args))
  const auditOf = async (action: string) =>
    (await send('GET', `/api/admin/audit?action=${action}`, admin)).events as Array<{ userId: string | null; path: string; data: Record<string, unknown> }>
  const notificationsOf = async (account: Account): Promise<Array<Record<string, unknown>>> =>
    (await send('GET', '/api/notifications', account)).notifications
      .filter(({ kind }: { kind: string }) => kind === 'review')
      .map(({ payload }: { payload: { event: string } }) => payload)

  return { app, db, services, admin, editor, register, request, send, status, error, addPage, reviewOf, summaryOf, submit, decide, refusal, auditOf, notificationsOf }
}

type Wiki = Awaited<ReturnType<typeof createWiki>>

const verify = async (wiki: Wiki, author: Account, reviewer: Account, path: string): Promise<ReviewSummary> => {
  await wiki.submit(author, path)
  return (await wiki.decide('approve', reviewer, path)).review
}

describe('review workflow', () => {
  test('from submission to a verified revision, in the interface, the API, the audit log and notifications', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a' })
    expect(await wiki.summaryOf('docs/a')).toBeNull()
    expect((await wiki.reviewOf('docs/a', writer)).actions).toEqual(['submit'])

    const { review } = await wiki.submit(writer, 'docs/a', { message: 'Please look', reviewers: [{ type: 'user', id: reviewer.id }] })
    expect(review).toMatchObject({ state: 'in-review', outdated: false, decidedAt: null, expiresAt: null })
    expect((await wiki.error('POST', '/api/page/review/submit', writer, { path: 'docs/a' })).kind).toBe('conflict')
    const { reviews: waiting } = await wiki.send<{ reviews: WaitingReview[] }>('GET', '/api/reviews/waiting', reviewer)
    expect(waiting).toMatchObject([{ path: 'docs/a', title: 'Guide', message: 'Please look', submittedBy: { name: 'Writer' }, approvals: 0 }])
    expect((await wiki.send('GET', '/api/reviews/waiting', writer)).reviews).toEqual([])
    expect((await wiki.send('GET', '/api/reviews/waiting', wiki.admin)).reviews).toEqual([]) // not asked
    expect(await wiki.notificationsOf(reviewer)).toMatchObject([{ event: 'requested', author: 'Writer', title: 'Guide' }])

    // The revision that people decide on has the submitted text.
    const { revisions } = await wiki.send('GET', '/api/page/history?path=docs/a', writer)
    expect(revisions.find(({ id }: { id: string }) => id === review.revisionId)).toMatchObject({ content: 'First text', action: 'submitted' })
    expect((await wiki.error('POST', '/api/page/review/approve', reviewer, { path: 'docs/a', revisionId: 'another' })).kind).toBe('conflict')
    expect((await wiki.reviewOf('docs/a', reviewer)).actions).toEqual(['approve', 'request-changes', 'withdraw'])

    expect((await wiki.refusal('request-changes', reviewer, 'docs/a', { comment: ' ' })).kind).toBe('validation')
    expect((await wiki.decide('request-changes', reviewer, 'docs/a', { comment: 'Too short' })).review.state).toBe('changes-requested')
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { content: 'Second text' })
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('changes-requested')
    expect((await wiki.refusal('approve', reviewer, 'docs/a')).kind).toBe('conflict')
    const second = (await wiki.submit(writer, 'docs/a')).review
    expect(second.revisionId).not.toBe(review.revisionId)
    const approved = (await wiki.decide('approve', reviewer, 'docs/a', { comment: 'Good' })).review
    expect(approved).toMatchObject({ state: 'verified', revisionId: second.revisionId })

    expect(await wiki.reviewOf('docs/a', writer)).toMatchObject({
      actions: ['submit', 'revoke'],
      lastApproval: { revisionId: second.revisionId, approvedAt: approved.decidedAt },
      details: { approvals: 1, requiredApprovals: 1, decisions: [{ person: { name: 'Reviewer' }, decision: 'approved', comment: 'Good', counts: true }] },
    })
    expect(await wiki.notificationsOf(writer)).toMatchObject([{ event: 'approved' }, { event: 'changes-requested' }])
    expect(await wiki.auditOf('page.review.approve')).toMatchObject([
      { userId: reviewer.id, path: 'docs/a', data: { revisionId: second.revisionId, step: 'approved', approvals: 1 } },
    ])
    expect(await wiki.auditOf('page.review.submit')).toHaveLength(2)

    // Readers see the state and the revision, but not who said what.
    const reader = await wiki.reviewOf('docs/a', null)
    expect(reader).toMatchObject({ review: { state: 'verified', revisionId: second.revisionId }, details: null, lastApproval: null, actions: [], rules: null })
    expect((await wiki.send('GET', '/api/page?path=docs/a', null)).page.status).toBe('verified') // the status is what it was

    expect((await wiki.refusal('revoke', reviewer, 'docs/a')).kind).toBe('validation')
    expect((await wiki.decide('revoke', reviewer, 'docs/a', { comment: 'Wrong number' })).review.state).toBe('draft')
    expect((await wiki.refusal('revoke', reviewer, 'docs/a', { comment: 'Again' })).kind).toBe('conflict')
    expect(await wiki.auditOf('page.review.revoke')).toMatchObject([{ data: { revisionId: second.revisionId } }])
  }, TIMEOUT_MS)

  test('a page that readers cannot see yet is approved, and verified once it is published', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a', status: 'draft' })
    expect((await verify(wiki, writer, reviewer, 'docs/a')).state).toBe('approved')
    const publish = (publishAt: number | null) =>
      wiki.send('PUT', '/api/page?path=docs/a', writer, { status: 'verified', publishAt, description: 'First text' })
    await publish(Date.now() + DAY)
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('approved')
    await publish(null)
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('verified')
  }, TIMEOUT_MS)

  test('withdrawing takes the page out of the lists of reviewers', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a' })
    expect((await wiki.refusal('withdraw', writer, 'docs/a')).kind).toBe('conflict')
    await wiki.submit(writer, 'docs/a')
    expect((await wiki.send('GET', '/api/reviews/waiting', reviewer)).reviews).toHaveLength(1) // nobody named, so anyone may
    expect((await wiki.decide('withdraw', writer, 'docs/a')).review.state).toBe('draft')
    expect((await wiki.send('GET', '/api/reviews/waiting', reviewer)).reviews).toEqual([])
    expect((await wiki.refusal('approve', reviewer, 'docs/a')).kind).toBe('conflict')
  }, TIMEOUT_MS)
})

/** An MCP client changes `docs/a` with a personal API key of the account. */
const changeByTool = async (wiki: Wiki, owner: Account, content: string): Promise<void> => {
  const { secret, apiKey } = await wiki.send('POST', '/api/me/api-keys', owner, { name: 'client', scopes: ['page:read', 'page:write'], expiresAt: null })
  const { page } = await wiki.send('GET', '/api/page?path=docs/a', owner)
  const { refusal } = await callTool(wiki, { id: apiKey.id, secret }, 'update_page', {
    path: 'docs/a', content, expectedUpdatedAt: page.updatedAt, idempotencyKey: crypto.randomUUID(),
  })
  expect(refusal).toBeNull()
}

describe('any change of the text ends the approval', () => {
  const gitSync = (services: Services) => createGitSyncHandlers({ services, bus: createEventBus() })
  const markdown = (content: string): FormData => {
    const form = new FormData()
    form.append('files', new File([content], 'docs/a.md', { type: 'text/markdown' }))
    return form
  }
  const system = { id: 'someone', role: 'admin' } as const satisfies Principal

  const ways: Record<string, (wiki: Wiki, writer: Account) => Promise<unknown>> = {
    'the editor': ({ send }, writer) => send('PUT', '/api/page?path=docs/a', writer, { content: 'Changed' }),
    'a new title': ({ send }, writer) => send('PUT', '/api/page?path=docs/a', writer, { title: 'Other', description: 'First text' }),
    'a new description': ({ send }, writer) => send('PUT', '/api/page?path=docs/a', writer, { description: 'Other' }),
    'an API key': async ({ send, admin }) => {
      const { secret } = await send('POST', '/api/admin/api-keys', admin, { name: 'ci', role: 'editor' })
      return send('PUT', '/api/page?path=docs/a', { id: 'key', token: secret }, { content: 'Changed' })
    },
    'a tool of the MCP server': (wiki, writer) => changeByTool(wiki, writer, 'Changed'),
    'an autosave of shared editing': async ({ services }) => services.pages.saveContent('docs/a', 'Changed', system),
    'a Markdown import': ({ send }, writer) => send('POST', '/api/import/markdown', writer, { path: 'docs/a', content: 'Changed' }),
    'a bulk import': ({ send }, writer) => send('POST', '/api/import/bulk', writer, markdown('Changed')),
    'a site import': ({ send, admin }) => send('POST', '/api/import/site', admin, {
      pages: [{ path: 'docs/a', title: 'Guide', content: 'Changed', labels: '[]' }],
    }),
    'git sync': async ({ services }) => gitSync(services).upsert('docs/a', { title: 'Guide', description: '', content: 'Changed' }, true),
    'restoring an old revision': async ({ send }, writer) => {
      const { revisions } = await send('GET', '/api/page/history?path=docs/a', writer)
      const old = revisions.find(({ content }: { content: string }) => content === 'Older text')
      return send('POST', '/api/page/restore-revision', writer, { path: 'docs/a', revisionId: old.id })
    },
    'a link that follows a moved page': ({ send }, writer) => send('POST', '/api/page/move', writer, { oldPath: 'docs/target', newPath: 'docs/new-target' }),
    'an automation rule that moves a linked page': async ({ send, admin }, writer) => {
      await send('POST', '/api/admin/automation-rules', admin, {
        type: 'event-rule', config: { trigger: 'page.updated', conditions: { pathPrefix: 'docs/target' }, actions: { moveToPath: 'elsewhere' } },
      })
      return send('PUT', '/api/page?path=docs/target', writer, { content: 'x' })
    },
  }

  test.each(Object.keys(ways))('%s', async (way) => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/target' })
    await wiki.addPage(writer, { path: 'docs/a', content: 'Older text' })
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { content: 'First text [[docs/target]]' })
    const approved = await verify(wiki, writer, reviewer, 'docs/a')
    expect(approved.state).toBe('verified')

    await ways[way]!(wiki, writer)
    expect(await wiki.summaryOf('docs/a')).toMatchObject({ state: 'draft', outdated: true, revisionId: approved.revisionId })
    const { pages } = await wiki.send<ReviewOverview>('GET', '/api/admin/reviews?show=stale', wiki.admin)
    expect(pages.map(({ path }) => path)).toEqual(['docs/a'])
    expect((await wiki.submit(writer, 'docs/a')).review.state).toBe('in-review')
  }, TIMEOUT_MS)

  test('while it waits for a decision, too', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    const { page } = await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.submit(writer, 'docs/a')
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { content: 'Changed' })
    expect(await wiki.summaryOf('docs/a')).toMatchObject({ state: 'draft', outdated: true })
    expect((await wiki.send('GET', '/api/reviews/waiting', reviewer)).reviews).toEqual([])
    expect((await wiki.refusal('approve', reviewer, 'docs/a')).kind).toBe('conflict')
    expect((await wiki.error('POST', '/api/page/review/submit', writer, { path: 'docs/a', expectedUpdatedAt: page.updatedAt })).kind).toBe('conflict')
  }, TIMEOUT_MS)

  test('labels, owner, trash and moves keep it, and so does putting the approved text back', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a', description: 'About' })
    await verify(wiki, writer, reviewer, 'docs/a')
    const state = async (path = 'docs/a') => (await wiki.summaryOf(path))?.state
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { description: 'About', labels: ['x'], ownerId: writer.id, status: 'outdated' })
    expect(await state()).toBe('verified')
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { description: 'About', content: 'Changed' })
    expect(await state()).toBe('draft')
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { description: 'About', content: 'First text' })
    expect(await state()).toBe('verified')

    await wiki.services.pages.archive('docs/a', { id: writer.id, role: 'editor' })
    await wiki.services.pages.restore('docs/a', { id: writer.id, role: 'editor' })
    expect(await state()).toBe('verified')
    await wiki.send('POST', '/api/page/move', writer, { oldPath: 'docs/a', newPath: 'docs/b' })
    expect(await state('docs/b')).toBe('verified')
    await wiki.send('POST', '/api/page/copy', writer, { fromPath: 'docs/b', newPath: 'docs/copy', keepStatus: true })
    expect(await state('docs/copy')).toBeUndefined()
  }, TIMEOUT_MS)

  test('moving a page under another policy needs an approval by that policy', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'notes/a' })
    await verify(wiki, writer, reviewer, 'notes/a')
    await savePolicy(wiki, { pathPrefix: 'legal', requiredApprovals: 2 })
    expect((await wiki.summaryOf('notes/a'))!.state).toBe('verified')
    await wiki.send('POST', '/api/page/move', writer, { oldPath: 'notes/a', newPath: 'legal/a' })
    expect(await wiki.summaryOf('legal/a')).toMatchObject({ state: 'draft', outdated: true })
  }, TIMEOUT_MS)
})

const savePolicy = (wiki: Wiki, policy: Record<string, unknown>) => wiki.send('POST', '/api/admin/review-policies', wiki.admin, {
  pathPrefix: '', requiredApprovals: 1, separateDuties: true, reviewers: [], validDays: null, remindDays: 14, ...policy,
})

describe('who may approve', () => {
  test('nobody approves a change that they wrote or submitted, however it was saved', async () => {
    const wiki = await createWiki()
    const [writer, helper, typist, reviewer] = [
      await wiki.editor('Writer'), await wiki.editor('Helper'), await wiki.editor('Typist'), await wiki.editor('Reviewer'),
    ]
    await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.send('PUT', '/api/page?path=docs/a', helper, { content: 'Better text' })
    await wiki.send('PUT', '/api/page?path=docs/a', reviewer, { labels: ['x'], description: 'Better text' }) // did not touch the text
    await wiki.services.pages.saveContent('docs/a', 'Best text', { id: helper.id, role: 'editor' }, null, [helper.id, typist.id])
    await wiki.submit(wiki.admin, 'docs/a')
    for (const author of [writer, helper, typist, wiki.admin]) {
      expect((await wiki.refusal('approve', author, 'docs/a')).kind).toBe('forbidden')
      expect(await wiki.reviewOf('docs/a', author)).toMatchObject({ blocked: 'author' })
    }
    expect((await wiki.decide('approve', reviewer, 'docs/a')).review.state).toBe('verified')

    // From here on only the changes since that approval count.
    await wiki.send('PUT', '/api/page?path=docs/a', helper, { content: 'New text' })
    await wiki.submit(helper, 'docs/a')
    expect((await wiki.refusal('approve', helper, 'docs/a')).kind).toBe('forbidden')
    expect((await wiki.decide('approve', writer, 'docs/a')).review.state).toBe('verified')
  }, TIMEOUT_MS)

  test('authors are remembered when old revisions are purged', async () => {
    const wiki = await createWiki()
    const [writer, helper] = [await wiki.editor('Writer'), await wiki.editor('Helper')]
    await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.send('PUT', '/api/page?path=docs/a', helper, { content: 'Better text' })
    const { revisions } = await wiki.send('GET', '/api/page/history?path=docs/a', writer)
    await createSqliteAdminRepository(wiki.db).deleteRevisions(revisions.map(({ id }: { id: string }) => id))
    await wiki.submit(wiki.admin, 'docs/a', {}).then(() => expect.unreachable(), (error: Error) => expect(error.message).toContain('422'))
    const reviewer = await wiki.editor('Reviewer')
    await wiki.submit(wiki.admin, 'docs/a')
    expect((await wiki.refusal('approve', helper, 'docs/a')).kind).toBe('forbidden')
    expect((await wiki.decide('approve', reviewer, 'docs/a')).review.state).toBe('verified')
  }, TIMEOUT_MS)

  test('without separation of duties, one person can do it alone', async () => {
    const wiki = await createWiki()
    await wiki.addPage(wiki.admin, { path: 'docs/a' })
    expect((await wiki.error('POST', '/api/page/review/submit', wiki.admin, { path: 'docs/a' })).kind).toBe('validation')
    await savePolicy(wiki, { pathPrefix: 'docs', separateDuties: false })
    expect((await verify(wiki, wiki.admin, wiki.admin, 'docs/a')).state).toBe('verified')
  }, TIMEOUT_MS)

  test('a person who changed the page with a personal API key is an author', async () => {
    const wiki = await createWiki()
    const [writer, helper, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Helper'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a' })
    await changeByTool(wiki, helper, 'Better text')
    await wiki.submit(writer, 'docs/a')
    expect((await wiki.refusal('approve', helper, 'docs/a')).kind).toBe('forbidden')
    expect((await wiki.decide('approve', reviewer, 'docs/a')).review.state).toBe('verified')
  }, TIMEOUT_MS)

  test('API keys neither submit nor decide', async () => {
    const wiki = await createWiki()
    const writer = await wiki.editor('Writer')
    await wiki.addPage(writer, { path: 'docs/a' })
    const { secret } = await wiki.send('POST', '/api/admin/api-keys', wiki.admin, { name: 'ci', role: 'admin' })
    const key = { id: 'key', token: secret }
    expect((await wiki.error('POST', '/api/page/review/submit', key, { path: 'docs/a' })).kind).toBe('forbidden')
    await wiki.submit(writer, 'docs/a')
    expect((await wiki.refusal('approve', key, 'docs/a')).kind).toBe('forbidden')
    expect((await wiki.send('GET', '/api/reviews/waiting', key)).reviews).toEqual([])
    expect((await wiki.reviewOf('docs/a', key)).actions).toEqual([])

    const reviewer = await wiki.editor('Reviewer')
    const own = await wiki.send('POST', '/api/me/api-keys', reviewer, { name: 'client', scopes: ['page:read', 'page:write'], expiresAt: null })
    const { revisionId } = (await wiki.summaryOf('docs/a'))!
    expect((await wiki.error('POST', '/api/page/review/approve', { id: 'key', token: own.secret }, { path: 'docs/a', revisionId })).kind).toBe('unauthorized')
  }, TIMEOUT_MS)

  test('a policy decides on reviewers and approvals, and named groups are asked', async () => {
    const wiki = await createWiki()
    const [writer, lawyer, other] = [await wiki.editor('Writer'), await wiki.register('Lawyer'), await wiki.editor('Other')]
    await wiki.send('POST', '/api/admin/groups', wiki.admin, { key: 'legal', name: 'Legal' })
    await wiki.send('POST', '/api/admin/groups/members', wiki.admin, { userId: lawyer.id, groupKey: 'legal' })
    await savePolicy(wiki, { pathPrefix: 'contracts', reviewers: [{ type: 'group', id: 'legal' }] })
    await wiki.addPage(writer, { path: 'contracts/a' })

    // A viewer who is named still needs the permission.
    expect((await wiki.error('POST', '/api/page/review/submit', writer, { path: 'contracts/a' })).kind).toBe('validation')
    await wiki.send('POST', '/api/admin/page-rules', wiki.admin, {
      subjectType: 'group', subjectId: 'legal', action: 'page:review', effect: 'allow', matcher: 'prefix', pattern: 'contracts',
    })
    // The submitter cannot choose someone else.
    await wiki.submit(writer, 'contracts/a', { reviewers: [{ type: 'user', id: other.id }] })
    expect((await wiki.refusal('approve', other, 'contracts/a')).kind).toBe('forbidden')
    expect(await wiki.notificationsOf(lawyer)).toMatchObject([{ event: 'requested' }])
    expect((await wiki.send('GET', '/api/page/review/reviewers?path=contracts/a', writer)).reviewers)
      .toContainEqual({ type: 'group', id: 'legal', name: 'Legal' })
    expect((await wiki.decide('approve', lawyer, 'contracts/a')).review.state).toBe('verified')
  }, TIMEOUT_MS)

  test('policies are checked, and only administrators see and change them', async () => {
    const wiki = await createWiki()
    const editor = await wiki.editor('Editor')
    const refused = async (policy: Record<string, unknown>) => (await wiki.error('POST', '/api/admin/review-policies', wiki.admin, {
      pathPrefix: '', requiredApprovals: 1, separateDuties: true, reviewers: [], validDays: null, remindDays: 14, ...policy,
    })).kind
    expect(await refused({ requiredApprovals: 0 })).toBe('validation')
    expect(await refused({ requiredApprovals: 1.5 })).toBe('validation')
    expect(await refused({ validDays: 0 })).toBe('validation')
    expect(await refused({ remindDays: -1 })).toBe('validation')
    expect(await refused({ reviewers: [{ type: 'user', id: 'nobody' }] })).toBe('validation')
    expect(await refused({ requiredApprovals: 2, reviewers: [{ type: 'user', id: editor.id }] })).toBe('validation')
    const { policy } = await savePolicy(wiki, { pathPrefix: '/Docs/' })
    expect(policy).toMatchObject({ pathPrefix: 'docs', validDays: null })
    expect(await refused({ pathPrefix: 'docs' })).toBe('conflict')
    expect((await savePolicy(wiki, { ...policy, validDays: 90 })).policy).toMatchObject({ id: policy.id, validDays: 90 })
    expect((await wiki.send('GET', '/api/admin/review-policies', wiki.admin)).policies).toHaveLength(1)
    for (const [method, path] of [['GET', '/api/admin/review-policies'], ['DELETE', `/api/admin/review-policies/${policy.id}`], ['GET', '/api/admin/reviews']] as const) {
      expect(await wiki.status(method, path, editor)).toBe(403)
    }
    await wiki.send('DELETE', `/api/admin/review-policies/${policy.id}`, wiki.admin)
    expect((await wiki.send('GET', '/api/admin/review-policies', wiki.admin)).policies).toEqual([])
    for (const action of ['create', 'update', 'delete']) expect(await wiki.auditOf(`admin.review_policy.${action}`)).toHaveLength(1)
  }, TIMEOUT_MS)

  test('two approvals at the same moment count once each, and complete the review once', async () => {
    const wiki = await createWiki()
    const [writer, one, two, three] = [await wiki.editor('Writer'), await wiki.editor('One'), await wiki.editor('Two'), await wiki.editor('Three')]
    await savePolicy(wiki, { requiredApprovals: 2 })
    await wiki.addPage(writer, { path: 'docs/a' })
    const { revisionId } = (await wiki.submit(writer, 'docs/a')).review
    const approve = (account: Account) => wiki.status('POST', '/api/page/review/approve', account, { path: 'docs/a', revisionId })

    expect((await Promise.all([approve(one), approve(one)])).sort()).toEqual([200, 409]) // the same person twice
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('in-review')
    expect((await wiki.reviewOf('docs/a', one)).blocked).toBe('decided')
    expect((await Promise.all([approve(two), approve(three)])).sort()).toEqual([200, 409]) // the third comes too late
    expect(await wiki.summaryOf('docs/a')).toMatchObject({ state: 'verified', revisionId })
    const steps = (await wiki.auditOf('page.review.approve')).map(({ data }) => data.step)
    expect(steps.sort()).toEqual(['approved', 'in-review'])
    expect(await wiki.notificationsOf(writer)).toMatchObject([{ event: 'approved' }])
  }, TIMEOUT_MS)
})

describe('reviewers who leave', () => {
  test('their approval counts only while they may review, until the review is complete', async () => {
    const wiki = await createWiki()
    const [writer, one, two, three, four] = [
      await wiki.editor('Writer'), await wiki.editor('One'), await wiki.editor('Two'), await wiki.editor('Three'), await wiki.editor('Four'),
    ]
    await savePolicy(wiki, { requiredApprovals: 2, reviewers: [one, two, three, four].map(({ id }) => ({ type: 'user', id })) })
    await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.submit(writer, 'docs/a')
    await wiki.decide('approve', one, 'docs/a')

    // Deactivated: the account cannot sign in, and its approval no longer counts.
    await wiki.send('POST', '/api/admin/users/deactivate', wiki.admin, { userId: one.id })
    expect(await wiki.status('POST', '/api/page/review/approve', one, { path: 'docs/a', revisionId: 'x' })).toBe(401)
    expect((await wiki.reviewOf('docs/a', writer)).details).toMatchObject({ approvals: 0, stalled: false, decisions: [{ counts: false }] })
    expect((await wiki.decide('approve', two, 'docs/a')).review.state).toBe('in-review')

    // Without access to the page: neither asked, nor able to decide, nor told anything.
    await wiki.send('POST', '/api/admin/page-rules', wiki.admin, {
      subjectType: 'user', subjectId: three.id, action: 'page:read', effect: 'deny', matcher: 'prefix', pattern: 'docs',
    })
    expect((await wiki.send('GET', '/api/reviews/waiting', three)).reviews).toEqual([])
    expect(await wiki.status('POST', '/api/page/review/approve', three, { path: 'docs/a', revisionId: 'x' })).toBe(403)

    // Too few are left when the last one loses the permission, and the page says so.
    const demote = (role: string) => wiki.send('PUT', '/api/admin/users/role', wiki.admin, { userId: four.id, role })
    await demote('viewer')
    expect((await wiki.refusal('approve', four, 'docs/a')).kind).toBe('forbidden')
    expect((await wiki.reviewOf('docs/a', writer)).details!.stalled).toBe(true)
    await demote('editor')
    expect((await wiki.decide('approve', four, 'docs/a')).review.state).toBe('verified')

    // A complete approval is a fact about the past. It outlasts the accounts.
    await wiki.send('POST', '/api/admin/users/deactivate', wiki.admin, { userId: four.id })
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('verified')
  }, TIMEOUT_MS)

  test('an account that is gone from the database leaves a review that can still be read and finished', async () => {
    const wiki = await createWiki()
    const [writer, gone, other] = [await wiki.editor('Writer'), await wiki.editor('Gone'), await wiki.editor('Other')]
    await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.submit(writer, 'docs/a', { reviewers: [{ type: 'user', id: gone.id }] })
    wiki.db.$client.prepare('DELETE FROM users WHERE id = ?').run(gone.id)
    expect((await wiki.reviewOf('docs/a', writer)).details).toMatchObject({ stalled: true, reviewers: [{ id: gone.id, name: null }] })
    await wiki.decide('withdraw', writer, 'docs/a')
    await wiki.submit(writer, 'docs/a', { reviewers: [{ type: 'user', id: other.id }] })
    expect((await wiki.decide('approve', other, 'docs/a')).review.state).toBe('verified')
  }, TIMEOUT_MS)
})

describe('expiry and reminders', () => {
  const remindersOf = (wiki: Wiki, now: () => number) => {
    const access = wiki.services.pageAccess
    return createReviewReminderService({
      repository: createSqliteReviewRepository(wiki.db),
      people: { users: createSqliteAdminRepository(wiki.db), groups: createSqliteAuthzRepository(wiki.db), authz: wiki.services.authz, access },
      access,
      now,
    })
  }

  test('an approval ends at the review date of the page or after the days of the policy', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await savePolicy(wiki, { validDays: 30 })
    await wiki.addPage(writer, { path: 'docs/a' })
    const approved = await verify(wiki, writer, reviewer, 'docs/a')
    expect(approved.expiresAt).toBe(approved.decidedAt! + 30 * DAY)

    const setReviewDate = (reviewAt: number | null) =>
      wiki.send('PUT', '/api/page?path=docs/a', writer, { reviewAt, description: 'First text' })
    await setReviewDate(approved.decidedAt! + 60 * DAY)
    expect((await wiki.summaryOf('docs/a'))!.expiresAt).toBe(approved.expiresAt)
    await setReviewDate(approved.decidedAt! + 1)
    await Bun.sleep(2)
    expect(await wiki.summaryOf('docs/a')).toMatchObject({ state: 'expired', expiresAt: approved.decidedAt! + 1 })
    const stale = await wiki.send<ReviewOverview>('GET', '/api/admin/reviews?show=stale', wiki.admin)
    expect(stale.pages).toMatchObject([{ path: 'docs/a', review: { state: 'expired' } }])

    expect((await verify(wiki, writer, reviewer, 'docs/a')).state).toBe('verified') // answers that date
  }, TIMEOUT_MS)

  test('several servers send each reminder once', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await savePolicy(wiki, { validDays: 100, remindDays: 10 })
    await wiki.addPage(writer, { path: 'docs/a' })
    const { decidedAt } = await verify(wiki, writer, reviewer, 'docs/a')
    let now = decidedAt!
    const servers = [0, 1, 2].map(() => remindersOf(wiki, () => now))
    const events: string[] = []
    const sendAll = () => Promise.all(servers.map((server) => server.sendDue(async ({ kind }) => { events.push(kind) })))
    const told = async () => (await wiki.notificationsOf(writer)).map(({ event }) => event).sort()

    await sendAll()
    expect(events).toEqual([])
    now += 91 * DAY
    await sendAll()
    await sendAll()
    expect(events).toEqual(['expiring'])
    expect(await told()).toEqual(['approved', 'expiring'])
    now += 10 * DAY
    await sendAll()
    await sendAll()
    expect(events).toEqual(['expiring', 'expired'])
    expect(await told()).toEqual(['approved', 'expired', 'expiring'])
  }, TIMEOUT_MS)

  test('after a server stopped in between, webhooks get the event once and people are not told again', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await savePolicy(wiki, { validDays: 1 })
    await wiki.addPage(writer, { path: 'docs/a' })
    for (const name of ['one', 'two']) {
      await wiki.send('POST', '/api/admin/webhooks', wiki.admin, {
        name, targetUrl: 'https://example.com/hook', secret: 'long-enough-secret', eventTypes: ['page.review_expired'],
      })
    }
    const { decidedAt, revisionId } = await verify(wiki, writer, reviewer, 'docs/a')
    let now = decidedAt! + 2 * DAY
    const reminders = remindersOf(wiki, () => now)
    const announce = (event: ReviewReminderEvent) => announceReviewReminder(event, { logger: silent, publish: wiki.services.webhooks.publish })
    const deliveries = async () => ((await wiki.send('GET', '/api/admin/webhooks/deliveries', wiki.admin)).deliveries as Array<{ eventType: string; eventId: string }>)
      .filter(({ eventType }) => eventType === 'page.review_expired')

    // The webhooks are told, but the server stops before it can write that down.
    const stopped = await reminders.sendDue(async (event) => {
      await announce(event)
      throw new Error('stopped')
    }).then(() => null, (error: Error) => error.message)
    expect(stopped).toBe('stopped')
    expect(await deliveries()).toHaveLength(2)
    await reminders.sendDue(announce)
    now += 6 * 60_000
    const published: AutomationEvent[] = []
    await reminders.sendDue(async (event) => {
      await announceReviewReminder(event, { logger: silent, publish: async (item) => { published.push(item) } })
      await announce(event)
    })
    expect(published).toMatchObject([{ type: 'page.review_expired', data: { page: { path: 'docs/a' }, review: { revisionId } } }])
    await reminders.sendDue(announce)
    expect(await deliveries()).toHaveLength(2)
    expect(new Set((await deliveries()).map(({ eventId }) => eventId))).toEqual(new Set([published[0]!.id!]))
    expect((await wiki.notificationsOf(writer)).filter(({ event }) => event === 'expired')).toHaveLength(1)
  }, TIMEOUT_MS)

  test('the owner hears once that an approved page was changed, and only if they may see it', async () => {
    const wiki = await createWiki()
    const [writer, reviewer, owner] = [await wiki.editor('Writer'), await wiki.editor('Reviewer'), await wiki.editor('Owner')]
    for (const path of ['docs/a', 'docs/b']) {
      await wiki.addPage(writer, { path, ownerId: owner.id })
      await verify(wiki, writer, reviewer, path)
      await wiki.services.pages.saveContent(path, 'Changed', { id: reviewer.id, role: 'editor' })
    }
    await wiki.send('POST', '/api/admin/page-rules', wiki.admin, {
      subjectType: 'user', subjectId: owner.id, action: 'page:read', effect: 'deny', matcher: 'exact', pattern: 'docs/b',
    })
    const services = wiki.services
    await services.reviewReminders.sendDue(async () => {})
    await services.reviewReminders.sendDue(async () => {})
    const outdated = async (account: Account) => (await wiki.notificationsOf(account)).filter(({ event }) => event === 'outdated')
    expect(await outdated(owner)).toHaveLength(1)
    expect(await outdated(writer)).toHaveLength(2)
    const rows = wiki.db.$client.prepare("SELECT path FROM notifications WHERE user_id = ? AND payload LIKE '%outdated%'").all(owner.id)
    expect(rows).toEqual([{ path: 'docs/a' }])
  }, TIMEOUT_MS)
})

describe('overview', () => {
  test('administrators find stale and unverified pages with filters', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/verified', ownerId: writer.id })
    await verify(wiki, writer, reviewer, 'docs/verified')
    await wiki.addPage(writer, { path: 'docs/waiting' })
    await wiki.submit(writer, 'docs/waiting')
    await wiki.addPage(writer, { path: 'notes/never' })
    await wiki.addPage(writer, { path: 'notes/overdue', reviewAt: Date.now() - DAY })
    const list = async (query: string) => await wiki.send<ReviewOverview>('GET', `/api/admin/reviews?${query}`, wiki.admin)
    const paths = async (query: string) => (await list(query)).pages.map(({ path }) => path)

    expect((await list('')).counts).toEqual({ all: 4, verified: 1, unverified: 3, stale: 1 })
    expect(await paths('show=verified')).toEqual(['docs/verified'])
    expect(await paths('show=unverified')).toEqual(['docs/waiting', 'notes/never', 'notes/overdue'])
    expect(await paths('show=stale')).toEqual(['notes/overdue'])
    expect(await paths('state=in-review')).toEqual(['docs/waiting'])
    expect(await paths('state=none')).toEqual(['notes/never', 'notes/overdue'])
    expect(await paths('spaceKey=notes&limit=1&offset=1')).toEqual(['notes/overdue'])
    expect(await paths(`ownerId=${writer.id}`)).toEqual(['docs/verified'])
    expect(await wiki.status('GET', '/api/admin/reviews?state=nonsense', wiki.admin)).toBe(422)
  }, TIMEOUT_MS)
})

describe('export and import', () => {
  test('an imported approval is shown with its origin and verifies nothing', async () => {
    const source = await createWiki()
    const [writer, reviewer] = [await source.editor('Writer'), await source.editor('Reviewer')]
    await source.addPage(writer, { path: 'docs/a' })
    const approved = await verify(source, writer, reviewer, 'docs/a')
    const exported = await source.send('GET', '/api/export/site', source.admin)
    const [exportedReview] = exported.pages[0].reviews
    expect(exportedReview).toMatchObject({
      origin: 'http://localhost', state: 'verified', revisionId: approved.revisionId, approvals: [{ name: 'Reviewer' }],
    })
    expect(JSON.stringify(exported)).not.toContain('reviewer@example.com')

    const target = await createWiki()
    exported.pages[0].reviews[0].origin = 'https://old.example'
    for (let times = 0; times < 2; times += 1) await target.send('POST', '/api/import/site', target.admin, exported)
    expect(await target.summaryOf('docs/a')).toBeNull()
    const view = await target.reviewOf('docs/a', target.admin)
    expect(view).toMatchObject({ review: null, lastApproval: null, details: null })
    expect(view.external).toEqual([{ ...exportedReview, origin: 'https://old.example', importedAt: expect.any(Number) }])
    expect((await target.reviewOf('docs/a', null)).external).toMatchObject([{ state: 'verified', approvals: [] }])
    expect((await target.send<ReviewOverview>('GET', '/api/admin/reviews?show=verified', target.admin)).pages).toEqual([])

    // It keeps its origin on the way to a third wiki, and says when it is about another text.
    await target.send('PUT', '/api/page?path=docs/a', target.admin, { content: 'Changed' })
    const again = await target.send('GET', '/api/export/site', target.admin)
    expect(again.pages[0].reviews).toEqual([{ ...exportedReview, origin: 'https://old.example', outdated: true }])
  }, TIMEOUT_MS)

  test('restoring a backup on the same wiki does not verify either, and nonsense is left out', async () => {
    const wiki = await createWiki()
    const [writer, reviewer] = [await wiki.editor('Writer'), await wiki.editor('Reviewer')]
    await wiki.addPage(writer, { path: 'docs/a' })
    await wiki.addPage(writer, { path: 'docs/b' })
    await verify(wiki, writer, reviewer, 'docs/a')
    const exported = await wiki.send('GET', '/api/export/site', wiki.admin)
    const [a, b] = exported.pages
    b.reviews = [a.reviews[0], { state: 'verified' }, { state: 'certified', submittedAt: 1 }, 'x', null]
    await wiki.send('PUT', '/api/page?path=docs/a', writer, { content: 'Changed' })
    await wiki.send('POST', '/api/import/site', wiki.admin, { pages: [b] })
    expect(await wiki.summaryOf('docs/b')).toBeNull()
    expect((await wiki.reviewOf('docs/b', wiki.admin)).external).toHaveLength(1)
    expect((await wiki.summaryOf('docs/a'))!.state).toBe('draft')
  }, TIMEOUT_MS)
})
