import { getSchemaValidator, t, type Static } from 'elysia'
import {
  type Action,
  type ApiKeyScope,
  type AppError,
  type Principal,
  type Result,
  can,
  err,
  normalizePath,
  ok,
} from '@kawaii-wiki/core'
import type { PageCommands } from '../http/page-commands.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { Services } from '../services/index.ts'
import type { ResolvedPersonalApiKey } from '../services/personal-api-keys.ts'
import type { AssetStorage } from '../storage/assets.ts'
import type { JsonObject } from './protocol.ts'

export interface ToolContext {
  readonly services: Services
  readonly assetStorage: Pick<AssetStorage, 'get'>
  readonly commands: PageCommands
  readonly key: ResolvedPersonalApiKey
  /** The key's owner, limited to its scopes. */
  readonly principal: Principal
  /** Aborted when nobody waits for the answer any more. */
  readonly signal: AbortSignal
  readonly allowComment: () => boolean
}

type ContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

export interface ToolOutput {
  readonly data: JsonObject
  /** Replaces the default, which is `data` as text. */
  readonly content?: readonly ContentBlock[]
}

/** A refusal is a sentence for the model. It must not tell a hidden page from a missing one. */
export type ToolResult = Result<ToolOutput, string>

export interface Tool {
  readonly name: string
  readonly scope: ApiKeyScope | null
  readonly writes: boolean
  /** The entry in `tools/list`. */
  readonly listing: JsonObject
  /** The page a call is about, for the audit log. */
  target(args: unknown): string | null
  call(args: unknown, context: ToolContext): Promise<ToolResult>
}

type Fields = Parameters<typeof t.Object>[0]
type Args<F extends Fields> = Static<ReturnType<typeof t.Object<F>>>

interface ToolText {
  readonly name: string
  readonly title: string
  readonly description: string
}

const targetOf = (args: unknown): string | null => {
  const path = typeof args === 'object' && args !== null && 'path' in args ? args.path : null
  // Not checked yet, so it may be of any length.
  return typeof path === 'string' ? normalizePath(path.slice(0, 500)) : null
}

/** `run` gets arguments that match `fields`. */
const createTool = (
  text: ToolText,
  scope: ApiKeyScope | null,
  annotations: { readonly readOnlyHint: boolean; readonly destructiveHint: boolean },
  fields: Fields,
  run: (args: unknown, context: ToolContext) => Promise<ToolResult>,
): Tool => {
  const schema = t.Object(fields, { additionalProperties: false })
  const validator = getSchemaValidator(schema)
  return {
    name: text.name,
    scope,
    writes: !annotations.readOnlyHint,
    listing: {
      ...text,
      inputSchema: schema,
      annotations: { title: text.title, ...annotations, idempotentHint: true, openWorldHint: false },
    },
    target: targetOf,
    async call(args, context) {
      if (validator.Check(args)) return run(args, context)
      const problems = [...validator.Errors(args)].slice(0, 5).map(({ path, message }) => `${path || '/'}: ${message}`)
      return err(`Invalid arguments. ${problems.join('; ')}`)
    },
  }
}

export const readTool = <F extends Fields>(
  { scope, fields, ...text }: ToolText & { readonly scope: ApiKeyScope | null; readonly fields: F },
  run: (args: Args<F>, context: ToolContext) => Promise<ToolResult>,
): Tool => createTool(text, scope, { readOnlyHint: true, destructiveHint: false }, fields, (args, context) => run(args as Args<F>, context))

const idempotencyFields = {
  idempotencyKey: t.String({
    minLength: 8,
    maxLength: 200,
    description: 'A new unique value, such as a UUID, for every change you intend. Repeat the same value only to retry the same call: the change is then made once.',
  }),
}

interface WriteTool<F extends Fields> extends ToolText {
  readonly scope: ApiKeyScope
  /** Named in the answer and in the log, for example `page.create`. */
  readonly action: string
  /** Needed for `path` on every call, also when only the first answer is repeated. */
  readonly permission: Action | null
  /** Whether it takes something away or replaces it, so that a client asks the person first. */
  readonly destructive: boolean
  readonly fields: F & { readonly path: ReturnType<typeof t.String> }
}

