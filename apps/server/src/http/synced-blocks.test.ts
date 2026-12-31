/**
 * Synced blocks over HTTP: one text in several places, read with each reader's own rights.
 * The words HIDDEN-* stand only in pages that the person called "outsider" may not read.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { syncedReferenceMarkdown, syncedSourceMarkdown, type Principal, type SyncedRef } from '@kawaii-wiki/core'
import { createServices } from '../db/services.ts'
import { createCollabHub } from '../realtime/collab.ts'
import { createClient } from '../realtime/collab-test-support.ts'
import { callTool, closeWikis, createWiki, type Account, type Json } from './mcp-test-support.ts'

const TIMEOUT_MS = 60_000
afterEach(closeWikis)

const reference = (page: Json, block: string): string => syncedReferenceMarkdown({ page: page.id as string, block })
const ref = (page: Json, block: string): SyncedRef => ({ page: page.id as string, block })
const count = (text: string, part: string): number => text.split(part).length - 1

const setUp = async () => {
  const wiki = createWiki()
  const admin = await wiki.account('admin')
  const editor = await wiki.editor(admin, 'editor')
  const outsider = await wiki.editor(admin, 'outsider')
  const addPage = async (path: string, content: string, more: Json = {}, author: Account = admin): Promise<Json> =>
    (await wiki.must('POST', '/api/pages', author.token, { path, title: path, content, status: 'verified', ...more })).page as Json
  const read = async (path: string, account: Account = admin): Promise<Json> =>
    (await wiki.must('GET', `/api/page?path=${path}`, account.token)).page as Json
  const save = (path: string, content: string, account: Account = admin, more: Json = {}) =>
    wiki.request('PUT', `/api/page?path=${path}`, account.token, { content, ...more })
  const resolve = async (account: Account | undefined, ...blocks: SyncedRef[]): Promise<Json[]> =>
    (await wiki.must('POST', '/api/synced-blocks/resolve', account?.token, { blocks })).blocks as Json[]
  /** A file as the server sends it. */
  const exported = async (query: string, account: Account = admin): Promise<{ text: string; mode: string | null }> => {
    const response = await wiki.app.handle(new Request(`http://localhost/api/export/page?${query}`, { headers: { authorization: `Bearer ${account.token}` } }))
    expect(response.status).toBe(200)
    return { text: await response.text(), mode: response.headers.get('x-synced-blocks') }
  }
  const restrict = (path: string, ...members: Account[]) => wiki.must('PUT', '/api/page/access', admin.token, {
    path, scope: 'page', members: members.map(({ id }) => ({ subjectType: 'user', subjectId: id, role: 'editor' })),
  })
  return { wiki, admin, editor, outsider, addPage, read, save, resolve, exported, restrict }
}

const block = (text: string): string => syncedSourceMarkdown('recipe', text)

