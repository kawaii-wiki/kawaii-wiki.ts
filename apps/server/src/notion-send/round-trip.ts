/**
 * Base → Notion → Base, and what differs afterwards. Tests run it against the
 * fake of Notion, and `scripts/verify-notion.ts` against a real workspace. It
 * works in a wiki of its own, never in one that people use.
 */
import { instantOf } from '@kawaii-wiki/core'
import { jsonOf, stringOf } from '../migration/notion/client.ts'
import { run, type TestProcess, valueOf } from '../migration/test-support.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import { createNotionSendClient } from './client.ts'
import type { SendReport } from './send.ts'
import { createNotionSendService, type NotionSendService } from './service.ts'

export interface Connection {
  readonly token: string
  readonly parent: string
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly requestsPerSecond?: number
}

export const createSender = ({ wiki }: TestProcess, connection: Connection): NotionSendService => createNotionSendService({
  bases: wiki.services.bases,
  access: wiki.services.pageAccess,
  accounts: async (principal) => valueOf(await wiki.services.admin.listUsers(principal)),
  origin: 'https://wiki.example.com',
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  fetcher: connection.fetcher,
  resolver: connection.resolver,
  requestsPerSecond: connection.requestsPerSecond,
})

/** Preview, send and wait, as the administrator of the wiki. */
export const sendBase = async (
  sender: NotionSendService, process: TestProcess, baseId: string, { token, parent }: Connection,
): Promise<SendReport> => {
  const { admin } = process.wiki
  const preview = valueOf(await sender.preview(admin, baseId, { token, parent }))
  valueOf(await sender.send(admin, baseId, { token, parent, confirm: preview.confirm }))
  await sender.settled(baseId)
  const status = sender.status(admin, baseId)
  if (status.state !== 'done' || !status.report) {
    throw new Error(status.state === 'failed' ? status.failure?.message : 'The run did not end.')
  }
  return status.report
}

/** Imports one database with the importer, and gives the id of the Base that it made. */
export const importDatabase = async (process: TestProcess, databaseUrl: string, token: string): Promise<string> => {
  const { service, wiki } = process
  const before = new Set(valueOf(await wiki.services.bases.list(wiki.admin)).map(({ id }) => id))
  // Below a path of its own: an import before this one has pages of the same names.
  const { id } = valueOf(await service.create({
    adapter: 'notion-api', options: { pages: databaseUrl, allPagesOpen: true }, secrets: { token },
    target: { pathPrefix: `round-trip-${before.size}` },
  }, wiki.admin))
  await run(process, id, 'check')
  await run(process, id, 'prepare')
  // People are connected to accounts by their name: the same as the one they were sent with.
  const accounts = valueOf(await wiki.services.admin.listUsers(wiki.admin))
  for (const identity of (await service.identities({ limit: 200, offset: 0 })).identities) {
    const account = accounts.find(({ name }) => name === identity.name)
    if (account && !identity.userId) valueOf(await service.mapIdentity(identity.id, account.id, wiki.admin))
  }
  const job = await run(process, id, 'apply')
  if (job.status !== 'done') throw new Error(`The import did not end: ${job.status} ${job.message ?? ''}`)
  const made = valueOf(await wiki.services.bases.list(wiki.admin)).filter((base) => !before.has(base.id))
  if (made.length !== 1) throw new Error(`The import made ${made.length} Bases instead of one.`)
  return made[0]!.id
}

export const createAccount = async ({ wiki }: TestProcess, name: string, email: string) => valueOf(await wiki.services.users.create(
  { email, name, password: crypto.randomUUID(), role: 'editor' },
))

