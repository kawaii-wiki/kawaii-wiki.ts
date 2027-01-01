/**
 * A Notion workspace for tests, written from Notion's description of its API
 * and of its export: a fake `api.notion.com` and exports of the same pages.
 * No real workspace or export was used.
 *
 * https://developers.notion.com/reference/intro
 * https://www.notion.com/help/export-your-content
 */
import type { WebhookFetcher } from '../../services/webhooks.ts'
import { PNG, zipOf } from '../test-support.ts'
import { Invalid, writesOf } from './test-writes.ts'

export const TOKEN = 'ntn_test/secret+token'
export const FILES = 'https://files.example.com'

const uuid = (n: number): string => `${String(n).padStart(8, 'a')}-0000-4000-8000-${String(n).padStart(12, '0')}`
export const hex = (id: string): string => id.replaceAll('-', '')

export const ID = {
  workspace: uuid(99),
  home: uuid(1),
  guide: uuid(2),
  boxed: uuid(3),
  tasks: uuid(4),
  source: uuid(5),
  first: uuid(6),
  second: uuid(7),
  trashed: uuid(8),
  unlisted: uuid(9),
  aoi: uuid(10),
  toggle: uuid(11),
  synced: uuid(12),
  picture: uuid(13),
  paper: uuid(14),
  columns: uuid(15),
  left: uuid(16),
  right: uuid(17),
  table: uuid(18),
  tab: uuid(19),
  tabOne: uuid(20),
  odd: uuid(21),
  allView: uuid(22),
  boardView: uuid(23),
  formView: uuid(24),
  oldView: uuid(25),
}

// --- the API ------------------------------------------------------------------

export const plain = (content: string, extra: Record<string, unknown> = {}, link: string | null = null) => ({
  type: 'text', text: { content, link: link ? { url: link } : null }, plain_text: content, href: link,
  annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default', ...extra },
})

const mention = (words: string, type: string, value: unknown) =>
  ({ type: 'mention', mention: { type, [type]: value }, plain_text: words, href: null, annotations: {} })

const user = { object: 'user', id: ID.aoi }
let blocks = 0

export const block = (type: string, data: unknown, extra: Record<string, unknown> = {}) => {
  blocks += 1
  return { object: 'block', id: uuid(1_000 + blocks), type, [type]: data, has_children: false, ...extra }
}

const paragraph = (...words: unknown[]) => block('paragraph', { rich_text: words, color: 'default' })

const page = (id: string, title: string, parent: unknown, extra: Record<string, unknown> = {}) => ({
  object: 'page', id, parent, url: `https://app.notion.com/p/${title.replaceAll(' ', '-')}-${hex(id)}`,
  created_time: `2026-01-0${Number(id.at(-1)) || 1}T00:00:00.000Z`, last_edited_time: '2026-02-01T00:00:00.000Z',
  created_by: user, last_edited_by: user, in_trash: false, is_archived: false, icon: null, cover: null,
  properties: { title: { id: 'title', type: 'title', title: [plain(title)] } },
  ...extra,
})

