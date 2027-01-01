/**
 * Tries the importer against a real Confluence: check and preview only, so the
 * source is only read and nothing is written to any wiki. Prints what passed
 * and what did not, and keeps a sanitised recording that a test can replay.
 * Addresses, credentials, titles and names are never printed.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WebhookFetcher, WebhookHostnameResolver } from '../../services/webhooks.ts'
import { defaultFetcher } from '../../services/webhooks/shared.ts'
import type { MigrationJobInput } from '../service.ts'
import type { MigrationItemView, MigrationJobDetails } from '../views.ts'
import { createThrowawayWiki, replaySite, type ThrowawayWiki } from './preview.ts'
import { createRecorder, createSanitiser, exchangesOf, fixtureText, mask, type Recorder } from './recording.ts'

type Env = Readonly<Record<string, string | undefined>>
type Kind = 'cloud' | 'datacenter' | 'xml' | 'html'

export interface VerifyOptions {
  readonly env: Env
  readonly print: (line: string) => void
  /** For tests; the network otherwise. */
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
}

export const USAGE = `Checks and previews an import of a Confluence, and reads it only.

A site:      CONFLUENCE_URL, CONFLUENCE_SPACES (keys, commas), CONFLUENCE_TOKEN
  Cloud:       CONFLUENCE_EMAIL (API token), or CONFLUENCE_CLOUD_ID (access token)
  Data Center: a personal access token, or CONFLUENCE_USERNAME with the password as the token
An export:   CONFLUENCE_EXPORT (the zip file), CONFLUENCE_KIND=xml or html

Optional:    CONFLUENCE_KIND=cloud or datacenter (told from the address otherwise)
             CONFLUENCE_BODY_FORMAT=atlas_doc_format   CONFLUENCE_ALLOW_UNTESTED=1
             CONFLUENCE_OUT (folder for the recording, ./confluence-verify)
             CONFLUENCE_REQUESTS_PER_SECOND (5)
             KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE=1 (a server in a private network or on localhost)`

const CANONICAL = { cloud: 'https://example.atlassian.net', datacenter: 'https://wiki.example.org/confluence' } as const
const ADAPTERS: Readonly<Record<Kind, string>> = {
  cloud: 'confluence-cloud', datacenter: 'confluence-datacenter', xml: 'confluence-xml', html: 'confluence-html',
}

interface Source {
  readonly kind: Kind
  readonly input: MigrationJobInput
  readonly file?: string
  /** Addresses that requests begin with. */
  readonly roots: readonly string[]
  readonly spaces: readonly string[]
  /** What must appear nowhere in what is written. */
  readonly secrets: readonly string[]
  readonly username: string
  readonly host: string
}

const sourceOf = (env: Env): Source | null => {
  const value = (name: string): string => env[`CONFLUENCE_${name}`]?.trim() ?? ''
  const kind = value('KIND')
  const file = value('EXPORT')
  if (file) {
    if (kind !== 'xml' && kind !== 'html') return null
    // An HTML export does not say who may read what; without `allPagesOpen` the preview would show nothing.
    const options: Record<string, boolean> = kind === 'xml' ? { history: true } : { allPagesOpen: true }
    return { kind, file, roots: [], spaces: [], secrets: [], username: '', host: '', input: { adapter: ADAPTERS[kind], options } }
  }
  const given = value('URL')
  const token = value('TOKEN')
  const spaces = value('SPACES').split(/[\s,]+/).filter(Boolean)
  if (!URL.canParse(given) || !token || !spaces.length) return null
  const url = new URL(given)
  const site = kind === 'cloud' || kind === 'datacenter' ? kind : url.hostname.endsWith('.atlassian.net') ? 'cloud' : 'datacenter'
  const trimmed = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  const baseUrl = site === 'cloud' ? trimmed.replace(/\/wiki$/, '') : trimmed
  const email = value('EMAIL')
  const cloudId = value('CLOUD_ID')
  const username = value('USERNAME')
  if (site === 'cloud' && !email && !cloudId) return null
  const options: Record<string, string | boolean> = {
    baseUrl,
    spaces: spaces.join(','),
    history: true,
    ...(site === 'cloud'
      ? {
          ...(cloudId ? { auth: 'bearer', cloudId } : { email }),
          ...(value('BODY_FORMAT') ? { bodyFormat: value('BODY_FORMAT') } : {}),
        }
      : {
          ...(username ? { auth: 'basic', username } : {}),
          ...(value('ALLOW_UNTESTED') ? { allowUntested: true } : {}),
        }),
  }
  return {
    kind: site,
    input: { adapter: ADAPTERS[site], options, secrets: { token } },
    roots: [baseUrl, ...(cloudId ? [`https://api.atlassian.com/ex/confluence/${cloudId}`] : [])],
    spaces,
    secrets: [token, email, cloudId],
    username,
    host: url.hostname,
  }
}

