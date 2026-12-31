/** The report of a job, item by item, for people (HTML), spreadsheets (CSV) and programs (JSON). */
import type { MigrationItemRecord, MigrationItemSummary, MigrationRepository } from '../repositories/migrations.ts'
import {
  CHECKS, inspectAll, type CheckCode, type CheckSeverity, type ExpectationKind, type ExpectationStatus, type ItemInspection,
  type MigrationChecks, type MigrationInspection,
} from './checks.ts'
import { referencesIn } from './references.ts'
import { parseJson, type StagedAsset, type StagedBase, type StagedPage } from './staged.ts'
import type { MigrationResult, MigrationTotals } from './summary.ts'
import { itemView, type MigrationItemView, type MigrationJobDetails } from './views.ts'

export type ReportFormat = 'json' | 'csv' | 'html'
export type ReportLanguage = 'en' | 'ja'
/** `items`: without the checks. `checks`: only them. */
export type ReportSection = 'all' | 'items' | 'checks'

export interface ReportOptions {
  readonly format: ReportFormat
  readonly language: ReportLanguage
  readonly section: ReportSection
}

const REPORT_VERSION = 1

type Rows = Pick<MigrationRepository, 'listItems'>
type Items = AsyncGenerator<{ item: MigrationItemSummary; found: ItemInspection }>

async function* itemsOf(jobs: Rows, jobId: string, inspection: MigrationInspection): Items {
  for await (const batch of inspectAll(jobs, jobId, inspection)) yield* batch
}

const pageOf = (item: MigrationItemSummary, record: MigrationItemRecord | null): StagedPage | null =>
  (item.kind === 'page' && record?.data ? parseJson<StagedPage>(record.data) : null)

/**
 * Where a page stood in its source: the page above it and its place among its
 * siblings. Empty once the staged content of an old job is removed.
 */
const placeOf = (item: MigrationItemSummary, record: MigrationItemRecord | null): { sourceParentId?: string | number; order?: number } => {
  const data = pageOf(item, record)
  if (!data) return {}
  const { navOrder, metadata, parent } = data
  const sourceParentId = metadata?.parentId ?? parent?.externalId
  return {
    ...(typeof sourceParentId === 'string' || typeof sourceParentId === 'number' ? { sourceParentId } : {}),
    ...(navOrder === undefined || navOrder === null ? {} : { order: navOrder }),
  }
}

/**
 * What a database was in the source and what it became, to check one against the other. `targetId` is null
 * for what was left out. Empty once the staged content of an old job is removed.
 */
const databaseOf = (item: MigrationItemSummary, record: MigrationItemRecord | null): { database?: object } => {
  if (item.kind !== 'base' || !record?.data) return {}
  const { properties = [], views = [], opaque = [], rows, templates, imported } = parseJson<StagedBase>(record.data)
  return {
    database: {
      sourceRows: rows ?? null,
      rows: imported?.rows ?? null,
      properties: properties.map(({ key, name, type }) => ({ sourceKey: key, name, type, targetId: imported?.properties[key] || null })),
      views: views.map(({ key, name, type }) => ({ sourceKey: key, name, type, targetId: imported?.views[key] ?? null })),
      // Kinds of properties and views that this wiki does not have, as the source describes them.
      opaque,
      ...(templates ? { templates } : {}),
    },
  }
}

/** What a page links to in the source, and the SHA-256 of a file as it was read. */
const contentOf = (item: MigrationItemSummary, record: MigrationItemRecord | null): { links?: unknown[]; sha256?: string } => {
  const page = pageOf(item, record)
  if (page && typeof page.content === 'string') {
    const links = new Map(referencesIn(`${page.content}\n${page.coverUrl ?? ''}`)
      .map(({ kind, externalId }) => [`${kind}:${externalId}`, { kind, externalId }]))
    return links.size ? { links: [...links.values()] } : {}
  }
  const sha256 = item.kind === 'asset' && record?.data ? parseJson<StagedAsset>(record.data).metadata?.sha256 : undefined
  return typeof sha256 === 'string' ? { sha256 } : {}
}