/** What a test can change before it builds the fake. */
export const workspace = () => {
  blocks = 0
  const home = { type: 'page_id', page_id: ID.home }
  const rowParent = { type: 'data_source_id', data_source_id: ID.source, database_id: ID.tasks }
  const statuses = {
    Open: { id: 's-open', name: 'Open', color: 'blue' },
    Done: { id: 's-done', name: 'Done', color: 'green' },
  }
  const row = (id: string, title: string, status: keyof typeof statuses, related: string[]) => page(id, title, rowParent, {
    properties: {
      Name: { id: 'title', type: 'title', title: [plain(title)] },
      Status: { id: 'st', type: 'status', status: statuses[status] },
      Due: { id: 'du', type: 'date', date: { start: '2026-03-04', end: null } },
      Related: { id: 're', type: 'relation', relation: related.map((other) => ({ id: other })), has_more: false },
      Score: { id: 'sc', type: 'formula', formula: { type: 'number', number: 42 } },
      Owner: { id: 'ow', type: 'people', people: [user] },
    },
  })
  const view = (id: string, name: string, type: string, extra: Record<string, unknown> = {}) => ({
    object: 'view', id, name, type, parent: { type: 'database_id', database_id: ID.tasks }, data_source_id: ID.source,
    filter: null, sorts: [], quick_filters: {}, configuration: null, ...extra,
  })
  return {
    pages: [
      page(ID.home, 'Home', { type: 'workspace', workspace: true }, { icon: { type: 'emoji', emoji: '🏠' } }),
      page(ID.guide, 'Guide', home, {
        cover: { type: 'file', file: { url: `${FILES}/cover.png`, expiry_time: '2026-12-30T00:00:00.000Z' } },
      }),
      page(ID.boxed, 'Boxed', { type: 'block_id', block_id: ID.toggle }),
      row(ID.first, 'First task', 'Done', [ID.second, ID.guide]),
      row(ID.second, 'Second task', 'Open', []),
      // The search names it, but no page holds it any more.
      page(ID.unlisted, 'Unlisted', home),
    ],
    databases: [{
      object: 'database', id: ID.tasks, parent: home, in_trash: false,
      title: [plain('Tasks')], description: [plain('What is left to do.')],
      url: `https://www.notion.so/${hex(ID.tasks)}`,
      created_time: '2026-01-04T00:00:00.000Z', last_edited_time: '2026-02-01T00:00:00.000Z', created_by: user, last_edited_by: user,
      data_sources: [{ id: ID.source, name: 'Tasks' }],
    }],
    sources: [{
      object: 'data_source', id: ID.source, parent: { type: 'database_id', database_id: ID.tasks }, database_parent: home,
      title: [plain('Tasks')], created_time: '2026-01-04T00:00:00.000Z',
      properties: {
        Name: { id: 'title', type: 'title', title: {} },
        Status: {
          id: 'st', type: 'status',
          status: {
            options: Object.values(statuses),
            groups: [{ name: 'To-do', option_ids: ['s-open'] }, { name: 'In progress', option_ids: [] }, { name: 'Complete', option_ids: ['s-done'] }],
          },
        },
        Due: { id: 'du', type: 'date', date: {} },
        Related: { id: 're', type: 'relation', relation: { data_source_id: ID.source, database_id: ID.tasks, type: 'single_property', single_property: {} } },
        Score: { id: 'sc', type: 'formula', formula: { expression: 'if(empty(prop("Due")), 0, 42)' } },
        Owner: { id: 'ow', type: 'people', people: {} },
      },
    }] as Array<Record<string, any> & { id: string }>,
    views: [
      view(ID.allView, 'Open tasks', 'table', {
        filter: { property: 'Status', status: { does_not_equal: 'Done' } },
        sorts: [{ property: 'Due', direction: 'descending' }],
        configuration: {
          type: 'table',
          properties: [
            { property_id: 'title', visible: true, width: 300 }, { property_id: 'st', visible: true }, { property_id: 'du', visible: false },
          ],
        },
      }),
      view(ID.boardView, 'By status', 'board', { configuration: { type: 'board', group_by: { type: 'status', property_id: 'st' } } }),
      view(ID.formView, 'Intake', 'form', { configuration: { type: 'form' } }),
      view(ID.oldView, 'Last year', 'list', { filter: { property: 'Due', date: { past_year: {} } } }),
    ] as Array<Record<string, any> & { id: string }>,
    templates: [] as Array<{ id: string; name: string; is_default: boolean }>,
    rows: { [ID.source]: [ID.first, ID.second] } as Record<string, string[]>,
    blocks: {
      [ID.home]: [
        block('heading_1', { rich_text: [plain('Welcome')], color: 'default', is_toggleable: false }),
        paragraph(
          plain('See '), mention('Guide', 'page', { id: ID.guide }), plain(' and '),
          plain('the first task', {}, `https://www.notion.so/First-task-${hex(ID.first)}`), plain(', '),
          plain('bold', { bold: true }), plain(' '), plain('unsafe', {}, 'javascript:alert(1)'),
          plain(' [made](https://evil.example) @admin kwref:abc~ <b>not html</b>'),
        ),
        block('callout', { rich_text: [plain('Mind the gap.')], icon: { type: 'emoji', emoji: '⚠️' }, color: 'red_background' }),
        block('code', { language: 'mermaid', rich_text: [plain('graph TD; A-->B')], caption: [] }),
        block('equation', { expression: 'e = mc^2' }),
        block('to_do', { rich_text: [plain('Ship it')], checked: true }),
        block('bulleted_list_item', { rich_text: [plain('Outer')] }, { has_children: true, id: ID.synced.replace('a', 'b') }),
        block('table', { table_width: 2, has_column_header: true, has_row_header: false }, { id: ID.table, has_children: true }),
        block('column_list', {}, { id: ID.columns, has_children: true }),
        block('image', { type: 'file', file: { url: `${FILES}/pic.png`, expiry_time: '2026-12-30T00:00:00.000Z' }, caption: [plain('A picture')] },
          { id: ID.picture }),
        block('bookmark', { url: 'https://example.com/read', caption: [plain('Read this')] }),
        block('synced_block', { synced_from: null }, { id: ID.synced, has_children: true }),
        block('tab', {}, { id: ID.tab, has_children: true }),
        block('unsupported', { block_type: 'button' }, { id: ID.odd }),
        block('child_page', { title: 'Guide' }, { id: ID.guide, has_children: true }),
        block('child_database', { title: 'Tasks' }, { id: ID.tasks }),
      ],
      [ID.synced.replace('a', 'b')]: [paragraph(plain('Inner'))],
      [ID.table]: [
        block('table_row', { cells: [[plain('Name')], [plain('Value')]] }),
        block('table_row', { cells: [[plain('a|b')], [plain('1')]] }),
      ],
      [ID.columns]: [
        block('column', { width_ratio: 0.3 }, { id: ID.left, has_children: true }),
        block('column', { width_ratio: 0.7 }, { id: ID.right, has_children: true }),
      ],
      [ID.left]: [paragraph(plain('Left side'))],
      [ID.right]: [paragraph(plain('Right side'))],
      [ID.synced]: [paragraph(plain('Shared words'))],
      [ID.tab]: [block('paragraph', { rich_text: [plain('One')] }, { id: ID.tabOne, has_children: true })],
      [ID.tabOne]: [paragraph(plain('Under the tab'))],
      [ID.guide]: [
        block('toggle', { rich_text: [plain('More')] }, { id: ID.toggle, has_children: true }),
        block('synced_block', { synced_from: { block_id: ID.synced } }, { has_children: true }),
        block('file', { type: 'file', name: 'paper.pdf', file: { url: `${FILES}/paper.pdf` }, caption: [] }, { id: ID.paper }),
        paragraph(plain('Back to '), mention('Home', 'page', { id: ID.home }), plain(', said '), mention('@Aoi', 'user', user)),
      ],
      [ID.toggle]: [
        paragraph(plain('Hidden words')),
        block('child_page', { title: 'Boxed' }, { id: ID.boxed, has_children: true }),
      ],
      [ID.boxed]: [paragraph(plain('In a box.'))],
      [ID.first]: [paragraph(plain('Do this first.'))],
      [ID.second]: [],
      [ID.tasks]: [],
    } as Record<string, Array<Record<string, any>>>,
    comments: {
      [ID.home]: [
        { object: 'comment', id: uuid(50), discussion_id: uuid(51), created_time: '2026-02-02T00:00:00.000Z', last_edited_time: '2026-02-02T00:00:00.000Z', created_by: user, rich_text: [plain('Is this right? @admin')] },
        { object: 'comment', id: uuid(52), discussion_id: uuid(51), created_time: '2026-02-03T00:00:00.000Z', last_edited_time: '2026-02-03T00:00:00.000Z', created_by: user, rich_text: [plain('It is.')] },
      ],
    } as Record<string, unknown[]>,
    users: { [ID.aoi]: { object: 'user', id: ID.aoi, type: 'person', name: 'Aoi', person: { email: 'aoi@example.com' } } } as Record<string, unknown>,
    files: {
      '/pic.png': PNG,
      '/cover.png': PNG,
      '/paper.pdf': new Uint8Array(Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n')),
    } as Record<string, Uint8Array>,
  }
}

export type Workspace = ReturnType<typeof workspace>

export interface FakeOptions {
  /** How many items one answer of a list has at most. */
  readonly pageSize?: number
  /** The first requests that are told to wait. */
  readonly busy?: number
  /** Status for requests to these paths below `/v1`. */
  readonly refused?: Readonly<Record<string, number>>
  /** How many addresses of one file were given out before one that still works. */
  readonly expired?: number
  /** The page made by this request is made, and the answer is an error: what a time-out looks like. Counts from 1. */
  readonly lost?: number
}

export interface SentRequest {
  readonly method: string
  readonly url: URL
  readonly headers: Record<string, string>
}

export const notion = (space: Workspace = workspace(), options: FakeOptions = {}): { fetcher: WebhookFetcher; requests: SentRequest[] } => {
  const { pageSize = 2, refused = {}, expired = 0 } = options
  let busy = options.busy ?? 0
  const given = new Map<string, number>()
  const requests: SentRequest[] = []
  const writes = writesOf(space)
  let pagesMade = 0
  const json = (value: unknown, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } })
  const missing = () => json({ object: 'error', status: 404, code: 'object_not_found' }, 404)

  /** Every address of a file of Notion is signed anew, as the real ones are. */
  const signed = (value: unknown): unknown => {
    if (typeof value === 'string' && value.startsWith(FILES)) {
      const count = (given.get(value) ?? 0) + 1
      given.set(value, count)
      return `${value}?X-Amz-Signature=secret-${count}`
    }
    if (Array.isArray(value)) return value.map(signed)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, signed(part)]))
    return value
  }

  /** A page answers with the first 25 pages of a relation. */
  const cutRelations = <T extends { properties: any }>(page: T): T => ({
    ...page,
    properties: Object.fromEntries(Object.entries(page.properties as Record<string, any>).map(([name, value]) => [name,
      value.type === 'relation' && value.relation.length > 25 ? { ...value, relation: value.relation.slice(0, 25), has_more: true } : value])),
  })

  const listed = (all: readonly unknown[], start: string | null, extra: Record<string, unknown> = {}): Response => {
    const from = Number(start ?? 0)
    const next = from + pageSize
    return json(signed({ object: 'list', results: all.slice(from, next), has_more: next < all.length, next_cursor: next < all.length ? String(next) : null, ...extra }))
  }

  const fetcher: WebhookFetcher = async (input, init) => {
    const url = new URL(input)
    const method = init?.method ?? 'GET'
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    requests.push({ method, url, headers })
    if (url.origin === FILES) {
      const bytes = space.files[url.pathname]
      if (!bytes) return new Response('gone', { status: 404 })
      const count = Number(url.searchParams.get('X-Amz-Signature')?.split('-')[1])
      return count <= expired ? new Response('expired', { status: 403 }) : new Response(Uint8Array.from(bytes))
    }
    if (url.origin !== 'https://api.notion.com') return new Response('no', { status: 404 })
    if (headers.authorization !== `Bearer ${TOKEN}` || headers['notion-version'] !== '2026-12-01') return json({ code: 'unauthorized' }, 401)
    if (busy > 0) {
      busy -= 1
      return json({ code: 'rate_limited' }, 429, { 'retry-after': '1' })
    }
    const path = url.pathname.replace(/^\/v1/, '')
    if (refused[path]) return json({ code: 'error' }, refused[path])
    const start = url.searchParams.get('start_cursor')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, any> : {}
    const found = <T extends { id: string }>(list: readonly T[], id: string): T | undefined => list.find((item) => item.id === id)
    const [, kind = '', id = '', rest = ''] = path.split('/')

    const written = (): Response | null => {
      if (path === '/databases' && method === 'POST') return json(writes.createDatabase(body))
      if (kind === 'data_sources' && !rest && method === 'PATCH') {
        const source = writes.updateSource(dashed(id), body)
        return source ? json(source) : missing()
      }
      if (path === '/pages' && method === 'POST') {
        const page = writes.createPage(body)
        pagesMade += 1
        return pagesMade === options.lost ? json({ code: 'internal_server_error' }, 500) : json(page)
      }
      if (kind === 'pages' && method === 'PATCH') {
        const page = writes.updatePage(dashed(id), body)
        return page ? json(page) : missing()
      }
      return null
    }
    try {
      const answer = written()
      if (answer) return answer
    } catch (error) {
      if (!(error instanceof Invalid)) throw error
      return json({ object: 'error', status: 400, code: 'validation_error', message: error.message }, 400)
    }
    if (kind === 'pages' && rest.startsWith('properties')) {
      const item = space.pages.find((page) => page.id === dashed(id))
      const wanted = decodeURIComponent(path.split('/')[4] ?? '')
      const property = Object.values(item?.properties ?? {}).find((value: any) => decodeURIComponent(value.id) === wanted) as any
      return property ? listed((property.relation ?? []).map((relation: unknown) => ({ object: 'property_item', type: 'relation', relation })), start) : missing()
    }
    if (path === '/users') return listed(Object.values(space.users), start)

    if (path === '/users/me') {
      return json({ object: 'user', type: 'bot', bot: { workspace_id: ID.workspace, workspace_name: 'Kawaii' } })
    }
    if (path === '/search' && method === 'POST') {
      const all = body.filter?.value === 'page' ? space.pages : space.sources
      return listed(all, body.start_cursor ?? null)
    }
    if (kind === 'users') return space.users[dashed(id)] ? json(space.users[dashed(id)]) : missing()
    if (kind === 'pages' && !rest) {
      const item = found(space.pages, id) ?? found(space.pages, dashed(id))
      return item ? json(signed(cutRelations(item))) : missing()
    }
    if (kind === 'databases') {
      const item = found(space.databases, dashed(id))
      return item ? json(signed(item)) : missing()
    }
    if (kind === 'views' && !id) {
      const database = dashed(url.searchParams.get('database_id') ?? '')
      const all = space.views.filter((item) => item.parent.database_id === database).map((item) => ({ object: 'view', id: item.id }))
      return listed(all, start)
    }
    if (kind === 'views') {
      const item = found(space.views, dashed(id))
      return item ? json(item) : missing()
    }
    if (kind === 'data_sources' && rest === 'templates') return json({ templates: space.templates, has_more: false, next_cursor: null })
    if (kind === 'data_sources' && !rest) {
      const item = found(space.sources, dashed(id))
      return item ? json(item) : missing()
    }
    if (kind === 'data_sources' && rest === 'query' && method === 'POST') {
      // Notion turns away a property that the schema does not hold, by name or id.
      const schema = found(space.sources, dashed(id))?.properties ?? {}
      const known = Object.entries(schema).flatMap(([name, value]) => [name, decodeURIComponent((value as { id: string }).id)])
      if (url.searchParams.getAll('filter_properties').some((wanted) => !known.includes(wanted))) return json({ code: 'validation_error' }, 400)
      // Only the title, and what is asked for. https://developers.notion.com/guides/get-started/upgrade-guide-2026-12-01
      const asked = url.searchParams.getAll('filter_properties')
      const rows = (space.rows[dashed(id)] ?? []).flatMap((row) => found(space.pages, row) ?? []).map((row) => cutRelations({
        ...row,
        properties: Object.fromEntries(Object.entries(row.properties as Record<string, any>).filter(([name, value]) =>
          value.type === 'title' || asked.includes(name) || asked.includes(decodeURIComponent(value.id)))),
      }))
      return listed(rows, body.start_cursor ?? null)
    }
    if (kind === 'blocks' && rest === 'children') return listed(space.blocks[dashed(id)] ?? [], start)
    if (kind === 'blocks') {
      const all = Object.entries(space.blocks).flatMap(([holder, list]) => list.map((item) => ({ holder, item })))
      const match = all.find(({ item }) => item.id === dashed(id))
      if (!match) return missing()
      const isPage = space.pages.some((item) => item.id === match.holder)
      return json(signed({ ...match.item, parent: isPage ? { type: 'page_id', page_id: match.holder } : { type: 'block_id', block_id: match.holder } }))
    }
    if (path === '/comments') return listed(space.comments[dashed(url.searchParams.get('block_id') ?? '')] ?? [], start)
    return missing()
  }

  return { fetcher, requests }
}