/** How many of each, most first. */
const tally = (values: readonly string[]): string => {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].sort(([a, m], [b, n]) => n - m || a.localeCompare(b, 'en')).map(([value, count]) => `${value} ${count}`).join(', ')
}

/** What two previews must agree on, without names: what became of everything and why. */
const shapeOf = (items: ReadonlyArray<{ result?: unknown; reason?: unknown; issues?: unknown }>): string =>
  tally(items.map(({ result, reason, issues }) => [result, reason, ...((issues as string[] | undefined) ?? [])].filter(Boolean).join(' ')))

const stringsOf = (value: unknown, found: { values: string[]; keys: string[] } = { values: [], keys: [] }) => {
  if (typeof value === 'string') found.values.push(value)
  else if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (!Array.isArray(value)) found.keys.push(key)
      stringsOf(entry, found)
    }
  }
  return found
}

/** As a word of its own, so that a user `admin` is not seen in `administer`. */
const asWord = (word: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_-])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'u')

/** Words of the source that are still in what would be written. */
export const leftIn = (written: unknown, originals: readonly string[], source: Pick<Source, 'secrets' | 'spaces' | 'username' | 'host'>): number => {
  const { values, keys } = stringsOf(written)
  // The made-up address may share a word with the real one, as `wiki` does.
  const all = values.join('\n').replaceAll(CANONICAL.cloud, '').replaceAll(CANONICAL.datacenter, '')
  const own = (text: string): boolean => /[\s@]|[^\x00-\x7f]/.test(text) && text.length >= 4 && mask(text) !== text
  const secrets = source.secrets.filter((secret) => secret.length >= 3 && all.includes(secret))
  if (source.username && asWord(source.username).test(all)) secrets.push(source.username)
  // A name without a dot is a word like any other, so it counts only as the host of an address.
  if (source.host.includes('.') ? all.includes(source.host) : source.host && all.includes(`//${source.host}`)) secrets.push(source.host)
  // A key of nothing but `A` or `1` cannot be told from masked text.
  const spaces = source.spaces.filter((space) => mask(space) !== space && asWord(space).test(all))
  const words = originals.filter((original) => (own(original) && (all.includes(original) || keys.includes(original)))
    || (original.length >= 8 && values.includes(original)))
  return secrets.length + spaces.length + words.length
}