describe('one synced block', () => {
  test('shows one edit at its source in every place, once, and writes nothing else', async () => {
    const { wiki, admin, addPage, read, save, resolve, exported } = await setUp()
    const source = await addPage('docs/source', `Intro\n\n${block('Knead the old dough')}`)
    const one = await addPage('docs/one', `Twice:\n\n${reference(source, 'recipe')}\n\nand\n\n${reference(source, 'recipe')}`)
    const two = await addPage('docs/two', reference(source, 'recipe'))
    const [before] = await resolve(admin, ref(source, 'recipe'))
    const historyOf = async (path: string) => ((await wiki.must('GET', `/api/page/history?path=${path}`, admin.token)).revisions as Json[]).length
    const revisions = [await historyOf('docs/one'), await historyOf('docs/two')]

    expect((await save('docs/source', `Intro\n\n${block('Knead the new dough')}`)).status).toBe(200)

    const answers = await resolve(admin, ref(source, 'recipe'), ref(source, 'recipe'))
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({ state: 'shown', markdown: 'Knead the new dough', source: { path: 'docs/source', title: 'docs/source', canEdit: true } })
    expect(answers[0]!.revision).not.toBe(before!.revision)
    for (const [path, places] of [['docs/one', 2], ['docs/two', 1]] as const) {
      const html = (await exported(`path=${path}&format=html`)).text
      expect([path, count(html, 'Knead the new dough'), count(html, 'old dough')]).toEqual([path, places, 0])
    }
    // The pages that show it were not written: no new version, no revision, and no copy of the text.
    expect([(await read('docs/one')).updatedAt, (await read('docs/two')).updatedAt]).toEqual([one.updatedAt, two.updatedAt])
    expect([await historyOf('docs/one'), await historyOf('docs/two')]).toEqual(revisions)
    expect(JSON.stringify(await read('docs/one'))).not.toContain('Knead')
    // Nor does an edit around the block change its revision.
    await save('docs/source', `Another intro\n\n${block('Knead the new dough')}`)
    expect((await resolve(admin, ref(source, 'recipe')))[0]!.revision).toBe(answers[0]!.revision)
  }, TIMEOUT_MS)

  // The wiki says before a block is emptied that the other pages will not show it.
  test('is not there for the pages that refer to it once it is emptied', async () => {
    const { admin, addPage, save, resolve } = await setUp()
    const source = await addPage('docs/source', block('Call 4120'))
    await addPage('docs/page', reference(source, 'recipe'))
    expect((await resolve(admin, ref(source, 'recipe')))[0]!.state).toBe('shown')

    expect((await save('docs/source', block(''))).status).toBe(200)
    expect((await resolve(admin, ref(source, 'recipe')))[0]).toEqual({ ...ref(source, 'recipe'), state: 'unavailable' })
  }, TIMEOUT_MS)

  test('tells a reader who may not read its source nothing, on any way to it', async () => {
    const { wiki, admin, editor, outsider, addPage, save, resolve, exported, restrict } = await setUp()
    await addPage('docs/public', 'Anyone')
    const source = await addPage('docs/hidden-source', `HIDDEN-AROUND\n\n${block('HIDDEN-BODY with [[docs/public]] and [gone](/docs/hidden-target)')}`, { title: 'HIDDEN-TITLE' })
    await restrict('docs/hidden-source', editor)
    const page = await addPage('docs/open', `Before\n\n${reference(source, 'recipe')}`)
    const secrets = /HIDDEN-|hidden-source|hidden-target/i
    const clean = (what: string, value: unknown): void => expect([what, secrets.exec(JSON.stringify(value))?.[0]]).toEqual([what, undefined])

    // Allowed and not allowed, and not allowed looks exactly like not there.
    expect((await resolve(editor, ref(source, 'recipe')))[0]).toMatchObject({ state: 'shown', source: { title: 'HIDDEN-TITLE' } })
    const refused = await resolve(outsider, ref(source, 'recipe'))
    expect(refused).toEqual([{ ...ref(source, 'recipe'), state: 'unavailable' }])
    const missing = await resolve(outsider, { page: crypto.randomUUID(), block: 'recipe' }, ref(page, 'recipe'))
    expect(missing.map(({ state }) => state)).toEqual(['unavailable', 'unavailable'])
    expect(await resolve(undefined, ref(source, 'recipe'))).toEqual(refused)

    // A change at the source reaches no live update and no notification of somebody who may not read it.
    const events = await wiki.app.handle(new Request('http://localhost/api/events', { headers: { authorization: `Bearer ${outsider.token}` } }))
    const reader = events.body!.getReader()
    await reader.read()
    await wiki.must('POST', '/api/page/watch', outsider.token, { path: 'docs/open', watching: true })
    await save('docs/hidden-source', `HIDDEN-AROUND\n\n${block('HIDDEN-CHANGED with [[docs/public]] and [gone](/docs/hidden-target)')}`)
    await wiki.must('POST', '/api/pages', admin.token, { path: 'docs/last', title: 'Last', content: '', status: 'verified' })
    let seen = ''
    while (!seen.includes('docs/last')) seen += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    clean('events', seen)

    for (const path of [
      '/api/page?path=docs/open',
      '/api/pages',
      '/api/page/history?path=docs/open',
      '/api/page/insights?path=docs/open',
      '/api/search?q=HIDDEN',
      '/api/search?q=synced',
      '/api/graph',
      '/api/page/backlinks?path=docs/public',
      '/api/page/backlinks?path=docs/hidden-target',
      '/api/links/broken',
      '/api/labels',
      '/api/notifications',
      '/api/synced-blocks?path=docs/open',
    ]) {
      const answer = await wiki.request('GET', path, outsider.token)
      // A list that names what was asked for is no answer about the page.
      clean(path, path.includes('HIDDEN') ? { ...answer.body, query: undefined } : answer.body)
    }
    expect((await wiki.request('GET', '/api/synced-blocks?path=docs/hidden-source', outsider.token)).status).toBe(404)

    for (const query of ['path=docs/open', 'path=docs/open&synced=expand', 'path=docs/open&format=html', 'path=docs/open&format=print']) {
      const file = await exported(query, outsider)
      clean(query, file.text)
    }
    expect((await exported('path=docs/open&format=html', outsider)).text).toContain('This synced block is not available.')
    expect((await exported('path=docs/open&synced=expand', outsider)).mode).toBe('partly-expanded')
    expect((await exported('path=docs/open&synced=expand', editor)).text).toContain('HIDDEN-CHANGED')

    const key = await wiki.key(outsider)
    const got = await callTool(wiki, key, 'get_page', { path: 'docs/open' })
    expect(got.data.syncedBlocks).toEqual([{ ...ref(source, 'recipe'), state: 'unavailable' }])
    clean('get_page', [got.data, got.content])
    clean('search', (await callTool(wiki, key, 'search', { query: 'HIDDEN' })).data.results ?? [])
    expect((await callTool(wiki, await wiki.key(editor), 'get_page', { path: 'docs/open' })).data.syncedBlocks)
      .toMatchObject([{ state: 'shown', title: 'HIDDEN-TITLE' }])
  }, TIMEOUT_MS)

  test('lists where it is shown only as far as the reader may know', async () => {
    const { wiki, editor, outsider, addPage, restrict } = await setUp()
    const source = await addPage('docs/source', block('Shared'))
    await addPage('docs/open', reference(source, 'recipe'))
    await addPage('docs/team-only', reference(source, 'recipe'), { title: 'HIDDEN-TITLE' })
    await restrict('docs/team-only', editor)
    const shownOn = async (account: Account) =>
      ((await wiki.must('GET', '/api/synced-blocks?path=docs/source', account.token)).blocks as Json[])[0]!.shownOn
    expect(await shownOn(editor)).toEqual([{ path: 'docs/open', title: 'docs/open' }, { path: 'docs/team-only', title: 'HIDDEN-TITLE' }])
    expect(await shownOn(outsider)).toEqual([{ path: 'docs/open', title: 'docs/open' }])
  }, TIMEOUT_MS)

  test('is shown by a public link only when the link opens its source too', async () => {
    const { wiki, admin, addPage } = await setUp()
    const elsewhere = await addPage('docs/elsewhere', block('HIDDEN-ELSEWHERE'))
    const below = await addPage('docs/open/part', block('Part of the link'))
    await addPage('docs/open', `${reference(elsewhere, 'recipe')}\n\n${reference(below, 'recipe')}`)
    const share = (await wiki.must('POST', '/api/page/share', admin.token, { path: 'docs/open' })).share as Json
    const shown = async (): Promise<string> => ((await wiki.must('GET', `/api/shared/${share.token}`)).page as Json).renderedHtml as string

    expect(await shown()).not.toContain('HIDDEN-ELSEWHERE')
    expect(await shown()).not.toContain('Part of the link')
    expect(count(await shown(), 'This synced block is not available.')).toBe(2)

    await wiki.must('PATCH', `/api/page/share/${share.token}`, admin.token, { includeSubpages: true })
    expect(await shown()).toContain('Part of the link')
    expect(await shown()).not.toContain('HIDDEN-ELSEWHERE')
  }, TIMEOUT_MS)

  test('follows its source: away when the source is, back when it comes back', async () => {
    const { wiki, admin, outsider, addPage, save, resolve } = await setUp()
    const source = await addPage('docs/source', block('Kept'))
    const state = async (account: Account = admin) => (await resolve(account, ref(source, 'recipe')))[0]!

    await wiki.must('POST', '/api/page/archive', admin.token, { path: 'docs/source' })
    expect((await state()).state).toBe('unavailable')
    await wiki.must('POST', '/api/page/restore', admin.token, { path: 'docs/source' })
    expect((await state()).state).toBe('shown')

    await wiki.must('DELETE', '/api/page?path=docs/source', admin.token)
    expect((await state()).state).toBe('unavailable')
    await wiki.must('POST', '/api/page/restore', admin.token, { path: 'docs/source' })
    expect((await state()).state).toBe('shown')

    await wiki.must('POST', '/api/page/move', admin.token, { oldPath: 'docs/source', newPath: 'docs/moved' })
    expect(await state()).toMatchObject({ state: 'shown', source: { path: 'docs/moved' } })

    await save('docs/moved', block('Kept'), admin, { status: 'draft' })
    expect([(await state()).state, (await state(outsider)).state]).toEqual(['shown', 'shown'])
    const viewer = await wiki.account('viewer')
    expect((await state(viewer)).state).toBe('unavailable')
  }, TIMEOUT_MS)

  test('keeps working through restoring history', async () => {
    const { wiki, admin, addPage, save, resolve, read } = await setUp()
    const source = await addPage('docs/source', 'Before there was a block')
    await save('docs/source', block('First'))
    const page = await addPage('docs/page', reference(source, 'recipe'))
    await save('docs/source', block('Second'))
    await save('docs/page', 'The reference is gone')

    const revisions = async (path: string): Promise<Json[]> => (await wiki.must('GET', `/api/page/history?path=${path}`, admin.token)).revisions as Json[]
    const restore = async (path: string, age: number) => {
      const list = await revisions(path)
      await wiki.must('POST', '/api/page/restore-revision', admin.token, { path, revisionId: list[age]!.id })
    }
    const shown = async () => (await resolve(admin, ref(source, 'recipe')))[0]!

    // An entry of the history holds the text as it was before a change, the newest one first.
    await restore('docs/page', 0)
    expect((await read('docs/page')).content).toBe(page.content)
    expect(await shown()).toMatchObject({ state: 'shown', markdown: 'Second' })
    await restore('docs/source', 0)
    expect(await shown()).toMatchObject({ state: 'shown', markdown: 'First' })
    // From before the block there is none to show; forward again, the same reference shows it.
    await restore('docs/source', 2)
    expect((await shown()).state).toBe('unavailable')
    await restore('docs/source', 0)
    expect(await shown()).toMatchObject({ state: 'shown', markdown: 'First' })
  }, TIMEOUT_MS)
})