/** Ids are sent without hyphens and kept with them. */
const dashed = (id: string): string =>
  id.length === 32 ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}` : id

// --- exports ------------------------------------------------------------------

const link = (words: string, ...path: string[]): string => `[${words}](${path.map(encodeURIComponent).join('/')})`
const named = (title: string, id: string): string => `${title} ${hex(id)}`

const csv = [
  '\uFEFFName,Status,Related,Score',
  `First task,Done,"Second task (${encodeURIComponent('Tasks')}/${encodeURIComponent(named('Second task', ID.second))}.md)",42`,
  'Second task,Open,,7',
  '',
].join('\r\n')

export const markdownFiles = (): Record<string, string | Uint8Array> => {
  const home = named('Home', ID.home)
  const guide = named('Guide', ID.guide)
  const boxed = named('Boxed', ID.boxed)
  const tasks = named('Tasks', ID.tasks)
  const first = named('First task', ID.first)
  const second = named('Second task', ID.second)
  return {
    [`${home}.md`]: [
      '# Home',
      '',
      '<aside>',
      '⚠️ Mind the **gap**.',
      '',
      '</aside>',
      '',
      `See ${link('Guide', 'Home', `${guide}.md`)} and [notion](https://www.notion.so/First-task-${hex(ID.first)}).`,
      '',
      'Price is $5 and $10, and $a+b$ is a formula. <u>Under</u> it.',
      '',
      '$$',
      'e = mc^2',
      '$$',
      '',
      '- [ ]  Ship it',
      '- [x]  Done already',
      '- A list',
      '    - Inside',
      '',
      '```mermaid',
      'graph TD; A-->B',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| a | 1 |',
      '',
      '![pic](Home/pic.png)',
      '',
      'A [gone file](Home/lost.pdf), a [gone page](Home/nowhere) and [bad](javascript:alert(1)) <script>alert(1)</script> kwref:abc~ @admin',
      '',
      link('Tasks', 'Home', `${tasks}.csv`),
      '',
    ].join('\n'),
    'Home/pic.png': PNG,
    [`Home/${guide}.md`]: ['# Guide', '', `Back to ${link('Home', '..', `${home}.md`)}.`, '', link('Boxed', 'Guide', `${boxed}.md`), ''].join('\n'),
    [`Home/Guide/${boxed}.md`]: '# Boxed\n\nIn a box.\n',
    [`Home/${tasks}.csv`]: 'Name,Status\r\nFirst task,Done\r\n',
    [`Home/${tasks}_all.csv`]: csv,
    [`Home/Tasks/${first}.md`]: [
      '# First task', '', 'Status: Done', `Related: Second task (${encodeURIComponent(second)}.md)`, 'Score: 42', '',
      'Do this first.', '',
    ].join('\n'),
    [`Home/Tasks/${second}.md`]: '# Second task\n\nStatus: Open\n',
  }
}

