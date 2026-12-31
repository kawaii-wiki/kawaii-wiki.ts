/**
 * Writing help, answers and search by meaning, inside the rules of the wiki.
 *
 * Every page is checked twice: before its text is chosen for a provider, and
 * again, with the rules of that moment, before anything made from it is shown.
 */
import {
  AI_ASSIST_ACTIONS,
  AI_INSTRUCTION_MAX_CHARS,
  AI_LANGUAGE_MAX_CHARS,
  AI_QUESTION_MAX_CHARS,
  type AiAssistAction,
  type AiLocality,
  type AppError,
  type Principal,
  type Result,
  can,
  confineAiMarkdown,
  conflict,
  createRenderer,
  err,
  forbidden,
  isPersonalPath,
  normalizePath,
  notFound,
  ok,
  spaceAllowsAi,
  spaceKeyOf,
  unauthorized,
  validationError,
} from '@kawaii-wiki/core'
import type { StructuredLogger } from '../observability/logging.ts'
import type { AiMessageRecord, AiRepository } from '../repositories/ai.ts'
import type { PageListingRecord, PageReadRepository, PageRecord } from '../repositories/pages.ts'
import type { SettingsRepository } from '../repositories/settings.ts'
import type { AuthzService } from '../services/authz.ts'
import { isPublished, type PageAccessService } from '../services/page-access.ts'
import type { PageService } from '../services/pages.ts'
import type { SearchService } from '../services/search.ts'
import type { SpaceService } from '../services/spaces.ts'
import { isUserActive, type UserService } from '../services/users.ts'
import type { WebhookHostnameResolver } from '../services/webhooks.ts'
import { embeddingText, hashOf, packVector, partsOf, similarity, storedParts, unpackVector } from './chunks.ts'
import { endsUp, type AiEndpoint, type AiEnv } from './env.ts'
import { createAiIndexer, type AiIndexer } from './indexer.ts'
import { ASK_SYSTEM, ASSIST_SYSTEM, askMessage, assistMessage } from './prompts.ts'
import { AI_PROTOCOLS, type AiMessage, type GenerateRequest } from './providers/index.ts'
import { AiError, createAiTransport, type AiTarget } from './transport.ts'
import type {
  AiAdminView,
  AiAnswer,
  AiAssistResult,
  AiCitation,
  AiConversation,
  AiConversationSummary,
  AiEndpointView,
  AiProviderDescription,
  AiSearchResult,
  AiStatus,
} from './types.ts'
import { createAiLimits, type AiSpend } from './usage.ts'

export const AI_SITE_SETTING = 'aiSiteEnabled'

const DAY_MS = 24 * 60 * 60 * 1000
const USAGE_DAYS = 90
/** For chats that are left after the provider was taken out of the configuration. */
const DEFAULT_RETENTION_DAYS = 30
const DOCUMENTS = 6
const DOCUMENT_CHARS = 3_200
const HITS = 20
const HISTORY_PAIRS = 4
/** More than this is cut off, whatever the provider was told about tokens. */
const MAX_ANSWER_CHARS = 64_000
const CONVERSATIONS = 50
const EXCERPT_CHARS = 160

export interface AiScope {
  readonly spaceKey?: string
  readonly pathPrefix?: string
}

export interface AiAssistRequest {
  readonly action: AiAssistAction
  readonly path: string
  readonly text: string
  readonly instruction?: string
  readonly language?: string
}

export interface AiAskRequest extends AiScope {
  readonly question: string
  readonly conversationId?: string
}

export interface AiSearchRequest extends AiScope {
  readonly q: string
}

export interface AiService {
  status(principal: Principal | null, path?: string): Promise<AiStatus>
  assist(principal: Principal | null, request: AiAssistRequest, signal: AbortSignal): Promise<Result<AiAssistResult, AppError>>
  ask(principal: Principal | null, request: AiAskRequest, signal: AbortSignal): Promise<Result<AiAnswer, AppError>>
  search(principal: Principal | null, request: AiSearchRequest, signal: AbortSignal): Promise<Result<AiSearchResult, AppError>>
  conversations(principal: Principal | null): Promise<Result<AiConversationSummary[], AppError>>
  conversation(principal: Principal | null, id: string): Promise<Result<AiConversation, AppError>>
  deleteConversation(principal: Principal | null, id: string): Promise<Result<true, AppError>>
  admin(): Promise<AiAdminView>
  /** Turns AI on or off for the site. Administrators only; the route checks that. */
  setEnabled(enabled: boolean): Promise<Result<true, AppError>>
  rebuildIndex(): Promise<Result<true, AppError>>
  /** Brings the index closer to the pages. Does nothing without an embedding model. */
  updateIndex(): Promise<void>
  /** Removes what is past its time, and what was made from pages that are gone. */
  sweep(): Promise<void>
}

