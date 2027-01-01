/**
 * Sending a Base to Notion, as an administrator asks for it: a preview that
 * writes nothing, and a run that goes on in this process until the rows are
 * there and read back.
 *
 * Only what the one who sends may read goes: the Base is read with their rights,
 * row by row, and so is the text of each page. The token is held in memory for
 * the time of a request or a run, and is stored nowhere.
 */
import { createHash } from 'node:crypto'
import {
  type AppError, type BaseProperty, type Principal, type Result, conflict, err, ok, unauthorized, validationError,
} from '@kawaii-wiki/core'
import { createRedactor } from '../migration/credentials.ts'
import { jsonOf, listOf, stringOf } from '../migration/notion/client.ts'
import { idAtEnd, notionId, notionLink } from '../migration/notion/ids.ts'
import { MARKER_COLUMN } from '../migration/notion/sent.ts'
import { audit, type StructuredLogger } from '../observability/logging.ts'
import type { BaseQueryAnswer, BaseReferences, BaseService } from '../services/bases.ts'
import type { PageAccessService } from '../services/page-access.ts'
import type { WebhookFetcher, WebhookHostnameResolver } from '../services/webhooks.ts'
import { sleep } from '../migration/source-http.ts'
import { createNotionSendClient, NotionSendError, sendFailure } from './client.ts'
import { cellOf, type Column, type Lookups, MAX_ROWS, type NotionKind, planColumns, type Remark, type SendRow } from './columns.ts'
import { findDatabases, markdownFor, NO_MARKER, readSent, sendToNotion, type SendProgress, type SendReport, type Snapshot } from './send.ts'

const PAGE_OF_ROWS = 200
/** A query may show what was just written a moment later. */
const SETTLE_MS = 3_000

export interface NotionSendInput {
  readonly token: string
  /** The address or the id of the page that the database stands below. */
  readonly parent: string
}

export interface NotionPreview {
  readonly parent: { readonly title: string }
  /** The database of this Base that is below the page already, and how many rows it has yet to get. */
  readonly existing: { readonly url: string; readonly rows: number; readonly missing: number } | null
  readonly rows: number
  readonly columns: ReadonlyArray<{ readonly name: string; readonly kind: NotionKind }>
  readonly remarks: readonly Remark[]
  /** What to send back to say that this preview is what is wanted. */
  readonly confirm: string
}

export type NotionSendStatus =
  | { readonly state: 'none' }
  | (SendProgress & {
    readonly state: 'running' | 'done' | 'failed'
    readonly startedAt: number
    readonly endedAt?: number
    /** All of these are told only to the one who sends: they name rows and pages that others may not see. */
    readonly report?: SendReport
    readonly failure?: { readonly code: string; readonly message: string }
    /** The page the database is below, as it was given and by its title. */
    readonly parent?: { readonly address: string; readonly title: string }
    /** What the preview said would not carry over. */
    readonly remarks?: readonly Remark[]
    readonly url?: string
  })

export interface NotionSendService {
  preview(principal: Principal | null, baseId: string, input: NotionSendInput): Promise<Result<NotionPreview, AppError>>
  send(principal: Principal | null, baseId: string, input: NotionSendInput & { readonly confirm: string }): Promise<Result<NotionSendStatus, AppError>>
  status(principal: Principal | null, baseId: string): NotionSendStatus
  /** Stops a run. What is in Notion by then stays, and sending again goes on from there. */
  stop(principal: Principal | null, baseId: string): Promise<NotionSendStatus>
  /** Ends when the run for the Base has ended. For scripts and tests. */
  settled(baseId: string): Promise<void>
}

export interface NotionSendDeps {
  readonly bases: Pick<BaseService, 'get' | 'query'>
  readonly access: Pick<PageAccessService, 'readExact'>
  readonly accounts: (principal: Principal) => Promise<readonly { readonly id: string; readonly name: string; readonly email: string }[]>
  /** The public address of this wiki, for links to its pages. */
  readonly origin: string
  readonly logger: StructuredLogger
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly requestsPerSecond?: number
  /** Runs stop when it aborts. */
  readonly signal?: AbortSignal
}

interface Run {
  readonly actorId: string
  readonly startedAt: number
  state: 'running' | 'done' | 'failed'
  progress: SendProgress
  report?: SendReport
  failure?: { code: string; message: string }
  endedAt?: number
  url?: string
  readonly parent: { readonly address: string; readonly title: string }
  readonly remarks: readonly Remark[]
  readonly stopper: AbortController
  ended: Promise<void>
}

class Refused extends Error {
  constructor(readonly error: AppError) {
    super(error.message)
  }
}

const valueOf = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new Refused(result.error)
  return result.value
}