/** Sanitises the recording, replays it and writes it when nothing of the owner is left in it. */
const keep = async (source: Source, recorder: Recorder, real: readonly MigrationItemView[], folder: string) => {
  const kind = source.kind as 'cloud' | 'datacenter'
  const sanitiser = createSanitiser({ roots: source.roots, canonical: CANONICAL[kind] })
  const exchanges = await exchangesOf(recorder.answers(), source.roots, sanitiser)
  const { history, bodyFormat, allowUntested } = source.input.options!
  const options: Record<string, string | boolean> = {
    baseUrl: CANONICAL[kind],
    spaces: source.spaces.map(sanitiser.name).join(','),
    history: history === true,
    ...(kind === 'cloud' ? { email: 'person@example.com' } : {}),
    ...(bodyFormat === undefined ? {} : { bodyFormat }),
    ...(allowUntested === undefined ? {} : { allowUntested }),
  }
  const adapter = source.input.adapter
  const provenance = `Recorded from a real site by scripts/verify-confluence.ts on ${new Date().toISOString().slice(0, 10)}, sanitised.`
  if (leftIn({ exchanges, options }, sanitiser.originals(), source)) return { left: true as const }
  const { preview, missing } = await replaySite({ adapter, options, exchanges })
  if (leftIn(preview, sanitiser.originals(), source)) return { left: true as const }
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${kind}-recorded.json`)
  writeFileSync(file, fixtureText({ provenance, adapter, options, exchanges, expected: preview }))
  const found = real.map(({ result, reason, issues }) => ({ result, reason, issues: issues.map(({ code }) => code) }))
  return { left: false as const, file, same: !missing.length && shapeOf(Object.values(preview.items)) === shapeOf(found) }
}

/** 0 when everything passed, 1 when something failed, 2 when the settings are not complete. */
export const verifyConfluence = async ({ env, print, fetcher = defaultFetcher, resolver }: VerifyOptions): Promise<number> => {
  const source = sourceOf(env)
  if (!source) {
    print(USAGE)
    return 2
  }
  const counts = { FAIL: 0, WARN: 0 }
  const say = (verdict: 'PASS' | 'WARN' | 'FAIL' | 'NOTE', what: string, detail = ''): void => {
    if (verdict === 'FAIL' || verdict === 'WARN') counts[verdict] += 1
    print(`${verdict}  ${what.padEnd(24)} ${detail}`.trimEnd())
  }
  const recorder = createRecorder(fetcher)
  let wiki: ThrowawayWiki | undefined

  // The message of an error that nobody foresaw may quote what the source sent.
  const why = ({ reason, message }: MigrationJobDetails): string => `${reason}${message && reason !== 'unexpected' ? ` — ${message}` : ''}`

  const stopped = (step: string, job: MigrationJobDetails): void => {
    say('FAIL', step, job.status === 'active' ? `${why(job)} Try again later.` : `${job.status}: ${why(job)}`)
  }

  const run = async (): Promise<void> => {
    wiki = await createThrowawayWiki({
      fetcher: recorder.fetcher,
      resolver,
      allowPrivate: Boolean(env.KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE),
      requestsPerSecond: Number(env.CONFLUENCE_REQUESTS_PER_SECOND) || 5,
      onWait: (job, waitMs) => say('NOTE', 'waiting', `${why(job)} Trying again in ${Math.ceil(waitMs / 1_000)} s.`),
    })
    if (source.file && !statSync(source.file, { throwIfNoEntry: false })?.isFile()) return say('FAIL', 'settings', 'there is no export file at CONFLUENCE_EXPORT')
    const file = source.file ? readFileSync(source.file) : undefined
    const created = await wiki.create({ ...source.input, target: { mapRestrictions: source.kind !== 'html' } }, file)
    if (!created.ok) return say('FAIL', 'settings', created.error.message)

    const checked = await wiki.check(created.value)
    if (checked.status !== 'waiting' || !checked.inventory) return stopped('check', checked)
    const { sourceVersion, pages, assets, findings } = checked.inventory
    say('PASS', 'check', `${sourceVersion}: ${pages} pages, ${assets} files`)
    for (const { severity, code, message } of findings) {
      // Only the messages about versions name nothing of the owner.
      const detail = code.startsWith('version-') ? `${code}: ${message}` : code
      say(severity === 'blocker' ? 'FAIL' : severity === 'warning' ? 'WARN' : 'NOTE', 'source says', detail)
    }
    if (findings.some(({ severity }) => severity === 'blocker')) return

    const prepared = await wiki.prepare(created.value)
    if (prepared.status !== 'waiting') return stopped('preview', prepared)
    const items = await wiki.items(created.value)
    say('PASS', 'preview', `${tally(items.map(({ result }) => result))}; nothing is applied`)

    const failed = items.filter(({ result }) => result === 'failed')
    if (failed.length) say('FAIL', 'every item read', `${failed.length} failed: ${tally(failed.map(({ reason }) => reason ?? 'unknown'))}`)
    else say('PASS', 'every item read', 'none failed')

    const { expectations } = await wiki.checks(created.value)
    for (const { of, expected, read } of expectations) {
      if ((of !== 'pages' && of !== 'files') || expected === null || read === null) continue
      say(read < expected ? 'FAIL' : 'PASS', `${of} listed and read`, `${read} of ${expected}`)
    }
    const codes = items.flatMap(({ issues }) => issues.filter(({ severity }) => severity !== 'info').map(({ code }) => code))
    if (codes.length) say('WARN', 'in part or not at all', tally(codes))
    const left = items.filter(({ result }) => result === 'leftOut')
    if (left.length) say('NOTE', 'left out', tally(left.map(({ reason }) => reason ?? 'unknown')))

    if (file) return say('NOTE', 'recording', 'not made of an export')
    if (recorder.refused()) say('FAIL', 'only read requests', `${recorder.reads()} GET, ${recorder.refused()} others refused`)
    else say('PASS', 'only read requests', `${recorder.reads()} GET, 0 others`)

    const kept = await keep(source, recorder, items, env.CONFLUENCE_OUT || 'confluence-verify')
    if (kept.left) return say('FAIL', 'sanitised recording', 'not written: words of the source were left in it; please report this')
    if (kept.same) say('PASS', 'sanitised recording', `replays the same: ${kept.file}`)
    else say('WARN', 'sanitised recording', `does not replay the same: ${kept.file}`)
  }

  print('Confluence check and preview. The source is only read, and nothing is imported.')
  // A large space takes long at a few requests a second.
  const progress = setInterval(() => say('NOTE', 'reading', `${recorder.reads()} requests so far`), 30_000)
  try {
    await run()
  } catch (error) {
    // Only the kind of the error: its message may carry an address or a name.
    say('FAIL', 'stopped', error instanceof Error ? error.name : 'unknown error')
  } finally {
    clearInterval(progress)
    wiki?.close()
  }
  print(`Result: ${counts.FAIL ? 'FAIL' : 'PASS'} (${counts.FAIL} failed, ${counts.WARN} warnings)`)
  return counts.FAIL ? 1 : 0
}