describe('blocks that show blocks', () => {
  test('cannot be saved showing each other or nested too deeply', async () => {
    const { addPage, save, wiki, admin } = await setUp()
    const make = async (name: string) => await addPage(`docs/${name}`, syncedSourceMarkdown(`block-${name}`, name))
    const [a, b, c, d, e] = [await make('a'), await make('b'), await make('c'), await make('d'), await make('e')]
    const showing = (name: string, other: Json, otherName: string): string =>
      syncedSourceMarkdown(`block-${name}`, `${name}\n\n${reference(other, `block-${otherName}`)}`)
    const refusal = async (name: string, other: Json, otherName: string) => {
      const answer = await save(`docs/${name}`, showing(name, other, otherName))
      return [answer.status, (answer.body.error as Json | undefined)?.message]
    }

    expect(await refusal('b', a, 'a')).toEqual([200, undefined])
    expect(await refusal('a', b, 'b')).toEqual([422, 'These synced blocks would show each other'])
    expect(await refusal('a', a, 'a')).toEqual([422, 'These synced blocks would show each other'])
    expect(await refusal('c', b, 'b')).toEqual([200, undefined])
    // Three stand on each other now: nothing comes on top, and nothing goes below.
    expect(await refusal('d', c, 'c')).toEqual([422, 'Synced blocks can be nested at most 3 deep'])
    expect(await refusal('a', e, 'e')).toEqual([422, 'Synced blocks can be nested at most 3 deep'])
    // Outside of its own blocks a page may show any of them.
    expect((await save('docs/d', reference(c, 'block-c'))).status).toBe(200)
    // The same rule for a new page.
    const created = await wiki.request('POST', '/api/pages', admin.token, {
      path: 'docs/f', title: 'F', content: syncedSourceMarkdown('block-f', reference(c, 'block-c')),
    })
    expect(created.status).toBe(422)
    expect(d.id).toBeDefined()
  }, TIMEOUT_MS)

  test('stop where they would loop or nest too deeply, however they came to be', async () => {
    const { wiki, admin, addPage, resolve, exported } = await setUp()
    const pages: Json[] = []
    for (let index = 0; index < 6; index += 1) pages.push(await addPage(`docs/p${index}`, 'x'))
    // As a shared editing session saves it, which refuses nothing.
    const services = createServices(wiki.db)
    const principal: Principal = { id: admin.id, role: 'admin' }
    const write = async (index: number, next: number) => {
      const saved = await services.pages.saveContent(`docs/p${index}`, syncedSourceMarkdown('link', `step ${index}\n\n${reference(pages[next]!, 'link')}`), principal)
      expect(saved.ok).toBe(true)
    }
    for (let index = 0; index < 5; index += 1) await write(index, index + 1)
    await write(5, 5)

    const [deep] = await resolve(admin, ref(pages[0]!, 'link'))
    expect(deep!.html).toContain('step 2')
    expect(deep!.html).not.toContain('step 3')
    expect(deep!.html).toContain('This synced block is nested too deeply to be shown here.')
    const [own] = await resolve(admin, ref(pages[5]!, 'link'))
    expect(count(own!.html as string, 'step 5')).toBe(1)
    expect(own!.html).toContain('This synced block shows itself')

    await write(5, 4)
    await write(4, 5)
    expect(count((await resolve(admin, ref(pages[4]!, 'link')))[0]!.html as string, 'step 4')).toBe(1)
    await addPage('docs/loop', reference(pages[4]!, 'link'))
    expect(count((await exported('path=docs/loop&synced=expand')).text, 'step 4')).toBe(1)
  }, TIMEOUT_MS)

  test('bounds what very many references can ask for', async () => {
    const { wiki, admin, addPage, exported } = await setUp()
    const source = await addPage('docs/source', block(`MARK ${'long text '.repeat(1_000)}`))
    await addPage('docs/many', Array.from({ length: 500 }, () => reference(source, 'recipe')).join('\n\n'))
    const distinct = Array.from({ length: 101 }, (_, index) => ({ page: source.id as string, block: `none-${index}` }))
    expect((await wiki.request('POST', '/api/synced-blocks/resolve', admin.token, { blocks: distinct })).status).toBe(422)

    for (const query of ['path=docs/many&format=html', 'path=docs/many&synced=expand']) {
      const file = (await exported(query)).text
      const shown = count(file, 'MARK')
      expect([query, shown > 0, shown <= 200, file.length < 3_000_000]).toEqual([query, true, true, true])
    }
    expect((await exported('path=docs/many&format=html')).text).toContain('There are too many synced blocks to show this one.')

    // Places that lead nowhere are bounded too: no more than 200 pages are looked up for one answer.
    await addPage('docs/nowhere', Array.from({ length: 300 }, () => syncedReferenceMarkdown({ page: crypto.randomUUID(), block: 'recipe' })).join('\n\n'))
    const nowhere = (await exported('path=docs/nowhere&format=html')).text
    expect([count(nowhere, 'This synced block is not available.'), count(nowhere, 'There are too many synced blocks')]).toEqual([200, 100])
  }, TIMEOUT_MS)

  test('counts the places in a block, also those that show nothing, against the size of an answer', async () => {
    const { wiki, admin, editor, addPage, save, resolve, exported } = await setUp()
    const source = await addPage('docs/source', 'x')
    // "fan" is 2000 places that show nothing, and "top" shows "fan" two hundred times.
    const fan = Array.from({ length: 2_000 }, () => reference(source, 'gone')).join('\n\n')
    const top = Array.from({ length: 200 }, () => reference(source, 'fans')).join('\n\n')
    expect((await save('docs/source', `${syncedSourceMarkdown('fans', fan)}\n\n${syncedSourceMarkdown('tops', top)}`)).status).toBe(200)

    const sizeOf = async (path: string, init: RequestInit = {}): Promise<number> => {
      const response = await wiki.app.handle(new Request(`http://localhost${path}`, init))
      expect(response.status).toBe(200)
      return (await response.arrayBuffer()).byteLength
    }
    const [answer] = await resolve(editor, ref(source, 'tops'))
    expect(answer!.state).toBe('shown')
    expect((answer!.html as string).length).toBeLessThan(2_000_000)
    expect(answer!.html as string).toContain('There are too many synced blocks to show this one.')
    // The same bound for a file that is given away and for somebody with a link and no account.
    const stored = ((await wiki.must('GET', '/api/page?path=docs/source', admin.token)).page as Json).renderedHtml as string
    expect((await exported('path=docs/source&format=html')).text.length).toBeLessThan(stored.length + 2_500_000)
    const token = ((await wiki.must('POST', '/api/page/share', admin.token, { path: 'docs/source' })).share as Json).token as string
    expect(await sizeOf(`/api/shared/${token}`)).toBeLessThan(3 * stored.length + 3_000_000)

    // A block that would not fit by its places alone is not put together at all.
    await save('docs/source', syncedSourceMarkdown('huge', Array.from({ length: 12_000 }, () => reference(source, 'gone')).join('\n\n')))
    expect(await resolve(editor, ref(source, 'huge'))).toEqual([{ ...ref(source, 'huge'), state: 'limit' }])
  }, TIMEOUT_MS)

  test('counts what stands before each line of a block that it writes out', async () => {
    const { wiki, admin, editor, addPage, exported } = await setUp()
    const source = await addPage('docs/source', block(`x${'\n'.repeat(5_000)}y`))
    const marks = '>    '.repeat(18)
    const quoted = reference(source, 'recipe').split('\n').map((line) => marks + line).join('\n')
    const view = await addPage('docs/view', Array.from({ length: 50 }, () => quoted).join('\n\n'))

    const file = await exported('path=docs/view&format=markdown&synced=expand', editor)
    // Every one of the 5,000 lines gets 90 characters before it, in each of the 50 places.
    expect(file.text.length).toBeLessThan(2_000_000 + (view.content as string).length + 1_000)
    expect(count(file.text, `${marks}x`)).toBe(4)
    expect(count(file.text, 'block: recipe')).toBe(46)
    const got = await callTool(wiki, await wiki.key(admin), 'get_page', { path: 'docs/view' })
    expect(JSON.stringify(got.data).length).toBeLessThan(250_000)
  }, TIMEOUT_MS)

  test('counts the Markdown of the blocks that an answer holds', async () => {
    const { admin, addPage, resolve } = await setUp()
    const text = 'long text '.repeat(70_000)
    const source = await addPage('docs/source', `${syncedSourceMarkdown('first', text)}\n\n${syncedSourceMarkdown('second', text)}`)
    const answers = await resolve(admin, ref(source, 'first'), ref(source, 'second'))
    expect(answers.map(({ state }) => state)).toEqual(['shown', 'limit'])
    // A comment or a link reference renders as nothing, and still travels with the answer.
    const silent = await addPage('docs/silent', block(`[a]: https://example.com/${'x'.repeat(2_100_000)}`))
    expect((await resolve(admin, ref(silent, 'recipe')))[0]!.state).toBe('limit')
  }, TIMEOUT_MS)
})