/** A tool that changes something. It says what it changed, and a repeated call changes nothing more. */
export const writeTool = <F extends Fields>(
  { scope, action, permission, destructive, fields, ...text }: WriteTool<F>,
  change: (args: Args<F> & { path: string }, context: ToolContext) => Promise<Result<JsonObject, string>>,
): Tool => createTool(
  text,
  scope,
  { readOnlyHint: false, destructiveHint: destructive },
  { ...fields, ...idempotencyFields },
  async (args, context) => {
    const { idempotencyKey, ...request } = args as { path: string; idempotencyKey: string }
    const path = normalizePath(request.path)
    const actions: Action[] = ['page:read', ...(permission ? [permission] : [])]
    if (!actions.every((needed) => can(context.principal, needed, { path }))) return err(refusedAt(path))

    const fingerprint = JSON.stringify([text.name, Object.entries(request).sort(([a], [b]) => (a < b ? -1 : 1))])
    const outcome = await context.services.idempotency.once(context.key.keyId, idempotencyKey, fingerprint, async () =>
      context.signal.aborted ? err('The call was cancelled before anything was changed.') : await change({ ...request, path } as Args<F> & { path: string }, context))
    switch (outcome.kind) {
      case 'done': return ok({ data: { action, target: path, ...outcome.value, replayed: outcome.replayed } })
      case 'failed': return err(outcome.error)
      case 'mismatch': return err('This idempotencyKey belongs to a different call. Use a new one for a new change.')
      case 'unfinished': return err('The first call with this idempotencyKey is still running or was interrupted. Read the target to see whether it was changed, and use a new idempotencyKey only if it was not.')
    }
  },
)

export const missingPage = (path: string): string => `There is no page at "${path}", or this key may not read it.`
const refusedAt = (path: string): string => `This key may not do this at "${path}".`

/** The active page at exactly this path, if the key may read it. */
export const readablePage = async (path: string, { services, principal }: ToolContext): Promise<Result<PageRecord, string>> => {
  const page = await services.pageAccess.readExact(principal, normalizePath(path))
  return page.ok && page.value.lifecycle === 'active' ? page : err(missingPage(normalizePath(path)))
}

/** Like `readablePage`, for a change that is based on a version the caller has read. */
export const pageAtVersion = async (path: string, version: number, context: ToolContext): Promise<Result<PageRecord, string>> => {
  const page = await readablePage(path, context)
  if (!page.ok || page.value.updatedAt === version) return page
  return err(`Page "${path}" changed after the version you read. Read it again, then decide.`)
}

/** Put a refusal of the services in words, without telling that a hidden page takes up `path`. */
export const refusal = async (error: AppError, path: string, { services, principal }: ToolContext): Promise<Result<never, string>> => {
  if (error.kind === 'forbidden') return err(refusedAt(path))
  if (error.kind === 'not_found') return err(missingPage(path))
  if (error.kind !== 'conflict') return err(error.message)
  return err((await services.pageAccess.readExact(principal, path)).ok ? error.message : refusedAt(path))
}

const MAX_ITEMS = 100
export const pagingFields = {
  limit: t.Optional(t.Number({ multipleOf: 1, minimum: 1, maximum: MAX_ITEMS, description: `How many to return, ${MAX_ITEMS} at most. Default 50.` })),
  offset: t.Optional(t.Number({ multipleOf: 1, minimum: 0, description: 'How many to skip: `nextOffset` of the answer before.' })),
}

export interface Paging {
  readonly limit?: number
  readonly offset?: number
}

export const pagingOf = ({ limit = 50, offset = 0 }: Paging): Required<Paging> => ({ limit, offset })

/** `nextOffset` is null on the last page of results. */
export const paged = <T>(items: readonly T[], paging: Paging) => {
  const { limit, offset } = pagingOf(paging)
  const end = offset + limit
  return { items: items.slice(offset, end), total: items.length, nextOffset: end < items.length ? end : null }
}