/** A Base with every kind of column that goes, and three rows. `person` fills the person column. */
export const seedSample = async ({ wiki }: TestProcess, person?: { readonly id: string }) => {
  const { services, admin } = wiki
  valueOf(await services.pages.create({ path: 'team/tasks', title: 'Tasks', content: 'Home of the tasks' }, admin))
  let base = valueOf(await services.bases.create(admin, { page: 'team/tasks', name: 'Round trip', description: 'What we do.' }))
  const add = async (name: string, type: string, config?: unknown) => {
    base = valueOf(await services.bases.addProperty(admin, base.id, { name, type, config, expectedVersion: base.schemaVersion })).base
    return base.properties.find((property) => property.name === name)!.id
  }
  const note = await add('Note', 'long_text')
  const cost = await add('Cost', 'number', { numberFormat: 'currency', currency: 'JPY' })
  const kind = await add('Kind', 'select', { options: [{ id: 'a', name: 'Bug, small', color: 'red' }, { id: 'b', name: 'Feature', color: 'blue' }] })
  const state = await add('State', 'status', { options: [{ id: 't', name: 'Next', color: 'gray', group: 'todo' }, { id: 'd', name: 'Shipped', color: 'green', group: 'done' }] })
  const tags = await add('Tags', 'multi_select', { options: [{ id: 'x', name: 'x', color: 'gray' }, { id: 'y', name: 'y', color: 'pink' }] })
  const due = await add('Due', 'date')
  const done = await add('Done', 'checkbox')
  const link = await add('Link', 'url')
  const mail = await add('Mail', 'email')
  const phone = await add('Phone', 'phone')
  const owner = await add('Owner', 'person')
  const blocked = await add('Blocked by', 'relation', { relation: { base: base.id } })
  await add('Twice', 'formula', { formula: { expression: 'prop("Cost") * 2' } })
  await add('Added', 'created_at')
  const row = async (title: string, values: Record<string, unknown>, content = '') =>
    valueOf(await services.bases.addRow(admin, base.id, { title, values, content })).page
  const first = await row('First', {
    [note]: 'n'.repeat(3_000), [cost]: 1200, [kind]: 'a', [state]: 't', [tags]: ['x', 'y'],
    [due]: { start: '2026-03-04T09:30', end: '2026-03-05T10:00', timeZone: 'Asia/Tokyo' }, [done]: true,
    [link]: 'https://example.com/a', [mail]: 'a@example.com', [phone]: '+81 3 1234 5678', ...(person ? { [owner]: [person.id] } : {}),
  }, '# Plan\n\n- [ ] Ship it\n\n![diagram](/assets/abc.png) and [the tasks](/team/tasks).\n')
  await row('Second', { [state]: 'd', [kind]: 'b', [due]: { start: '2026-04-01' }, [blocked]: [first.id] })
  await row('Third', { [cost]: -0.5 })
  return { base }
}

/** What cannot be the same after the sample went to Notion: Notion takes no comma in the name of an option. */
export const KNOWN_DIFFERENCES: readonly string[] = ['row “First”, column “Kind”: Bug， small, not Bug, small']

export interface Content {
  /** By name. */
  readonly columns: ReadonlyMap<string, { readonly type: string; readonly options: readonly string[] }>
  /** By title, and within a row by the name of the column. Empty cells are left out. */
  readonly rows: ReadonlyMap<string, ReadonlyMap<string, string>>
}

const dateOf = (value: unknown): string => {
  const { start, end, timeZone } = value as { start: string; end?: string; timeZone?: string }
  const moment = (clock: string): string => (clock.length === 10 ? clock : new Date(instantOf(clock, timeZone ?? 'UTC')).toISOString().slice(0, 16))
  return [start, ...(end ? [end] : [])].map(moment).join('/')
}

/** What a Base holds, in words that do not depend on the ids that it was given. */
export const contentOf = async ({ wiki }: TestProcess, baseId: string): Promise<Content> => {
  const { bases } = wiki.services
  const base = valueOf(await bases.get(wiki.admin, baseId))
  const answer = valueOf(await bases.query(wiki.admin, baseId, { limit: 200 }))
  const titles = new Map(Object.entries(answer.references.pages).map(([id, page]) => [id, page.title]))
  const columns = new Map(base.properties.map((property) => [property.name, {
    type: property.type,
    options: (property.config.options ?? []).map(({ name, color, group }) => [name, color, group].filter(Boolean).join(' ')),
  }]))
  const rows = new Map(answer.rows.map((row) => [row.title, new Map(base.properties.flatMap((property) => {
    // What the wiki records of a row goes to Notion as a date of its own.
    const value = property.type === 'created_at' ? { start: new Date(row.createdAt).toISOString().slice(0, 16), timeZone: 'UTC' }
      : row.values[property.id]
    if (value === undefined || value === null) return []
    const ids = (Array.isArray(value) ? value : [value]) as string[]
    const option = (id: string): string => property.config.options?.find((item) => item.id === id)?.name ?? id
    const said = property.type === 'date' || property.type === 'created_at' ? dateOf(value)
      : property.type === 'relation' ? ids.map((id) => titles.get(id) ?? id).sort().join(', ')
        : property.type === 'person' ? ids.map((id) => answer.references.users[id]?.name ?? id).sort().join(', ')
          : ['select', 'status', 'multi_select'].includes(property.type) ? ids.map(option).sort().join(', ')
            : typeof value === 'object' ? JSON.stringify(value) : String(value)
    return said ? [[property.name, said] as const] : []
  }))]))
  return { columns, rows }
}