describe('blocks and references inside callouts, cards and tabs', () => {
  const callout = (inside: string): string => `\`\`\`\`callout\ntype: info\n\n${inside}\n\`\`\`\``

  test('are read by the server wherever the page shows them', async () => {
    const { wiki, admin, editor, addPage, resolve, exported } = await setUp()
    await addPage('box', 'folder')
    const source = await addPage('box/src', `\`\`\`callout\n\n${block('BOXED-WORDS')}\n\`\`\``)
    const tabs = `\`\`\`\`tabs\n## One\n\n${reference(source, 'recipe')}\n\`\`\`\``
    await addPage('box/view', `${callout(reference(source, 'recipe'))}\n\n${tabs}`)

    // A block in a callout is offered, shown, and listed with the pages that show it.
    expect((await resolve(editor, ref(source, 'recipe')))[0]).toMatchObject({ state: 'shown', markdown: 'BOXED-WORDS' })
    const offered = await wiki.must('GET', '/api/synced-blocks?path=box/src', editor.token)
    expect((offered.blocks as Json[]).map(({ id, shownOn }) => [id, shownOn])).toEqual([['recipe', [{ path: 'box/view', title: 'box/view' }]]])

    for (const query of ['path=box/view&format=html', 'path=box/view&synced=expand']) {
      const file = await exported(query)
      expect([query, file.mode, count(file.text, 'BOXED-WORDS')]).toEqual([query, 'expanded', 2])
    }
    expect((await exported('path=box/view')).mode).toBe('references')
    const got = await callTool(wiki, await wiki.key(editor), 'get_page', { path: 'box/view' })
    expect(JSON.stringify(got.data.syncedBlocks)).toContain('BOXED-WORDS')

    // Copies and another wiki lead to their own source.
    await wiki.must('POST', '/api/page/copy', admin.token, { fromPath: 'box', newPath: 'copy', subtree: true })
    const read = async (from: typeof wiki, token: string, path: string): Promise<Json> =>
      (await from.must('GET', `/api/page?path=${path}`, token)).page as Json
    const copied = await read(wiki, admin.token, 'copy/src')
    expect(count((await read(wiki, admin.token, 'copy/view')).content as string, `page: ${copied.id}`)).toBe(2)
    const manifest = await wiki.must('GET', '/api/export/site', admin.token)
    const next = await setUp()
    await next.wiki.must('POST', '/api/import/site', next.admin.token, { pages: manifest.pages, conflictPolicy: 'upsert' })
    const imported = await read(next.wiki, next.admin.token, 'box/src')
    expect(count((await read(next.wiki, next.admin.token, 'box/view')).content as string, `page: ${imported.id}`)).toBe(2)
  }, TIMEOUT_MS)

  test('cannot be saved showing each other through a callout', async () => {
    const { addPage, save } = await setUp()
    const first = await addPage('docs/first', block('one'))
    const second = await addPage('docs/second', syncedSourceMarkdown('second', callout(reference(first, 'recipe'))))
    const refused = await save('docs/first', block(callout(reference(second, 'second'))))
    expect([refused.status, ((refused.body as Json).error as Json).message]).toEqual([422, 'These synced blocks would show each other'])
  }, TIMEOUT_MS)
})