const remarksOf = ({ message, reason, issues }: MigrationItemView): string[] => [
  ...(message ?? reason ? [message ?? reason ?? ''] : []),
  ...issues.map(({ message: text, position }) => (position && !text.includes(position) ? `${text} (${position})` : text)),
]

const finishedChecks = async (jobs: Rows, jobId: string, inspection: MigrationInspection): Promise<MigrationChecks> => {
  for await (const _batch of inspectAll(jobs, jobId, inspection)) { /* only looked at */ }
  return await inspection.finish()
}

async function* jsonParts(jobs: Rows, job: MigrationJobDetails, inspection: MigrationInspection, section: ReportSection): AsyncGenerator<string> {
  if (section === 'checks') {
    yield `{"reportVersion":${REPORT_VERSION},"checks":`
    // White space, so that the answer of a large job is seen to be alive.
    for await (const _batch of inspectAll(jobs, job.id, inspection)) yield ' '
    yield `${JSON.stringify(await inspection.finish())}}\n`
    return
  }
  const { actions: _actions, partSize: _partSize, ...details } = job
  yield `{"reportVersion":${REPORT_VERSION},"job":${JSON.stringify(details)},"items":[`
  let separator = ''
  for await (const { item, found } of itemsOf(jobs, job.id, inspection)) {
    const row = {
      ...itemView(item), ...placeOf(item, found.record), ...contentOf(item, found.record),
      ...databaseOf(item, found.record), targetId: item.targetId, sourceHash: item.sourceHash, severity: found.severity, checks: found.codes,
    }
    yield `${separator}\n${JSON.stringify(row)}`
    separator = ','
  }
  yield section === 'items' ? '\n]}\n' : `\n],"checks":${JSON.stringify(await inspection.finish())}}\n`
}