export interface AiServiceOptions {
  readonly env: AiEnv | null
  readonly repository: AiRepository
  readonly pageReads: Pick<PageReadRepository, 'listActiveSummaries' | 'listRevisions'>
  readonly pages: Pick<PageService, 'findById' | 'findAny'>
  readonly access: PageAccessService
  readonly spaces: Pick<SpaceService, 'settingsAt' | 'list'>
  readonly search: Pick<SearchService, 'search'>
  readonly settings: SettingsRepository
  readonly authz: Pick<AuthzService, 'renewed'>
  readonly users: Pick<UserService, 'findById'>
  readonly resolver?: WebhookHostnameResolver
  readonly logger?: StructuredLogger
  readonly now?: () => number
}

interface Sources {
  /** Every page whose text went into the request, also through earlier turns. */
  readonly used: readonly string[]
  readonly cited?: ReadonlyArray<{ readonly n: number; readonly pageId: string; readonly revisionId: string | null }>
}

interface Turn {
  readonly question: string
  readonly answer: string
  readonly sources: Sources
}

const sourcesOf = (record: AiMessageRecord): Sources | null => {
  try {
    const parsed = JSON.parse(record.sources) as Sources
    return Array.isArray(parsed.used) ? parsed : null
  } catch {
    return null
  }
}

/** Words of a question to look for. Japanese is cut where the script changes. */
const TERM = /[\p{Script=Han}]{2,}|[\p{Script=Katakana}ー]{2,}|[\p{Script=Latin}\p{N}_]{3,}|[\p{Script=Hangul}]{2,}/gu
const STOP_WORDS = new Set('the and for how what why when where which who does can could should would with from this that these those are was were will you your our about into there their have has had not any all'.split(' '))

const termsOf = (question: string): string[] => {
  const terms = [...new Set((question.toLocaleLowerCase().match(TERM) ?? []).filter((term) => !STOP_WORDS.has(term)))]
  return (terms.length ? terms : [question.trim()]).sort((a, b) => b.length - a.length).slice(0, 8)
}

/** Reciprocal rank fusion: a page near the top of several lists beats one at the top of a single list. */
const fuse = (rankings: ReadonlyArray<readonly string[]>): string[] => {
  const scores = new Map<string, number>()
  for (const ranking of rankings) {
    ranking.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + rank)))
  }
  return [...scores].sort(([, a], [, b]) => b - a).map(([id]) => id)
}

const inScope = (path: string, { spaceKey, pathPrefix }: AiScope): boolean => {
  if (spaceKey && spaceKeyOf(path) !== normalizePath(spaceKey)) return false
  const prefix = normalizePath(pathPrefix ?? '')
  return !prefix || path === prefix || path.startsWith(`${prefix}/`)
}

const plain = createRenderer()
// Only headings and words are read with it, and colouring one long line of code can take seconds.
plain.markdown.set({ highlight: () => '' })

/** Pairs of letters, which find shared words also where words are not spaced. */
const pairsOf = (text: string): Set<string> => {
  const found = new Set<string>()
  for (const word of text.toLocaleLowerCase().match(/[\p{L}\p{N}ー]+/gu) ?? []) {
    for (let index = 0; index + 1 < word.length; index += 1) found.add(word.slice(index, index + 2))
  }
  return found
}

interface Quote {
  /** The sentence of the passage that shares most with what is wanted, and what follows it. */
  readonly excerpt: string
  /** The line of the Markdown that it begins on. */
  readonly line: string
}

const ESCAPED: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' }

/**
 * A line by itself as words. A row of a table is not read as one without the rest of it. What
 * the renderer escaped for HTML is undone, since an excerpt is shown as text.
 */
const wordsInLine = (line: string): string => plain.toPlainText(/^\s*\|/.test(line)
  ? line.replace(/:?-{3,}:?/g, '').replace(/\|/g, ' ')
  : line).replace(/&(?:amp|lt|gt|quot);/g, (escaped) => ESCAPED[escaped]!)

const quoteOf = (passage: string, wanted: string): Quote => {
  const sentences = passage.split('\n').flatMap((line) => wordsInLine(line).split(/(?<=[。！？!?])|(?<=\.)\s+/)
    .map((sentence) => ({ line, text: sentence.replace(/\s+/g, ' ').trim() }))
    .filter(({ text }) => text))
  const pairs = [...pairsOf(wanted)]
  let best = 0
  let most = 0
  for (const [index, { text }] of sentences.entries()) {
    const lower = text.toLocaleLowerCase()
    const shared = pairs.filter((pair) => lower.includes(pair)).length
    if (shared > most) [best, most] = [index, shared]
  }
  const rest = sentences.slice(best).map(({ text }) => text).join(' ')
  const excerpt = rest.slice(0, EXCERPT_CHARS).trim()
  return {
    excerpt: `${best > 0 ? '…' : ''}${excerpt}${rest.length > EXCERPT_CHARS ? '…' : ''}`,
    line: sentences[best]?.line ?? '',
  }
}