describe('backups and copies', () => {
  test('an export holds references, says so, and leads to the pages of the wiki it is imported into', async () => {
    const old = await setUp()
    const source = await old.addPage('docs/source', block('Travels along'))
    await old.addPage('docs/page', `---\ntoc: false\n---\n\n${reference(source, 'recipe')}`)
    const manifest = await old.wiki.must('GET', '/api/export/site', old.admin.token)
    expect(manifest.syncedBlocks).toBe('references')
    expect((await old.exported('path=docs/page')).text).toContain('syncedBlocks: references')
    expect((await old.exported('path=docs/page')).mode).toBe('references')
    expect((await old.exported('path=docs/source')).mode).toBeNull()

    const next = await setUp()
    await next.wiki.must('POST', '/api/import/site', next.admin.token, { pages: manifest.pages, conflictPolicy: 'upsert' })
    const imported = await next.read('docs/source')
    expect(imported.id).not.toBe(source.id)
    expect((await next.read('docs/page')).content).toContain(`page: ${imported.id}`)
    expect((await next.resolve(next.admin, ref(imported, 'recipe')))[0]).toMatchObject({ state: 'shown', markdown: 'Travels along' })

    // Importing again changes nothing.
    await next.wiki.must('POST', '/api/import/site', next.admin.token, { pages: manifest.pages, conflictPolicy: 'upsert' })
    expect((await next.read('docs/page')).content).toContain(`page: ${imported.id}`)

    // Into another space, the references follow the pages there.
    await next.wiki.must('POST', '/api/spaces', next.admin.token, { key: 'team', name: 'Team' })
    await next.wiki.must('POST', '/api/spaces/team/import', next.admin.token, { pages: manifest.pages })
    expect((await next.read('team/page')).content).toContain(`page: ${(await next.read('team/source')).id}`)
  }, TIMEOUT_MS)

  test('a copy of a tree shows the copies of its blocks', async () => {
    const { wiki, admin, addPage, read, resolve } = await setUp()
    const outside = await addPage('docs/outside', block('Outside'))
    const root = await addPage('docs/tree', 'Root')
    const source = await addPage('docs/tree/source', block('Inside'))
    await wiki.must('PUT', '/api/page?path=docs/tree', admin.token, { content: `${reference(source, 'recipe')}\n\n${reference(outside, 'recipe')}` })

    await wiki.must('POST', '/api/page/copy', admin.token, { fromPath: 'docs/tree', newPath: 'docs/copy', subtree: true })
    const copied = await read('docs/copy/source')
    const content = (await read('docs/copy')).content as string
    expect(content).toContain(`page: ${copied.id}`)
    expect(content).toContain(`page: ${outside.id}`)
    expect(content).not.toContain(`page: ${source.id}`)
    expect((await resolve(admin, ref(copied, 'recipe')))[0]).toMatchObject({ state: 'shown', markdown: 'Inside' })
    expect(root.id).toBeDefined()

    // A page that shows a block of its own shows that of the copy.
    await wiki.must('PUT', '/api/page?path=docs/outside', admin.token, { content: `${block('Outside')}\n\n${reference(outside, 'recipe')}` })
    await wiki.must('POST', '/api/page/copy', admin.token, { fromPath: 'docs/outside', newPath: 'docs/own' })
    const own = await read('docs/own')
    expect(own.content).toContain(`page: ${own.id}`)
  }, TIMEOUT_MS)
})