export const createNotionSendService = (deps: NotionSendDeps): NotionSendService => {
  const runs = new Map<string, Run>()
  const origin = deps.origin.replace(/\/+$/, '')

  /** The Base with every row that this person may read, and names for what its cells refer to. */
  const readBase = async (principal: Principal, baseId: string) => {
    const base = valueOf(await deps.bases.get(principal, baseId))
    const rows: SendRow[] = []
    const references: { users: Record<string, { name: string }>; pages: Record<string, BaseReferences['pages'][string]>; files: Record<string, { name: string }> } =
      { users: {}, pages: {}, files: {} }
    let cursor: string | null = null
    do {
      const answer: BaseQueryAnswer = valueOf(await deps.bases.query(principal, baseId, { limit: PAGE_OF_ROWS, cursor }))
      rows.push(...answer.rows)
      Object.assign(references.users, answer.references.users)
      Object.assign(references.pages, answer.references.pages)
      Object.assign(references.files, answer.references.files)
      cursor = answer.cursor
      if (rows.length > MAX_ROWS) {
        throw new Refused(validationError(`A Base of more than ${MAX_ROWS} rows cannot be sent: Notion could not give them all back.`, 'notion-too-many-rows'))
      }
    } while (cursor)
    return { base, rows, references }
  }

  const prepare = async (principal: Principal | null, baseId: string, input: NotionSendInput, signal = deps.signal) => {
    if (!principal) throw new Refused(unauthorized())
    const token = input.token.trim()
    const address = input.parent.trim()
    const parentId = notionId(address) ?? notionLink(address)?.id ?? idAtEnd(address)
    if (!token || /\s/.test(token)) throw new Refused(validationError('Enter the token of the Notion integration.', 'token'))
    if (!parentId) throw new Refused(validationError('Enter the address or the ID of a page in Notion.', 'parent'))

    const { base, rows, references } = await readBase(principal, baseId)
    const properties = new Map<string, BaseProperty>(base.properties.map((property) => [property.id, property]))
    const client = createNotionSendClient({
      token, fetcher: deps.fetcher, resolver: deps.resolver, requestsPerSecond: deps.requestsPerSecond, signal,
    })
    const page = await client.get(`/pages/${parentId}`, [400, 404])
    if (!page) throw new NotionSendError('not-found', 'Notion does not have this page, or it is not shared with the integration.')
    const title = listOf(Object.values(jsonOf(page.properties)).map(jsonOf).find(({ type }) => type === 'title')?.title)
      .map((part) => stringOf(part.plain_text)).join('')
    const databases = await findDatabases(client, parentId)

    // Who is who: by the e-mail address, which the integration may be allowed to read.
    const people = base.properties.some(({ type }) => type === 'person')
    const notionUsers = new Map<string, string>()
    const accounts = people ? await deps.accounts(principal) : []
    if (people) {
      const lists = await client.list('/users', {}, [403]) ?? []
      const byEmail = new Map(lists.flatMap(({ results }) => results).flatMap((user) => {
        const email = stringOf(jsonOf(user.person).email).toLowerCase()
        return email ? [[email, stringOf(user.id)] as const] : []
      }))
      for (const account of accounts) {
        const id = byEmail.get(account.email.toLowerCase())
        if (id) notionUsers.set(account.id, id)
      }
    }
    const names = new Map(accounts.map((account) => [account.id, account.name]))
    const lookups: Lookups = {
      user: (id) => references.users[id]?.name ?? names.get(id),
      notionUser: (id) => notionUsers.get(id),
      page: (id) => references.pages[id],
      file: (id) => references.files[id]?.name,
      origin,
    }

    const targets = new Map<string, string>()
    for (const property of base.properties) {
      const target = property.config.relation?.base
      if (!target || targets.has(target)) continue
      const found = await deps.bases.get(principal, target)
      if (found.ok) targets.set(target, found.value.name)
    }
    const { columns, remarks } = planColumns(base.properties, {
      // A Base that the sender may not know of is not linked to.
      linkable: (target) => target === baseId || (targets.has(target) && databases.has(target)),
      baseName: (target) => targets.get(target),
      unknownPeople: (propertyId) => [...new Set(rows.flatMap((row) => (row.values[propertyId] ?? []) as string[]))]
        .filter((id) => !notionUsers.has(id))
        .map((id) => lookups.user(id) ?? id),
    })

    const database = databases.get(baseId)
    let existing: NotionPreview['existing'] = null
    if (database) {
      const schema = jsonOf((await client.get(`/data_sources/${database.sourceId}`))?.properties)
      if (jsonOf(schema[MARKER_COLUMN]).type !== 'rich_text') throw new NotionSendError('invalid', NO_MARKER)
      for (const { name, kind } of columns) {
        // Relations that are not there yet are added, and a title is found by its kind.
        if (kind !== 'title' && kind !== 'relation' && jsonOf(schema[name]).type !== kind) remarks.push({ code: 'column-not-added', column: name })
      }
      const sent = (await readSent(client, database.sourceId, schema, [])).rows
      existing = { url: database.url, rows: sent.size, missing: rows.filter((row) => !sent.has(row.id)).length }
    }
    for (const column of columns) {
      const property = properties.get(column.property)
      const cut = rows.filter((row) => cellOf(column, property, row, lookups).cut).length
      if (cut) remarks.push({ code: 'values-cut', column: column.name, count: cut })
      const failed = rows.filter((row) => row.errors?.[column.property]).length
      if (failed) remarks.push({ code: 'values-errors', column: column.name, count: failed })
    }

    const confirm = createHash('sha256').update(JSON.stringify([
      baseId, parentId, columns.map((column: Column) => [column.property, column.name, column.kind, column.target ?? null]),
    ])).digest('hex')
    const snapshot: Snapshot = {
      baseId, name: base.name, description: base.description, properties, rows,
      async content(row) {
        const found = await deps.access.readExact(principal, row.path)
        return found.ok ? found.value.content : null
      },
    }
    let pictured = 0
    for (const row of rows) {
      const text = await snapshot.content(row)
      if (text && markdownFor(text, '') !== text.toWellFormed()) pictured += 1
    }
    if (pictured) remarks.push({ code: 'pictures-left-out', count: pictured })
    const preview: NotionPreview = {
      parent: { title }, existing, rows: rows.length, columns: columns.map(({ name, kind }) => ({ name, kind })), remarks, confirm,
    }
    return { principal, parentId, client, snapshot, columns, lookups, preview, token }
  }

  const attempt = async <T>(run: () => Promise<T>): Promise<Result<T, AppError>> => {
    try {
      return ok(await run())
    } catch (error) {
      if (error instanceof Refused) return err(error.error)
      const { code, message } = sendFailure(error)
      if (code === 'failed') throw error
      return err(validationError(message, `notion-${code}`))
    }
  }

  const statusOf = (run: Run | undefined, principal: Principal | null): NotionSendStatus => {
    if (!run) return { state: 'none' }
    const own = principal?.id === run.actorId
    return {
      state: run.state, startedAt: run.startedAt, ...run.progress,
      ...(run.endedAt ? { endedAt: run.endedAt } : {}),
      ...(own ? { parent: run.parent, remarks: run.remarks } : {}),
      ...(own && run.url ? { url: run.url } : {}),
      ...(own && run.report ? { report: run.report } : {}),
      ...(own && run.failure ? { failure: run.failure } : {}),
    }
  }

  return {
    preview: (principal, baseId, input) => attempt(async () => (await prepare(principal, baseId, input)).preview),

    send: (principal, baseId, { confirm, ...input }) => attempt(async () => {
      const busy = (): void => {
        if (runs.get(baseId)?.state === 'running') throw new Refused(conflict('This Base is being sent to Notion already.'))
      }
      busy()
      const stopper = new AbortController()
      const signal = deps.signal ? AbortSignal.any([deps.signal, stopper.signal]) : stopper.signal
      const prepared = await prepare(principal, baseId, input, signal)
      if (prepared.preview.confirm !== confirm) {
        throw new Refused(conflict('The Base or the page in Notion changed since the preview. Look at the preview again.'))
      }
      busy()
      const actorId = prepared.principal.id
      const run: Run = {
        actorId, startedAt: Date.now(), state: 'running', progress: { phase: 'reading', done: 0, total: prepared.snapshot.rows.length },
        parent: { address: input.parent.trim(), title: prepared.preview.parent.title }, remarks: prepared.preview.remarks,
        url: prepared.preview.existing?.url, stopper, ended: Promise.resolve(),
      }
      runs.set(baseId, run)
      const details = { userId: actorId, baseId, parent: prepared.parentId, rows: prepared.snapshot.rows.length }
      audit(deps.logger, 'base.notion.send', details)
      run.ended = (async () => {
        try {
          run.report = await sendToNotion({
            client: prepared.client, parentId: prepared.parentId, snapshot: prepared.snapshot, columns: prepared.columns,
            lookups: prepared.lookups, progress: (at) => { run.progress = at }, found: (url) => { run.url = url },
            settle: () => sleep(SETTLE_MS, signal),
          })
          run.state = 'done'
          audit(deps.logger, 'base.notion.sent', { ...details, added: run.report.added, matching: run.report.matching })
        } catch (error) {
          run.failure = stopper.signal.aborted ? { code: 'stopped', message: 'Sending was stopped.' } : sendFailure(error)
          run.state = 'failed'
          const detail = error instanceof Error ? createRedactor({ token: prepared.token })(error.message) : run.failure.message
          deps.logger.warn({ type: 'bases', action: 'notion_send_failed', baseId, error: detail })
        } finally {
          run.endedAt = Date.now()
        }
      })()
      return statusOf(run, prepared.principal)
    }),

    status: (principal, baseId) => statusOf(runs.get(baseId), principal),

    async stop(principal, baseId) {
      const run = runs.get(baseId)
      if (principal && run?.state === 'running') {
        audit(deps.logger, 'base.notion.stop', { userId: principal.id, baseId })
        run.stopper.abort()
        await run.ended
      }
      return statusOf(run, principal)
    },

    settled: async (baseId) => runs.get(baseId)?.ended,
  }
}