/** What the answer said where it named a source, which is what to show of that source. */
const saidOf = (answer: string, n: number): string =>
  answer.split('\n').filter((line) => line.includes(`[${n}]`)).join(' ')

/** The id of the heading above the quoted line, to open the page there. */
const anchorOf = (content: string, { line }: Quote): string => {
  const at = line ? content.indexOf(line) : -1
  if (at < 0) return ''
  const above = plain.renderMarkdown(content.slice(0, at + line.length)).html
  return [...above.matchAll(/<h[1-3][^>]*\sid="([^"]*)"/g)].at(-1)?.[1] ?? ''
}

/** Numbers the cited documents from 1 in the order in which the answer names them. */
const renumbered = (answer: string, documents: number): { readonly text: string; readonly from: readonly number[] } => {
  const from: number[] = []
  const text = answer.replace(/\[(\d{1,3})\]/g, (marker, digits: string) => {
    const n = Number(digits)
    // A number that names no document is not a citation; it stays as it was written.
    if (n < 1 || n > documents) return marker
    if (!from.includes(n)) from.push(n)
    return `[${from.indexOf(n) + 1}]`
  })
  return { text, from }
}

export const createAiService = ({
  env, repository, pageReads, pages, access, spaces, search, settings, authz, users, resolver, logger, now = Date.now,
}: AiServiceOptions): AiService => {
  const transport = createAiTransport({ localOnly: env?.localOnly ?? false, resolver })
  const limits = env ? createAiLimits(env, repository, now) : null

  const isSiteEnabled = async (): Promise<boolean> =>
    (await settings.list()).some(({ key, value }) => key === AI_SITE_SETTING && value === 'true')

  const indexer: AiIndexer | null = env?.embedding && limits
    ? createAiIndexer({ env, transport, repository, pageReads, pages, spaces, limits, isSiteEnabled, logger, now })
    : null

  const active = async (): Promise<Result<AiEnv, AppError>> =>
    env && await isSiteEnabled() ? ok(env) : err(conflict('AI features are not turned on for this site'))

  /** AI spends the operator's money, so only a signed-in person may ask for it. */
  const signedIn = (principal: Principal | null): Result<Principal, AppError> => {
    if (!principal) return err(unauthorized())
    if (principal.id.startsWith('api-key:') || principal.limitedTo) return err(forbidden('AI features need a signed-in session, not an API key'))
    return ok(principal)
  }

  /**
   * The person with the rights of now. Null once they can no longer sign in, or
   * the session that asked was ended while the model was at work.
   */
  const renewed = async (principal: Principal & { readonly sessionAt?: number }): Promise<Principal | null> => {
    const user = await users.findById(principal.id)
    if (!isUserActive(user)) return null
    if (principal.sessionAt !== undefined && user.tokenInvalidBefore > principal.sessionAt) return null
    return authz.renewed(principal, user)
  }

  /** Where text sent to an endpoint ends up. */
  const locate = async (endpoint: AiEndpoint): Promise<{ target: AiTarget; locality: AiLocality }> => {
    const target = await transport.locate(endpoint.baseUrl)
    return { target, locality: endsUp(env!, endpoint, target.locality) }
  }

  const mayReceive = async (path: string, locality: AiLocality): Promise<boolean> =>
    spaceAllowsAi((await spaces.settingsAt(path)).aiPolicy, locality)

  /** The pages whose text may go to a provider there. */
  const allowedBySpace = async (candidates: readonly PageListingRecord[], locality: AiLocality): Promise<PageListingRecord[]> => {
    const bySpace = new Map<string, boolean>()
    const out: PageListingRecord[] = []
    for (const page of candidates) {
      const key = spaceKeyOf(page.path)
      let allowed = bySpace.get(key)
      if (allowed === undefined) bySpace.set(key, allowed = await mayReceive(page.path, locality))
      if (allowed) out.push(page)
    }
    return out
  }

  /** The active pages in the scope that the person may read. Personal spaces are never used. */
  const readablePages = async (principal: Principal, scope: AiScope): Promise<PageListingRecord[]> =>
    access.visible(principal, (await pageReads.listActiveSummaries())
      .filter((page) => !isPersonalPath(page.path) && inScope(page.path, scope)))

  /** The page as it is now, or null when it may not be shown, or not sent to `locality`. */
  const readable = async (principal: Principal, pageId: string, locality?: AiLocality): Promise<PageRecord | null> => {
    const page = await pages.findById(pageId)
    if (!page || page.lifecycle !== 'active' || !await access.canSee(principal, page)) return null
    if (locality && (isPersonalPath(page.path) || !await mayReceive(page.path, locality))) return null
    return page
  }

  const allReadable = async (principal: Principal, pageIds: readonly string[], locality?: AiLocality): Promise<boolean> => {
    for (const pageId of pageIds) {
      if (!await readable(principal, pageId, locality)) return false
    }
    return true
  }

  /**
   * Pages by the words of the question. What pages say and what they hold as rows of Bases are ranked
   * apart, so that many rows with a matching value do not push out the pages that say it.
   */
  const byWords = async (reader: Principal, question: string, candidates: readonly PageListingRecord[]): Promise<string[]> => {
    if (!candidates.length) return []
    const byPath = new Map(candidates.map((page) => [page.path, page.id]))
    const paths = [...byPath.keys()]
    const rankings = []
    for (const term of termsOf(question)) {
      const among = {
        reader,
        readablePaths: paths,
        canRead: (path: string) => byPath.has(path),
        // Comments are not sent, so they do not choose what is either.
        commentsHiddenAt: paths,
        attachments: false,
      }
      const [said, held] = await Promise.all([
        search.search(term, { limit: 10, type: 'page', values: false }, among),
        search.search(term, { limit: 30, type: 'page' }, among),
      ])
      for (const hits of [said.hits, held.hits.filter(({ kind }) => kind === 'property').slice(0, 10)]) {
        rankings.push(hits.flatMap(({ path }) => byPath.get(path) ?? []))
      }
    }
    return fuse(rankings)
  }

  /** Pages by how close their closest part is, and the hash of that part. */
  const byMeaning = async (query: Int8Array, candidates: readonly PageListingRecord[]): Promise<Map<string, string>> => {
    const model = `${env!.embedding!.kind}:${env!.embedding!.model}`
    const scored: Array<{ pageId: string; score: number; hash: string }> = []
    for (let start = 0; start < candidates.length; start += 200) {
      const entries = await repository.indexEntries(candidates.slice(start, start + 200).map(({ id }) => id))
      for (const entry of entries) {
        if (entry.model !== model) continue
        let best: { score: number; hash: string } | null = null
        for (const { h, v } of storedParts(entry.chunks)) {
          const score = similarity(query, unpackVector(v))
          if (!best || score > best.score) best = { score, hash: h }
        }
        if (best) scored.push({ pageId: entry.pageId, ...best })
      }
    }
    return new Map(scored.sort((a, b) => b.score - a.score).slice(0, HITS).map(({ pageId, hash }) => [pageId, hash]))
  }

  /** Compares the question by meaning. Null without an index or when the provider fails. */
  const meaningOf = async (
    question: string, candidates: readonly PageListingRecord[], signal: AbortSignal,
  ): Promise<Map<string, string> | null> => {
    const endpoint = env!.embedding
    if (!endpoint) return null
    try {
      const { target, locality } = await locate(endpoint)
      const sendable = await allowedBySpace(candidates, locality)
      if (!sendable.length) return null
      const { vectors } = await AI_PROTOCOLS[endpoint.kind].embed(
        (path, headers, body) => transport.post(target, path, { headers, body, signal }), endpoint, [question],
      )
      return await byMeaning(unpackVector(packVector(vectors[0]!)), sendable)
    } catch (error) {
      if (!(error instanceof AiError) || error.code === 'cancelled') throw error
      logger?.warn({ type: 'ai', action: 'embedding_failed', error: error.message })
      return null
    }
  }

  /** The part of the page to show or send: the closest in meaning, else the one with most of the words. */
  const passageOf = (page: PageRecord, question: string, hash: string | undefined, maxChars: number): string => {
    const parts = partsOf(page.content)
    let chosen = hash ? parts.findIndex((part) => hashOf(embeddingText(page.title, part)) === hash) : -1
    if (chosen < 0) {
      const terms = termsOf(question)
      const counts = parts.map((part) => {
        const text = part.toLocaleLowerCase()
        return terms.filter((term) => text.includes(term)).length
      })
      chosen = Math.max(0, counts.indexOf(Math.max(0, ...counts)))
    }
    const passage = parts.slice(chosen, chosen + 2).join('\n\n')
    return (passage.length > maxChars ? parts[chosen] ?? '' : passage).slice(0, maxChars)
  }

  const generate = async (
    target: AiTarget, request: Omit<GenerateRequest, 'maxOutputTokens'>, signal: AbortSignal,
  ) => {
    const result = await AI_PROTOCOLS[env!.chat.kind].generate(
      (path, headers, body) => transport.post(target, path, { headers, body, signal }),
      env!.chat,
      { ...request, maxOutputTokens: env!.maxOutputTokens },
    )
    return result.text.length > MAX_ANSWER_CHARS
      ? { ...result, text: result.text.slice(0, MAX_ANSWER_CHARS), truncated: true }
      : result
  }

  const deadline = (signal: AbortSignal): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(env!.timeoutMs)])

  /** Runs work that was counted against the limits, and records how it ended. */
  const spending = async <T>(spend: AiSpend, work: () => Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (error) {
      await spend.finish(error instanceof AiError && error.code === 'cancelled' ? 'cancelled' : 'error')
      throw error
    } finally {
      // Nothing was asked for, or it ended without saying: count it as done.
      await spend.finish('ok')
    }
  }

  const ownConversation = async (userId: string, id: string) => {
    const conversation = await repository.findConversation(id)
    return conversation?.userId === userId ? conversation : null
  }

  const turnsOf = (messages: readonly AiMessageRecord[]): Turn[] => messages.flatMap((message, position) => {
    const next = messages[position + 1]
    const sources = next && sourcesOf(next)
    return message.role === 'user' && next?.role === 'assistant' && next.content && sources
      ? [{ question: message.content, answer: next.content, sources }]
      : []
  })

  /** Earlier turns that may be sent again: all their pages can still be read and sent. */
  const sendableTurns = async (principal: Principal, conversationId: string, locality: AiLocality, maxChars: number): Promise<Turn[]> => {
    const turns: Turn[] = []
    let size = 0
    for (const turn of turnsOf(await repository.listMessages(conversationId)).reverse()) {
      size += turn.question.length + turn.answer.length
      if (turns.length >= HISTORY_PAIRS || size > maxChars) break
      if (await allReadable(principal, turn.sources.used, locality)) turns.unshift(turn)
    }
    return turns
  }

  const revisionOf = async (page: PageRecord): Promise<string | null> => {
    const revisions = [...await pageReads.listRevisions(page.id)].sort((a, b) => b.createdAt - a.createdAt)
    return (revisions.find((revision) => revision.content === page.content) ?? revisions[0])?.id ?? null
  }

  const describe = async (endpoint: AiEndpoint): Promise<AiProviderDescription & { reachable: boolean }> => {
    const found = await locate(endpoint).catch(() => null)
    const locality = found?.locality ?? 'cloud'
    return {
      kind: endpoint.kind,
      model: endpoint.model,
      locality,
      // An address on this network that passes text on does not say to whom.
      host: locality === 'cloud' && found?.target.locality !== 'local' ? new URL(endpoint.baseUrl).host : null,
      reachable: Boolean(found),
    }
  }

  const described = async (endpoint: AiEndpoint): Promise<AiProviderDescription> => {
    const { reachable: _, ...description } = await describe(endpoint)
    return description
  }

  const sweep = async (): Promise<void> => {
    const retention = env?.retentionDays ?? DEFAULT_RETENTION_DAYS
    await repository.deleteConversationsBefore(now() - retention * DAY_MS)
    await repository.deleteUsageBefore(now() - USAGE_DAYS * DAY_MS)
    // Text made from a page that was deleted for good goes with it.
    const exists = new Map<string, boolean>()
    let after = ''
    for (;;) {
      const answers = await repository.listAnswers(after, 200)
      for (const answer of answers) {
        for (const pageId of sourcesOf(answer)?.used ?? []) {
          let found = exists.get(pageId)
          if (found === undefined) exists.set(pageId, found = Boolean(await pages.findById(pageId)))
          if (!found) {
            await repository.eraseMessage(answer.id)
            break
          }
        }
      }
      if (answers.length < 200) return
      after = answers.at(-1)!.id
    }
  }

  return {
    async status(principal, path) {
      const unavailable = (reason: AiStatus['reason']): AiStatus => ({
        available: false, reason, provider: null, embedding: null, retentionDays: 0, maxInputChars: 0, allowedHere: null,
        spaces: [], excludedSpaces: [],
      })
      if (!env) return unavailable('not_configured')
      if (!signedIn(principal).ok) return unavailable('sign_in')
      if (!await isSiteEnabled()) return unavailable('disabled')
      const provider = await described(env.chat)
      // Only somebody who may write there learns what its space allows.
      const here = path === undefined ? null : normalizePath(path)
      const writes = Boolean(here) && (can(principal!, 'page:update', { path: here! }) || can(principal!, 'page:create', { path: here! }))
      const allowed = []
      const excluded = []
      for (const space of await spaces.list(principal)) {
        const named = { key: space.key, name: space.name }
        if (space.type !== 'personal' && spaceAllowsAi(space.aiPolicy, provider.locality)) allowed.push(named)
        else excluded.push(named)
      }
      return {
        available: true,
        reason: null,
        spaces: allowed,
        excludedSpaces: excluded,
        provider,
        embedding: env.embedding ? await described(env.embedding) : null,
        retentionDays: env.retentionDays,
        maxInputChars: env.maxInputChars,
        allowedHere: here === null ? null : writes && !isPersonalPath(here) && await mayReceive(here, provider.locality),
      }
    },

    async assist(principal, { action, path, text, instruction = '', language = '' }, signal) {
      const who = signedIn(principal)
      if (!who.ok) return who
      const on = await active()
      if (!on.ok) return on
      const config = on.value
      if (!AI_ASSIST_ACTIONS.includes(action)) return err(validationError('Unknown action', 'action'))
      const request = instruction.trim()
      const target = language.trim()
      if (request.length > AI_INSTRUCTION_MAX_CHARS) return err(validationError('The instruction is too long', 'instruction'))
      if (action === 'custom' && !request) return err(validationError('Say what to do', 'instruction'))
      if (action === 'translate' && !/^[\p{L}\p{M} ()-]+$/u.test(target)) return err(validationError('Say which language to translate into', 'language'))
      if (target.length > AI_LANGUAGE_MAX_CHARS) return err(validationError('The language is too long', 'language'))
      if (!text.trim() && action !== 'custom') return err(validationError('There is no text to work on', 'text'))
      if (text.length > config.maxInputChars) return err(validationError(`The text is longer than ${config.maxInputChars} characters; select a part of it`, 'text'))
      const canonical = normalizePath(path)
      if (!canonical) return err(validationError('A page path is required', 'path'))

      /** Whether the person may write this page. */
      const mayWrite = async (writer: Principal): Promise<boolean> => {
        const page = await pages.findAny(canonical)
        if (!page) return can(writer, 'page:create', { path: canonical })
        return page.lifecycle === 'active' && await access.canSee(writer, page) && can(writer, 'page:update', { path: page.path })
      }
      if (!await mayWrite(who.value)) return err(forbidden('You cannot edit this page'))
      const found = await locate(config.chat)
      const spaceRefuses = conflict('This space does not let its text go to this AI provider')
      if (isPersonalPath(canonical) || !await mayReceive(canonical, found.locality)) return err(spaceRefuses)

      const spend = await limits!.begin(who.value.id, 'assist', config.chat.kind, config.chat.model)
      if (!spend.ok) return spend
      return spending(spend.value, async (): Promise<Result<AiAssistResult, AppError>> => {
        const result = await generate(found.target, {
          system: ASSIST_SYSTEM,
          messages: [{ role: 'user', content: assistMessage({ action, text, instruction: request, language: target }) }],
        }, deadline(signal))
        await spend.value.finish('ok', result)
        const fresh = await renewed(who.value)
        if (!fresh || !await mayWrite(fresh) || !await mayReceive(canonical, found.locality) || !await isSiteEnabled()) {
          return err(conflict('Access to the page changed while the text was written, so it was discarded'))
        }
        const wrapped = /^```(?:markdown|md)\n([\s\S]*?)\n```$/.exec(result.text.trim())
        const written = wrapped && !text.trimStart().startsWith('```') ? wrapped[1]! : result.text.trim()
        const confined = confineAiMarkdown(written, `${text}\n\n${request}`)
        return ok({ text: confined.markdown, removed: confined.removed, truncated: result.truncated })
      })
    },

    async ask(principal, { question, conversationId, spaceKey, pathPrefix }, signal) {
      const who = signedIn(principal)
      if (!who.ok) return who
      const on = await active()
      if (!on.ok) return on
      const config = on.value
      const asked = question.trim()
      if (!asked || asked.length > AI_QUESTION_MAX_CHARS) {
        return err(validationError(`Ask a question of at most ${AI_QUESTION_MAX_CHARS} characters`, 'question'))
      }
      const conversation = conversationId ? await ownConversation(who.value.id, conversationId) : null
      if (conversationId && !conversation) return err(notFound('No such conversation'))
      const found = await locate(config.chat)

      const spend = await limits!.begin(who.value.id, 'ask', config.chat.kind, config.chat.model)
      if (!spend.ok) return spend
      return spending(spend.value, async (): Promise<Result<AiAnswer, AppError>> => {
        const ends = deadline(signal)
        const history = conversation
          ? await sendableTurns(who.value, conversation.id, found.locality, Math.floor(config.maxInputChars / 3))
          : []
        // Only what may be sent is searched at all.
        const candidates = await allowedBySpace(await readablePages(who.value, { spaceKey, pathPrefix }), found.locality)
        const meaning = await meaningOf(asked, candidates, ends)
        const candidateIds = new Set(candidates.map(({ id }) => id))
        const before = history.at(-1)?.sources.cited?.map(({ pageId }) => pageId).filter((id) => candidateIds.has(id)) ?? []
        // More than are sent, because a page without text, as a row of a Base often is, gives its place to the next.
        const ranked = fuse([await byWords(who.value, asked, candidates), [...meaning?.keys() ?? []], before]).slice(0, DOCUMENTS * 4)

        const historyChars = history.reduce((sum, turn) => sum + turn.question.length + turn.answer.length, 0)
        const share = Math.max(0, Math.floor((config.maxInputChars - historyChars - asked.length) / Math.max(1, Math.min(ranked.length, DOCUMENTS))))
        const documents: Array<{ page: PageRecord; text: string }> = []
        for (const pageId of ranked) {
          if (documents.length === DOCUMENTS) break
          const page = await readable(who.value, pageId, found.locality)
          const text = page ? passageOf(page, asked, meaning?.get(pageId), Math.min(share, DOCUMENT_CHARS)) : ''
          if (page && text.trim()) documents.push({ page, text })
        }
        if (!documents.length) {
          return ok({ conversationId: conversation?.id ?? null, answer: null, citations: [], truncated: false })
        }

        const messages: AiMessage[] = [
          ...history.flatMap((turn): AiMessage[] => [
            { role: 'user', content: turn.question },
            // The numbers of an earlier answer name other documents than this request's.
            { role: 'assistant', content: turn.answer.replace(/ ?\[\d{1,3}\]/g, '') },
          ]),
          { role: 'user', content: askMessage(documents.map(({ page, text }, index) => ({ id: index + 1, title: page.title, text })), asked) },
        ]
        const result = await generate(found.target, { system: ASK_SYSTEM, messages }, ends)
        await spend.value.finish('ok', result)

        const used = [...new Set([...documents.map(({ page }) => page.id), ...history.flatMap((turn) => turn.sources.used)])]
        const fresh = await renewed(who.value)
        if (!fresh || !await allReadable(fresh, used, found.locality) || !await isSiteEnabled()) {
          return err(conflict('Access to a page changed while the answer was written, so it was discarded. Ask again.'))
        }

        const confined = confineAiMarkdown(result.text.trim(), [asked, ...documents.map(({ text }) => text)].join('\n\n')).markdown
        const { text: answer, from } = renumbered(confined, documents.length)
        const citations: AiCitation[] = []
        for (const [index, number] of from.entries()) {
          const { page, text } = documents[number - 1]!
          const quote = quoteOf(text, `${asked}\n${saidOf(answer, index + 1)}`)
          citations.push({
            n: index + 1,
            pageId: page.id,
            path: page.path,
            title: page.title,
            revisionId: await revisionOf(page),
            excerpt: quote.excerpt,
            anchor: anchorOf(page.content, quote),
            draft: !isPublished(page),
            changed: false,
          })
        }

        let keptAs: string | null = null
        if (config.retentionDays > 0) {
          const at = now()
          keptAs = conversation?.id ?? crypto.randomUUID()
          if (!conversation) {
            await repository.insertConversation({ id: keptAs, userId: who.value.id, title: asked.slice(0, 120), createdAt: at, updatedAt: at })
          }
          const position = conversation ? (await repository.listMessages(keptAs)).length : 0
          const sources: Sources = { used, cited: citations.map(({ n, pageId, revisionId }) => ({ n, pageId, revisionId })) }
          await repository.insertMessages([
            { id: crypto.randomUUID(), conversationId: keptAs, position, role: 'user', content: asked, sources: JSON.stringify({ used: [] }), createdAt: at },
            { id: crypto.randomUUID(), conversationId: keptAs, position: position + 1, role: 'assistant', content: answer, sources: JSON.stringify(sources), createdAt: at },
          ])
          await repository.touchConversation(keptAs, at)
        }
        return ok({ conversationId: keptAs, answer, citations, truncated: result.truncated })
      })
    },

    async search(principal, { q, spaceKey, pathPrefix }, signal) {
      const who = signedIn(principal)
      if (!who.ok) return who
      const on = await active()
      if (!on.ok) return on
      const config = on.value
      const asked = q.trim()
      if (!asked || asked.length > AI_QUESTION_MAX_CHARS) {
        return err(validationError(`Search for at most ${AI_QUESTION_MAX_CHARS} characters`, 'q'))
      }
      const candidates = await readablePages(who.value, { spaceKey, pathPrefix })
      let meaning: Map<string, string> | null = null
      if (config.embedding) {
        const spend = await limits!.begin(who.value.id, 'search', config.embedding.kind, config.embedding.model)
        if (!spend.ok) return spend
        meaning = await spending(spend.value, () => meaningOf(asked, candidates, deadline(signal)))
      }
      const words = await byWords(who.value, asked, candidates)
      const near = [...meaning?.keys() ?? []]
      const fresh = await renewed(who.value)
      if (!fresh) return err(unauthorized())
      const hits = []
      for (const pageId of fuse([words, near]).slice(0, HITS)) {
        const page = await readable(fresh, pageId)
        if (!page) continue
        const quote = quoteOf(passageOf(page, asked, meaning?.get(pageId), DOCUMENT_CHARS), asked)
        hits.push({
          path: page.path,
          title: page.title,
          snippet: quote.excerpt,
          anchor: anchorOf(page.content, quote),
          draft: !isPublished(page),
          match: words.includes(pageId) ? near.includes(pageId) ? 'both' as const : 'words' as const : 'meaning' as const,
        })
      }
      return ok({ byMeaning: meaning !== null, hits })
    },

    async conversations(principal) {
      const who = signedIn(principal)
      if (!who.ok) return who
      return ok((await repository.listConversations(who.value.id, CONVERSATIONS))
        .map(({ id, title, updatedAt }) => ({ id, title, updatedAt })))
    },

    async conversation(principal, id) {
      const who = signedIn(principal)
      if (!who.ok) return who
      const conversation = await ownConversation(who.value.id, id)
      if (!conversation) return err(notFound('No such conversation'))
      const messages: AiConversation['messages'][number][] = []
      const seen = new Map<string, PageRecord | null>()
      const look = async (pageId: string): Promise<PageRecord | null> => {
        let page = seen.get(pageId)
        if (page === undefined) seen.set(pageId, page = await readable(who.value, pageId))
        return page
      }
      let question = ''
      for (const record of await repository.listMessages(id)) {
        if (record.role === 'user') {
          question = record.content
          messages.push({ id: record.id, role: 'user', content: record.content, citations: [], withheld: false })
          continue
        }
        const sources = sourcesOf(record)
        let withheld = !sources || !record.content
        for (const pageId of sources?.used ?? []) withheld ||= !await look(pageId)
        const citations: AiCitation[] = []
        for (const { n, pageId, revisionId } of withheld ? [] : sources!.cited ?? []) {
          const page = (await look(pageId))!
          const cited = (await pageReads.listRevisions(page.id)).find((revision) => revision.id === revisionId)
          const changed = Boolean(cited) && cited!.content !== page.content
          const quote = changed ? null : quoteOf(passageOf(page, question, undefined, DOCUMENT_CHARS), `${question}\n${saidOf(record.content, n)}`)
          citations.push({
            n,
            pageId,
            path: page.path,
            title: page.title,
            revisionId,
            // What the page says now would pass for the words that were used; the version is linked instead.
            excerpt: quote?.excerpt ?? '',
            anchor: quote ? anchorOf(page.content, quote) : '',
            draft: !isPublished(page),
            changed,
          })
        }
        messages.push({ id: record.id, role: 'assistant', content: withheld ? '' : record.content, citations, withheld })
      }
      return ok({ id, title: conversation.title, updatedAt: conversation.updatedAt, messages })
    },

    async deleteConversation(principal, id) {
      const who = signedIn(principal)
      if (!who.ok) return who
      if (!await ownConversation(who.value.id, id)) return err(notFound('No such conversation'))
      await repository.deleteConversation(id)
      return ok(true)
    },

    async admin() {
      const view = async (endpoint: AiEndpoint): Promise<AiEndpointView> => ({ ...await describe(endpoint), baseUrl: endpoint.baseUrl })
      return {
        configured: Boolean(env),
        enabled: await isSiteEnabled(),
        provider: env ? await view(env.chat) : null,
        embedding: env?.embedding ? await view(env.embedding) : null,
        localOnly: env?.localOnly ?? false,
        retentionDays: env?.retentionDays ?? 0,
        limits: env ? {
          userDailyRequests: env.userDailyRequests,
          dailyRequests: env.dailyRequests,
          dailyIndexRequests: env.dailyIndexRequests,
          requestsPerMinute: env.requestsPerMinute,
          concurrency: env.concurrency,
          maxInputChars: env.maxInputChars,
          maxOutputTokens: env.maxOutputTokens,
          timeoutSeconds: env.timeoutMs / 1000,
        } : null,
        index: indexer ? await indexer.status() : null,
        requestsToday: await repository.countUsage(now() - DAY_MS, 'requests'),
        usage: await repository.usageTotals(now() - 30 * DAY_MS),
      }
    },

    async setEnabled(enabled) {
      if (enabled && !env) return err(conflict('No AI provider is configured'))
      await settings.upsertAll([{ key: AI_SITE_SETTING, value: String(enabled), updatedAt: now() }])
      if (!enabled) await repository.clearIndex()
      return ok(true)
    },

    async rebuildIndex() {
      if (!indexer || !await isSiteEnabled()) return err(conflict('There is no index to rebuild'))
      await repository.clearIndex()
      return ok(true)
    },

    async updateIndex() {
      await indexer?.run()
    },

    sweep,
  }
}