/** Spreadsheets run a cell that starts like a formula, and the text comes from outside. */
const cell = (value: string | number): string => {
  const text = String(value)
  return `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
}
const line = (values: ReadonlyArray<string | number>): string => `${values.map(cell).join(',')}\r\n`

/** What a finding is about, in the language of the report where there is a text for it. */
const findingText = ({ code, message }: MigrationChecks['findings'][number], language: ReportLanguage): string =>
  (Object.hasOwn(CHECKS, code) ? CHECKS[code as CheckCode][language === 'ja' ? 2 : 1] : message)

async function* csvParts(jobs: Rows, job: MigrationJobDetails, inspection: MigrationInspection, options: ReportOptions): AsyncGenerator<string> {
  const { language, section } = options
  if (section === 'checks') {
    yield `\uFEFF${line(['row', 'code', 'severity', 'count', 'expected', 'read', 'present', 'status', 'text', 'examples'])}`
    const checks = await finishedChecks(jobs, job.id, inspection)
    yield line(['verdict', checks.verdict, '', '', '', '', '', checks.stage, '', ''])
    for (const { of, expected, read, present, status } of checks.expectations) {
      yield line(['expected', of, '', '', expected ?? '', read ?? '', present ?? '', status, '', ''])
    }
    for (const { type, read, present } of checks.types) yield line(['type', type, '', '', '', read, present, '', '', ''])
    for (const finding of checks.findings) {
      const { code, severity, count, examples } = finding
      yield line([
        'finding', code, severity, count, '', '', '', '', findingText(finding, language), examples.map(({ title, path }) => path ?? title).join('\n'),
      ])
    }
    return
  }
  yield `\uFEFF${line([
    'kind', 'title', 'path', 'source_id', 'source_url', 'result', 'reason', 'fidelity', 'bytes', 'remarks', 'target_id', 'source_parent_id', 'order',
    'source_hash', 'severity', 'checks', 'sha256',
  ])}`
  for await (const { item, found } of itemsOf(jobs, job.id, inspection)) {
    const view = itemView(item)
    const { sourceParentId = '', order = '' } = placeOf(item, found.record)
    yield line([
      view.kind, view.title, view.path ?? '', view.externalId, view.url ?? '', view.result, view.reason ?? '', view.fidelity, view.size,
      remarksOf(view).join('\n'), item.targetId, sourceParentId, order, item.sourceHash, found.severity ?? '', found.codes.join(' '),
      contentOf(item, found.record).sha256 ?? '',
    ])
  }
}

type Label = MigrationResult | CheckSeverity | ExpectationKind | ExpectationStatus | 'unsupported' | 'lossy' | 'total' | 'files' | 'report' | 'plan'
  | 'source' | 'hash' | 'title' | 'path' | 'result' | 'remarks' | 'items' | 'complete' | 'partial' | 'onlyLossy' | 'summary' | 'finished'
  | 'checks' | 'seeChecks' | 'blocked' | 'warnings' | 'clear' | 'counted' | 'expected' | 'read' | 'present' | 'planned' | 'state' | 'severity'
  | 'check' | 'count' | 'examples' | 'visible' | 'kind' | 'unconnected'

const LABELS: Record<ReportLanguage, Record<Label, string>> = {
  en: {
    report: 'Import report', plan: 'Import plan. Nothing has been written yet.', source: 'Source', hash: 'SHA-256 of the source', finished: 'Finished',
    summary: 'Summary', items: 'Items', pages: 'Pages', files: 'Files', databases: 'Databases', total: 'Read from the source', title: 'Title', path: 'Path', result: 'Result', remarks: 'Remarks',
    created: 'New', updated: 'Updated', unchanged: 'Unchanged', conflicts: 'Conflict, left alone', leftOut: 'Left out', failed: 'Failed',
    open: 'Not done yet', withdrawn: 'Taken back', kept: 'Kept by the rollback', lossy: 'Of these simplified', unsupported: 'Not supported',
    complete: 'Everything that was read from the source was imported.',
    onlyLossy: 'Everything that was read from the source was imported, but some content was simplified or is not supported.',
    partial: 'Some of it was not imported or not taken back.',
    checks: 'Checks before a cut-over', seeChecks: 'See the checks before a cut-over, at the end of this report.',
    blocker: 'Stops the release', warning: 'Look at it', info: 'Note',
    blocked: 'Something stops the release.', warnings: 'Nothing stops the release, but some things are to be looked at.',
    clear: 'The checks found nothing.', kind: 'Kind of content',
    visible: 'The numbers of the source are what the export holds, or what the account that read it can see.',
    counted: 'What', expected: 'In the source', read: 'Read', present: 'In the wiki', planned: 'Will be in the wiki', state: 'State',
    severity: 'Severity', check: 'Check', count: 'How many', examples: 'Examples',
    bytes: 'Bytes of files', comments: 'Comments', versions: 'Earlier versions', restrictions: 'Restricted pages',
    people: 'People, connected to an account', groups: 'Groups, connected to a group',
    matched: 'Matched', short: 'Fewer', unknown: 'Unknown', 'not-imported': 'Not imported', unconnected: 'Not connected',
  },
  ja: {
    report: 'インポートの報告', plan: 'インポートの計画です。まだ何も書き込んでいません。', source: 'インポート元', hash: 'インポート元のSHA-256', finished: '終了',
    summary: '集計', items: '項目', pages: 'ページ', files: 'ファイル', databases: 'データベース', total: 'インポート元から読み込んだ件数', title: 'タイトル', path: 'パス', result: '結果', remarks: '備考',
    created: '新規', updated: '更新', unchanged: '変更なし', conflicts: '競合のため変更しない', leftOut: '対象外', failed: '失敗',
    open: '未処理', withdrawn: '取り消し済み', kept: '取り消さずに残した', lossy: '一部を簡略化', unsupported: '未対応',
    complete: 'インポート元から読み込んだものは、すべてインポートしました。',
    onlyLossy: 'インポート元から読み込んだものはすべてインポートしましたが、簡略化した内容や未対応の内容があります。',
    partial: 'インポートできなかったもの、または取り消せなかったものがあります。',
    checks: '切り替え前の確認', seeChecks: '切り替え前の確認は、この報告の最後にあります。',
    blocker: '公開を止める', warning: '確認が必要', info: '参考',
    blocked: '公開を止める問題があります。', warnings: '公開を止める問題はありませんが、確認が必要な点があります。',
    clear: '確認で問題は見つかりませんでした。', kind: 'コンテンツの種類',
    visible: 'インポート元の件数は、書き出しに入っている数か、読み取りに使ったアカウントに見える数です。',
    counted: '対象', expected: 'インポート元', read: '読み込み', present: 'Wikiにある', planned: 'Wikiに入る予定', state: '状態',
    severity: '重要度', check: '確認内容', count: '件数', examples: '例',
    bytes: 'ファイルのバイト数', comments: 'コメント', versions: '過去のバージョン', restrictions: '閲覧制限のあるページ',
    people: 'ユーザー(アカウントに対応づけた数)', groups: 'グループ(このWikiのグループに対応づけた数)',
    matched: '一致', short: '不足', unknown: '不明', 'not-imported': '対象外', unconnected: '未対応',
  },
}
const STYLE = 'body{font:1rem/1.6 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1f1f24;background:#fff}'
  + 'h1{font-size:1.75rem}h2{font-size:1.25rem;margin-top:2rem}table{border-collapse:collapse;width:100%}'
  + 'th,td{border-bottom:1px solid #c9c9d1;padding:.4rem .6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}td.n{text-align:right}ul{margin:0;padding-left:1.2rem}'

const COLUMNS = ['total', 'created', 'updated', 'unchanged', 'conflicts', 'leftOut', 'failed', 'open', 'withdrawn', 'kept', 'lossy'] as const satisfies ReadonlyArray<keyof MigrationTotals>

const headOf = (job: MigrationJobDetails, { language, section }: ReportOptions): string => {
  const text = LABELS[language]
  const { summary } = job
  const outcome = job.outcome === 'lossy' ? text.onlyLossy : job.outcome ? text[job.outcome] : text.plan
  const facts = [
    [text.source, `${job.name} (${job.adapter} ${job.adapterVersion})`],
    ...(job.sourceHash ? [[text.hash, job.sourceHash]] : []),
    ...(job.finishedAt === null ? [] : [[text.finished, new Date(job.finishedAt).toISOString()]]),
  ]
  // Sources without databases keep the two columns that they had.
  const kinds = summary?.bases.total ? ['pages', 'assets', 'bases'] as const : ['pages', 'assets'] as const
  const headings = { pages: text.pages, assets: text.files, bases: text.databases }
  const numbers = summary ? COLUMNS.filter((column) => column === 'total' || kinds.some((kind) => summary[kind][column] > 0)) : []
  const start = `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
    + `<title>${text.report}: ${Bun.escapeHTML(job.name)}</title><style>${STYLE}</style></head><body><h1>${text.report}</h1><p>${outcome}</p>`
    + `<dl>${facts.map(([name = '', value = '']) => `<dt>${name}</dt><dd>${Bun.escapeHTML(value)}</dd>`).join('')}</dl>`
  if (section === 'checks') return start
  return `${start}${section === 'all' ? `<p><a href="#checks">${text.seeChecks}</a></p>` : ''}`
    + `<h2>${text.summary}</h2><table><thead><tr><th></th>${kinds.map((kind) => `<th>${headings[kind]}</th>`).join('')}</tr></thead><tbody>`
    + numbers.map((column) => `<tr><th scope="row">${text[column]}</th>${kinds.map((kind) => `<td class="n">${summary?.[kind][column]}</td>`).join('')}</tr>`).join('')
    + `</tbody></table>${summary?.unsupported ? `<p>${text.unsupported}: ${summary.unsupported}</p>` : ''}`
    + `<h2>${text.items}</h2><table><thead><tr>${[text.title, text.path, text.result, text.remarks].map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>\n`
}

