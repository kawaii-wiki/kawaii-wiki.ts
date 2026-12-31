/**
 * Notion through its API, with the token of a connection that the pages are
 * shared with. Only reads: GET requests, and the two reads that Notion takes as
 * POST. `docs/NOTION.md` says what it brings and what Notion does not give.
 * https://developers.notion.com/reference/intro
 */
import { err, ok, validationError } from '@kawaii-wiki/core'
import type { ConnectionAdapter, ConnectionContext, MigrationBatch, MigrationFinding, MigrationInventory } from '../adapter.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { createNotionReader } from '../notion/api.ts'
import { createNotionClient, jsonOf, NOTION_VERSION, stringOf, unknownAnswer } from '../notion/client.ts'
import { pageItems } from '../notion/emit.ts'
import { idAtEnd, notionId, notionLink } from '../notion/ids.ts'
import { countFinding, isTooMany, notionCapabilities, notionInventory } from '../notion/shared.ts'
import { createPlacer, decodeCursor, searchWorkspace, type Walk, walk } from '../notion/walk.ts'

const MAX_ROOTS = 50

interface Options {
  /** Ids of the top pages to import; empty for everything that the token may read. */
  readonly pages: readonly string[]
  readonly allPagesOpen: boolean
}

type Context = ConnectionContext<Options>

/** Looks at the workspace of the token and says where the reading starts. */
const open = async (context: Context) => {
  const client = createNotionClient(context.http, context.secrets.token ?? '')
  const bot = jsonOf((await client.get('/users/me'))?.bot)
  const workspace = notionId(bot.workspace_id) ?? stringOf(bot.workspace_id)
  if (!workspace) throw unknownAnswer()
  const found = await searchWorkspace(client, context.signal)
  const placer = createPlacer(client, found)
  const roots = context.options.pages.length
    ? await placer.given(context.options.pages, context.signal)
    : await placer.topPages(context.signal)
  const reader = createNotionReader(client, context.http, { allPagesOpen: context.options.allPagesOpen, signal: context.signal },
    new Map([...found.values()].map(({ id, title }) => [id, title || 'Untitled'])))
  return { found, roots, reader, workspace, workspaceName: stringOf(bot.workspace_name) }
}

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const { roots, reader } = await open(context)
  const state: Walk = { seen: new Set(), trashed: 0 }
  const settings = { restrictAll: !context.options.allPagesOpen, pageBytes: context.limits.pageBytes }
  for await (const { page, cursor: next } of walk(reader, roots, decodeCursor(cursor), state, context.signal)) {
    const items = pageItems(page, settings)
    const [first] = items
    const size = first?.kind === 'page' ? first.content.length + (first.row ? JSON.stringify(first.row).length : 0) : 0
    yield { items: () => items, size, cursor: next }
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

/** Reads everything once, without the files, so that the numbers and what will be missing are known before the import. */
const preflight = async (context: Context): Promise<MigrationInventory> => {
  const { options, limits, signal } = context
  const { found, roots, reader, workspace, workspaceName } = await open(context)
  const state: Walk = { seen: new Set(), trashed: 0 }
  const counted = { pages: 0, assets: 0, bases: 0, bytes: 0 }
  let unreadable = 0
  for await (const { page } of walk(reader, roots, null, state, signal)) {
    counted.pages += 1
    counted.assets += page.files.length
    counted.bases += page.bases?.length ?? 0
    if (page.problem) unreadable += 1
    if (isTooMany(counted, limits)) break
  }
  const missed = options.pages.length || isTooMany(counted, limits) ? 0 : [...found.keys()].filter((id) => !state.seen.has(id)).length
  const findings: MigrationFinding[] = [
    {
      severity: 'info', code: 'notion-api-limits',
      message: 'The Notion API gives no permissions, no history, no resolved comments, no comments on single blocks and no automations of databases. Templates and forms of databases are not imported.',
    },
    ...countFinding('warning', 'notion-pages-not-reached', 'Notion finds pages that do not stand on any page that was read. Add their addresses to import them.', missed),
    ...countFinding('warning', 'notion-pages-unreadable', 'Some pages or databases cannot be read and are reported as failed.', unreadable),
    ...countFinding('info', 'trashed-skipped', 'Pages in the trash of Notion are not imported.', state.trashed),
    ...(reader.refused.comments
      ? [{ severity: 'warning' as const, code: 'notion-comments-not-allowed', message: 'The connection of the token may not read comments, so none are imported.' }]
      : []),
    ...(reader.refused.users
      ? [{ severity: 'info' as const, code: 'notion-users-not-allowed', message: 'The connection of the token may not look people up, so some have no name.' }]
      : []),
    ...(workspaceName ? [{ severity: 'info' as const, code: 'notion-workspace', message: `Reading the workspace “${workspaceName}”.` }] : []),
  ]
  return notionInventory(counted, limits, options.allPagesOpen, findings, {
    sourceId: `notion-api:${workspace}`,
    sourceVersion: `Notion API ${NOTION_VERSION}`,
  })
}

export const notionApiAdapter: ConnectionAdapter<Options> = {
  id: 'notion-api',
  version: 1,
  input: 'connection',
  // https://developers.notion.com/reference/request-limits
  requestsPerSecond: 3,
  fields: [
    { name: 'token', kind: 'secret', required: true },
    { name: 'pages', kind: 'text' },
    { name: 'allPagesOpen', kind: 'flag' },
  ],
  capabilities: notionCapabilities({ comments: 'partial', authors: 'full', icons: 'partial' }),
  parseOptions: (values) => {
    const given = String(values.pages ?? '').split(/[\s,]+/).filter(Boolean)
    const ids = given.map((value) => notionId(value) ?? notionLink(value)?.id ?? idAtEnd(value))
    if (given.length > MAX_ROOTS || ids.includes(null)) {
      return err(validationError('Enter the address or ID of each Notion page or database, separated by commas', 'pages'))
    }
    return ok({ pages: [...new Set(ids as string[])], allPagesOpen: values.allPagesOpen === true })
  },
  preflight,
  read,
}