describe('editing while apart', () => {
  test('two people change one block, one of them offline: both changes arrive, once, everywhere', async () => {
    const { wiki, admin, addPage, resolve, read } = await setUp()
    const source = await addPage('docs/source', block('Line one\n\nLine two'))
    const page = await addPage('docs/page', reference(source, 'recipe'))
    const services = createServices(wiki.db)
    const principal: Principal = { id: admin.id, role: 'admin' }
    const hub = createCollabHub({
      debounceMs: 1,
      maxWaitMs: 1,
      persist: async (room, text, expectedUpdatedAt) => {
        const saved = await services.pages.saveContent(room, text, principal, expectedUpdatedAt)
        if (!saved.ok) throw new Error(saved.error.message)
        return saved.value.updatedAt
      },
    })
    const seed = () => ({ text: source.content as string, updatedAt: source.updatedAt as number })
    const [ada, bob] = [createClient(hub, 'docs/source', seed), createClient(hub, 'docs/source', seed)]
    ada.connect()
    bob.connect()
    ada.disconnect()
    ada.insertBefore('Line two', 'Added offline\n\n')
    bob.insertBefore('Line one', 'Added meanwhile\n\n')
    await Bun.sleep(20)
    ada.connect()

    const merged = 'Added meanwhile\n\nLine one\n\nAdded offline\n\nLine two'
    expect(ada.text()).toBe(bob.text())
    for (let attempt = 0; attempt < 100 && !String((await read('docs/source')).content).includes('offline'); attempt += 1) await Bun.sleep(20)
    expect((await resolve(admin, ref(source, 'recipe')))[0]).toMatchObject({ state: 'shown', markdown: merged })
    expect((await read('docs/page')).updatedAt).toBe(page.updatedAt)
    hub.stop()
  }, TIMEOUT_MS)

  test('a save from before somebody else saved is refused, and the block keeps the first change', async () => {
    const { admin, editor, addPage, save, resolve } = await setUp()
    const source = await addPage('docs/source', block('Start'))
    const opened = { expectedUpdatedAt: source.updatedAt }
    expect((await save('docs/source', block('From the first'), admin, opened)).status).toBe(200)
    expect((await save('docs/source', block('From the second, who was offline'), editor, opened)).status).toBe(409)
    expect((await resolve(admin, ref(source, 'recipe')))[0]).toMatchObject({ markdown: 'From the first' })
  }, TIMEOUT_MS)
})