const checksOf = (checks: MigrationChecks, language: ReportLanguage): string => {
  const text = LABELS[language]
  const heading = (names: readonly string[]): string => `<thead><tr>${names.map((name) => `<th>${name}</th>`).join('')}</tr></thead>`
  const number = (value: number | null): string => `<td class="n">${value ?? '—'}</td>`
  const expectations = checks.expectations.map(({ of, expected, read, present, status }) =>
    `<tr><th scope="row">${text[of]}</th>${number(expected)}${number(read)}${number(present)}`
    // People and groups are not missing: nobody has said yet who they are here.
    + `<td>${text[status === 'short' && (of === 'people' || of === 'groups') ? 'unconnected' : status]}</td></tr>`).join('')
  const findings = checks.findings.map((finding) => {
    const { severity, count, examples } = finding
    const named = examples.map(({ title, path }) => `<li>${Bun.escapeHTML(path ?? title)}</li>`).join('')
    return `<tr><td>${text[severity]}</td><td>${Bun.escapeHTML(findingText(finding, language))}</td><td class="n">${count}</td>`
      + `<td>${named ? `<ul>${named}</ul>` : ''}</td></tr>`
  }).join('')
  const types = checks.types.map(({ type, read, present }) =>
    `<tr><th scope="row">${Bun.escapeHTML(type)}</th>${number(read)}${number(present)}</tr>`).join('')
  return `<h2 id="checks">${text.checks}</h2><p>${text[checks.verdict]}</p><p>${text.visible}</p>`
    + `<table>${heading([text.counted, text.expected, text.read, checks.stage === 'plan' ? text.planned : text.present, text.state])}`
    + `<tbody>${expectations}</tbody></table>`
    + (types ? `<table>${heading([text.kind, text.read, checks.stage === 'plan' ? text.planned : text.present])}<tbody>${types}</tbody></table>` : '')
    + (findings ? `<table>${heading([text.severity, text.check, text.count, text.examples])}<tbody>${findings}</tbody></table>` : '')
}