/**
 * What the second has that the first does not have the same, in sentences. With
 * `types`, the kinds and the options of the columns have to be the same too.
 */
export const differences = (first: Content, second: Content, { types = true }: { readonly types?: boolean } = {}): string[] => {
  const found: string[] = []
  for (const [name, column] of first.columns) {
    const other = second.columns.get(name)
    if (!other) found.push(`column “${name}” is missing`)
    else if (types && other.type !== column.type) found.push(`column “${name}” is ${other.type}, not ${column.type}`)
    else if (types && other.options.join() !== column.options.join()) found.push(`column “${name}” has other options`)
  }
  for (const name of second.columns.keys()) if (!first.columns.has(name)) found.push(`column “${name}” is new`)
  for (const [title, cells] of first.rows) {
    const other = second.rows.get(title)
    if (!other) {
      found.push(`row “${title}” is missing`)
      continue
    }
    for (const name of first.columns.keys()) {
      if (second.columns.has(name) && cells.get(name) !== other.get(name)) {
        found.push(`row “${title}”, column “${name}”: ${other.get(name) ?? '(empty)'}, not ${cells.get(name) ?? '(empty)'}`)
      }
    }
  }
  if (second.rows.size !== first.rows.size) found.push(`${second.rows.size} rows, not ${first.rows.size}`)
  return found
}

export interface Step {
  readonly passed: boolean
  readonly what: string
  readonly details: readonly string[]
}

const sent = (what: string, report: SendReport): Step => ({
  passed: report.matching === report.rows && !report.textNotSentCount,
  what: `${what}: ${report.matching} of ${report.rows} rows read back from Notion as they are here`,
  details: [
    ...report.differing.map(({ title, columns }) => `differs: ${title} (${columns.join(', ')})`),
    ...report.missing.map((title) => `missing: ${title}`),
    ...report.textNotSent.map((title) => `text not taken: ${title}`),
  ],
})

/**
 * The whole round trip with a sample Base: send, import, send what was imported,
 * import again. It tells each step, and the databases that it made in Notion.
 */
export const verifyRoundTrip = async (
  server: TestProcess, connection: Connection, tell: (step: Step) => void, made: (databaseUrl: string) => void,
): Promise<void> => {
  const { token } = connection
  const client = createNotionSendClient(connection)
  // Somebody of the workspace, so that the person column has something to say.
  const users = await client.list('/users', {}, [403]) ?? []
  const person = users.flatMap(({ results }) => results).find((user) => stringOf(jsonOf(user.person).email))
  const account = person
    ? await createAccount(server, stringOf(person.name) || 'Person', stringOf(jsonOf(person.person).email))
    : undefined
  const { base } = await seedSample(server, account)
  const sender = createSender(server, connection)
  const first = await sendBase(sender, server, base.id, connection)
  made(first.url)
  tell(sent(account ? 'Base to Notion' : 'Base to Notion (without a person: the integration may not read e-mail addresses)', first))

  const back = await importDatabase(server, first.url, token)
  const imported = await contentOf(server, back)
  const unexpected = differences(await contentOf(server, base.id), imported, { types: false })
    .filter((line) => !KNOWN_DIFFERENCES.includes(line))
  tell({ passed: !unexpected.length, what: 'Notion to Base: the imported Base has the same values', details: unexpected })

  const second = await sendBase(sender, server, back, connection)
  made(second.url)
  tell(sent('Imported Base to Notion again', second))

  const again = await contentOf(server, await importDatabase(server, second.url, token))
  const changed = differences(imported, again)
  tell({ passed: !changed.length, what: 'Import again: the same columns, kinds, options and values', details: changed })

  const repeated = await sendBase(sender, server, back, connection)
  tell({
    passed: repeated.added === 0 && repeated.url === second.url,
    what: `Sending once more adds nothing: ${repeated.added} rows added`, details: [],
  })
}