describe('before and after something is done to a block', () => {
  test('counts the pages that would change, only those that the person can open', async () => {
    const { wiki, editor, outsider, addPage, restrict } = await setUp()
    const source = await addPage('docs/source', block('Shared'))
    await addPage('docs/open', reference(source, 'recipe'))
    await addPage('docs/team-only', reference(source, 'recipe'))
    await restrict('docs/team-only', editor)
    // Shown through a block of another page too: that page, and the one that shows it.
    const through = await addPage('docs/through', syncedSourceMarkdown('outer', reference(source, 'recipe')))
    await addPage('docs/last', reference(through, 'outer'))
    const impact = async (account: Account, body: Json): Promise<unknown> =>
      (await wiki.must('POST', '/api/synced-blocks/impact', account.token, body)).pages
    // The warning names some of them, again only those that the person can open.
    const named = async (account: Account): Promise<unknown> =>
      ((await wiki.must('POST', '/api/synced-blocks/impact', account.token, { paths: ['docs/source'] })).named as Json[]).map(({ path }) => path)
    expect(await named(editor)).toEqual(['docs/last', 'docs/open', 'docs/team-only', 'docs/through'])
    expect(await named(outsider)).toEqual(['docs/last', 'docs/open', 'docs/through'])

    expect(await impact(editor, { paths: ['docs/source'] })).toBe(4)
    expect(await impact(outsider, { paths: ['docs/source'] })).toBe(3)
    expect(await impact(editor, { paths: ['docs/source'], blocks: ['another'] })).toBe(0)
    expect(await impact(editor, { paths: ['docs/source'], blocks: ['recipe'] })).toBe(4)
    // A path is not the beginning of another name, and what is named itself is not counted.
    expect(await impact(editor, { paths: ['docs/sou'], subtree: true })).toBe(0)
    expect(await impact(editor, { paths: ['docs'], subtree: true })).toBe(0)
    expect(await impact(editor, { paths: ['docs/source', 'docs/open'] })).toBe(3)
    // A source that may not be opened is not there to be asked about.
    await restrict('docs/source', editor)
    expect(await impact(outsider, { paths: ['docs/source'] })).toBe(0)
  }, TIMEOUT_MS)

  test('finds blocks to insert, only those that the person can read', async () => {
    const { wiki, editor, outsider, addPage, restrict } = await setUp()
    await addPage('docs/open', syncedSourceMarkdown('open', 'Call **the desk** at 4120'), { title: 'Contacts' })
    await addPage('docs/hidden', syncedSourceMarkdown('hidden', 'HIDDEN-BODY desk'), { title: 'HIDDEN-TITLE' })
    await restrict('docs/hidden', editor)
    const search = async (account: Account, words: string): Promise<Json[]> =>
      (await wiki.must('GET', `/api/synced-blocks/search?q=${encodeURIComponent(words)}`, account.token)).blocks as Json[]

    expect((await search(editor, 'desk')).map(({ path }) => path)).toEqual(['docs/hidden', 'docs/open'])
    expect(await search(editor, 'desk HIDDEN-BODY')).toMatchObject([{ path: 'docs/hidden', limited: 'restricted', shownOn: 0 }])
    expect(await search(outsider, 'desk')).toMatchObject([{ path: 'docs/open', block: 'open', title: 'Contacts', excerpt: 'Call the desk at 4120' }])
    expect(await search(outsider, 'HIDDEN')).toEqual([])
    expect((await search(outsider, '')).map(({ path }) => path)).toEqual(['docs/open'])
    expect((await search(outsider, 'contacts')).map(({ path }) => path)).toEqual(['docs/open'])
    // Only somebody who is signed in writes pages, so only they search.
    expect((await wiki.request('GET', '/api/synced-blocks/search?q=desk', undefined)).status).toBe(401)
  }, TIMEOUT_MS)

  test('finds blocks by all the words, the best first, and says how many there are', async () => {
    const { wiki, editor, outsider, addPage, restrict } = await setUp()
    const night = await addPage('office/night', syncedSourceMarkdown('night', '大阪支店の夜間は 4130 へ。'), { title: '当番表' })
    await addPage('office/day', syncedSourceMarkdown('daytime', '大阪支店の昼は 4120 へ。'), { title: '昼の当番' })
    await addPage('office/osaka', syncedSourceMarkdown('osaka', '夜間の受付'), { title: '大阪の案内' })
    for (const path of ['a/one', 'a/two']) await addPage(path, reference(night, 'night'))
    const search = async (account: Account, words: string, except = ''): Promise<Json> =>
      await wiki.must('GET', `/api/synced-blocks/search?q=${encodeURIComponent(words)}${except ? `&except=${except}` : ''}`, account.token)
    const paths = async (words: string): Promise<unknown> => ((await search(editor, words)).blocks as Json[]).map(({ path }) => path)

    // Every word, in the text or the name of the page. A page named by a word comes first, then the more shown.
    expect(await paths('大阪　夜間')).toEqual(['office/osaka', 'office/night'])
    expect(await paths('大阪')).toEqual(['office/osaka', 'office/night', 'office/day'])
    expect(await paths('大阪 深夜')).toEqual([])
    expect((await search(editor, '4130')).blocks).toMatchObject([{ shownOn: 2 }])
    expect(await search(editor, 'nothing here')).toEqual({ blocks: [], total: 0, offered: 3 })
    // The page being written is left out of what is found and of what there is.
    expect(await search(editor, '昼', ((await search(editor, '昼')).blocks as Json[])[0]!.page as string)).toEqual({ blocks: [], total: 0, offered: 2 })

    for (let index = 0; index < 21; index += 1) await addPage(`many/p${index}`, syncedSourceMarkdown(`many${index}`, 'many of them'))
    const many = await search(editor, 'many of')
    expect([(many.blocks as Json[]).length, many.total, many.offered]).toEqual([20, 21, 24])
    // What may not be read is not counted either.
    await restrict('office/night', editor)
    expect(await search(outsider, '4130')).toEqual({ blocks: [], total: 0, offered: 23 })
  }, TIMEOUT_MS)

  test('says when not everybody who reads a page will see the block', async () => {
    const { wiki, admin, editor, addPage, resolve, restrict } = await setUp()
    const open = await addPage('docs/open', block('Open'))
    const draft = await addPage('docs/draft', block('Draft'), { status: 'draft' })
    const later = await addPage('docs/later', block('Later'), { publishAt: Date.now() + 86_400_000 })
    const closed = await addPage('docs/closed', block('Closed'))
    await restrict('docs/closed', editor)
    const limits = (await resolve(admin, ...[open, draft, later, closed].map((page) => ref(page, 'recipe'))))
      .map((answer) => (answer.source as Json).limited ?? null)

    expect(limits).toEqual([null, 'unpublished', 'unpublished', 'restricted'])
    const offered = async (path: string): Promise<unknown> => (await wiki.must('GET', `/api/synced-blocks?path=${path}`, admin.token)).limited ?? null
    expect([await offered('docs/open'), await offered('docs/draft'), await offered('docs/closed')]).toEqual([null, 'unpublished', 'restricted'])
  }, TIMEOUT_MS)

  test('says before access changes whether visitors who are not signed in can read', async () => {
    const { wiki, admin, editor, addPage, restrict } = await setUp()
    await addPage('docs/page', 'Text')
    const everyone = { scope: 'page', members: [{ subjectType: 'user', subjectId: admin.id, role: 'full' }] }
    const preview = async (body: Json): Promise<unknown> => {
      const { publicBefore, publicAfter } = (await wiki.must('POST', '/api/page/access/preview', admin.token, { path: 'docs/page', ...body })).impact as Json
      return { publicBefore, publicAfter }
    }

    expect(await preview(everyone)).toEqual({ publicBefore: true, publicAfter: false })
    await restrict('docs/page', editor, admin)
    // A question without members is about lifting it, which opens the page to visitors again.
    expect(await preview({})).toEqual({ publicBefore: false, publicAfter: true })
  }, TIMEOUT_MS)

  test('renders only the start of a block for its excerpt, and finds words anywhere in it', async () => {
    const { wiki, editor, addPage } = await setUp()
    // A definition shows nothing, so what follows it is only in an excerpt that renders the whole block.
    await addPage('docs/long', block(`[far]: https://example.com/${'a'.repeat(3000)}\n\nAt the very end`))

    const found = (await wiki.must('GET', `/api/synced-blocks/search?q=${encodeURIComponent('very end')}`, editor.token)).blocks as Json[]
    expect(found.map(({ path, excerpt }) => [path, excerpt])).toEqual([['docs/long', '']])
  }, TIMEOUT_MS)

  test('says whether a public link would leave blocks of other pages out', async () => {
    const { wiki, admin, addPage, save } = await setUp()
    const elsewhere = await addPage('docs/elsewhere', block('Elsewhere'))
    const part = await addPage('docs/tree/part', block('Part'))
    await addPage('docs/tree', 'Root')
    await save('docs/tree', reference(part, 'recipe'))
    await addPage('docs/other', reference(elsewhere, 'recipe'))
    await addPage('docs/plain', `${syncedSourceMarkdown('own', 'Own')}`)
    const borrows = async (path: string): Promise<unknown> =>
      (await wiki.must('GET', `/api/page/share?path=${path}`, admin.token)).borrows

    // A link with the pages below opens the source of this one.
    expect(await borrows('docs/tree')).toEqual({ page: true, subpages: false })
    expect(await borrows('docs/other')).toEqual({ page: true, subpages: true })
    expect(await borrows('docs/plain')).toEqual({ page: false, subpages: false })
  }, TIMEOUT_MS)

  test('takes only the pages that a link would open for being inside it', async () => {
    const { wiki, admin, editor, outsider, addPage, save, restrict } = await setUp()
    const hidden = await addPage('docs/a/hidden', block('HIDDEN-BODY'))
    await restrict('docs/a/hidden', outsider)
    const draft = await addPage('docs/b/draft', block('Draft'), { status: 'draft' })
    const open = await addPage('docs/c/open', block('Open'))
    const elsewhere = await addPage('docs/elsewhere', block('Elsewhere'))
    for (const [root, source] of [['docs/a', hidden], ['docs/b', draft], ['docs/c', open]] as const) {
      await addPage(root, 'Root')
      await save(root, reference(source, 'recipe'))
    }
    // Pages below that a link leaves out show nothing through it, whatever they refer to.
    await addPage('docs/c/draft-reader', reference(elsewhere, 'recipe'), { status: 'draft' })
    await addPage('docs/c/closed-reader', reference(elsewhere, 'recipe'))
    await restrict('docs/c/closed-reader', editor)
    const borrows = async (path: string, account: Account = editor): Promise<unknown> =>
      (await wiki.must('GET', `/api/page/share?path=${path}`, account.token)).borrows

    // The answer for a source that the person may not read is the one for a source anywhere else.
    expect(await borrows('docs/a')).toEqual({ page: true, subpages: true })
    expect(await borrows('docs/b')).toEqual({ page: true, subpages: true })
    expect(await borrows('docs/c')).toEqual({ page: true, subpages: false })
    // The same once the link with the pages below is there.
    await wiki.must('POST', '/api/page/share', admin.token, { path: 'docs/b', includeSubpages: true })
    expect(await borrows('docs/b')).toEqual({ page: true, subpages: true })
  }, TIMEOUT_MS)

  // A shared session never saves a page that offers a block, so naming one changes nothing.
  test('refuses blocks that would show each other also in a save that names a shared session', async () => {
    const { admin, addPage, save, read } = await setUp()
    const source = await addPage('docs/source', block('Start'))
    const looping = block(reference(source, 'recipe'))

    for (const extra of [{}, { collabSession: 'session' }]) expect((await save('docs/source', looping, admin, extra)).status).toBe(422)
    expect((await read('docs/source')).content).toBe(block('Start'))
  }, TIMEOUT_MS)

  test('leaves no English of its own in what is read in Japanese', async () => {
    const { wiki, admin, addPage, restrict, exported, outsider, editor } = await setUp()
    const source = await addPage('docs/source', block('Secret'))
    await restrict('docs/source', editor)
    await addPage('docs/page', `前\n\n${reference(source, 'recipe')}\n\n後`)

    const html = (await exported('path=docs/page&format=html&lang=ja', outsider)).text
    expect(html).toContain('<p class="wiki-media-note">この同期ブロックは表示できません。</p>')
    expect(html).toContain('同期ブロックは、書き出した時点の内容が入っています。')
    expect(html).not.toMatch(/synced block/i)
    // The description of the page, which search shows and a Markdown file carries, holds its own words only.
    const file = (await exported('path=docs/page', outsider)).text
    expect(file).toContain('description: 前 後\n')
    const found = await wiki.must('GET', `/api/search?q=${encodeURIComponent('後')}`, admin.token)
    expect(JSON.stringify(found)).not.toMatch(/synced block/i)
  }, TIMEOUT_MS)
})