async function* htmlParts(jobs: Rows, job: MigrationJobDetails, inspection: MigrationInspection, options: ReportOptions): AsyncGenerator<string> {
  const { language, section } = options
  const text = LABELS[language]
  yield headOf(job, options)
  if (section === 'checks') {
    yield `${checksOf(await finishedChecks(jobs, job.id, inspection), language)}</body></html>\n`
    return
  }
  for await (const { item, found } of itemsOf(jobs, job.id, inspection)) {
    const view = itemView(item)
    const remarks = remarksOf(view).map((remark) => `<li>${Bun.escapeHTML(remark)}</li>`).join('')
    const severity = found.severity === 'blocker' ? ` (${text.blocker})` : ''
    yield `<tr><td>${Bun.escapeHTML(view.title)}</td><td>${Bun.escapeHTML(view.path ?? '')}</td><td>${text[view.result]}${severity}</td>`
      + `<td>${remarks ? `<ul>${remarks}</ul>` : ''}</td></tr>\n`
  }
  yield `</tbody></table>${section === 'all' ? checksOf(await inspection.finish(), language) : ''}</body></html>\n`
}

/** A piece at a time, because a job can have a hundred thousand items. */
export const reportParts = (
  jobs: Rows, job: MigrationJobDetails, inspection: MigrationInspection, options: ReportOptions,
): AsyncIterable<string> => {
  const { format, section } = options
  if (format === 'json') return jsonParts(jobs, job, inspection, section)
  return format === 'csv' ? csvParts(jobs, job, inspection, options) : htmlParts(jobs, job, inspection, options)
}