/** The files of a download that is in parts: one archive that holds the archives. */
export const markdownExport = (files: Record<string, string | Uint8Array> = markdownFiles()): Uint8Array => {
  const wrapped = Object.fromEntries(Object.entries(files).map(([name, content]) => [`Private & Shared/${name}`, content]))
  return zipOf({ 'Export-1234abcd-Part-1.zip': zipOf(wrapped) })
}

const article = (id: string, title: string, body: string, head = ''): string => [
  '<html><head><meta charset="utf-8"/><title>x</title><style>p { color: red }</style></head><body>',
  `<article id="${id}" class="page sans"><header>${head}<h1 class="page-title">${title}</h1></header>`,
  `<div class="page-body">${body}</div></article></body></html>`,
].join('')

export const htmlExport = (): Uint8Array => {
  const home = named('Home', ID.home)
  const guide = named('Guide', ID.guide)
  return zipOf({
    'index.html': '<html><body><a href="x.html">x</a></body></html>',
    [`${home}.html`]: article(ID.home, 'Home &amp; more', [
      '<figure class="block-color-red_background callout" style="display:flex"><div style="font-size:1.5em"><span class="icon">⚠️</span></div>',
      '<div style="width:100%">Mind the <strong>gap</strong>.</div></figure>',
      `<p>See <a href="Home/${encodeURIComponent(guide)}.html">Guide</a> and <span style="border-bottom:0.05em solid">this</span>.`,
      ' <a href="javascript:alert(1)">bad</a> <img src="x" onerror="alert(1)"/> kwref:abc~ @admin</p>',
      '<script>alert(1)</script><iframe src="https://evil.example"></iframe>',
      '<ul class="toggle"><li><details open=""><summary>More</summary><p>Hidden words</p></details></li></ul>',
      '<div class="column-list"><div style="width:30%" class="column"><p>Left</p></div><div style="width:70%" class="column"><p>Right</p></div></div>',
      '<pre class="code"><code class="language-Mermaid">graph TD; A--&gt;B</code></pre>',
      '<figure class="equation"><div><span class="katex"><math><semantics><mi>e</mi><annotation encoding="application/x-tex">e = mc^2</annotation></semantics></math></span></div></figure>',
      '<ul class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">Ship it</span></li></ul>',
      '<ul class="to-do-list"><li><div class="checkbox checkbox-off"></div> <span class="to-do-children-unchecked">Later</span></li></ul>',
      '<ol type="1" class="numbered-list" start="1"><li>One</li></ol><ol type="1" class="numbered-list" start="2"><li>Two</li></ol>',
      '<table class="simple-table"><thead><tr><th>Name</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>',
      '<a href="https://example.com/read" class="bookmark source"><div class="bookmark-info"><div class="bookmark-title">Read this</div></div></a>',
      '<blink>still here</blink>',
    ].join(''), [
      '<img class="page-cover-image" src="Home/cover.png" style="object-position:center 10%"/>',
      '<div class="page-header-icon"><span class="icon">🏠</span></div>',
    ].join('')),
    'Home/cover.png': PNG,
    [`Home/${guide}.html`]: article(ID.guide, 'Guide', `<p><a href="../${encodeURIComponent(home)}.html">Home</a></p>`,
      '').replace('<div class="page-body">', [
      '<table class="properties"><tbody>',
      '<tr class="property-row property-row-status"><th>Status</th><td><span class="status-value">Done</span></td></tr>',
      '<tr class="property-row property-row-formula"><th>Score</th><td>42</td></tr>',
      '</tbody></table><div class="page-body">',
    ].join('')),
  })
}
