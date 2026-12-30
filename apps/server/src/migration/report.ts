/** The report of a job, item by item, for people (HTML), spreadsheets (CSV) and programs (JSON). */
import type { MigrationItemSummary, MigrationRepository } from '../repositories/migrations.ts'
import { parseJson, type StagedBase, type StagedPage } from './staged.ts'
import type { MigrationResult, MigrationTotals } from './summary.ts'
import { itemView, type MigrationItemView, type MigrationJobDetails } from './views.ts'

export type ReportFormat = 'json' | 'csv' | 'html'
export type ReportLanguage = 'en' | 'ja'

const REPORT_VERSION = 1
const BATCH = 200

type Rows = Pick<MigrationRepository, 'listItems' | 'findItem'>

async function* itemsOf(jobs: Rows, jobId: string): AsyncGenerator<MigrationItemSummary> {
  for (let after = -1; ;) {
    const items = await jobs.listItems(jobId, {}, { after, limit: BATCH })
    yield* items
    const last = items.at(-1)
    if (!last) return
    after = last.position
  }
}

/**
 * Where a page stood in its source: the page above it and its place among its
 * siblings. Empty once the staged content of an old job is removed.
 */
const placeOf = async (jobs: Rows, item: MigrationItemSummary): Promise<{ sourceParentId?: string | number; order?: number }> => {
  if (item.kind !== 'page') return {}
  const data = (await jobs.findItem(item.id))?.data
  if (!data) return {}
  const { navOrder, metadata, parent } = parseJson<StagedPage>(data)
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
const databaseOf = async (jobs: Rows, item: MigrationItemSummary): Promise<{ database?: object }> => {
  if (item.kind !== 'base') return {}
  const data = (await jobs.findItem(item.id))?.data
  if (!data) return {}
  const { properties = [], views = [], opaque = [], rows, templates, imported } = parseJson<StagedBase>(data)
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

const remarksOf = ({ message, reason, issues }: MigrationItemView): string[] => [
  ...(message ?? reason ? [message ?? reason ?? ''] : []),
  ...issues.map(({ message: text, position }) => (position && !text.includes(position) ? `${text} (${position})` : text)),
]

async function* jsonParts(jobs: Rows, job: MigrationJobDetails): AsyncGenerator<string> {
  const { actions: _actions, partSize: _partSize, ...details } = job
  yield `{"reportVersion":${REPORT_VERSION},"job":${JSON.stringify(details)},"items":[`
  let separator = ''
  for await (const item of itemsOf(jobs, job.id)) {
    const place = await placeOf(jobs, item)
    const database = await databaseOf(jobs, item)
    yield `${separator}\n${JSON.stringify({ ...itemView(item), ...place, ...database, targetId: item.targetId, sourceHash: item.sourceHash })}`
    separator = ','
  }
  yield '\n]}\n'
}

/** Spreadsheets run a cell that starts like a formula, and the text comes from outside. */
const cell = (value: string | number): string => {
  const text = String(value)
  return `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`
}

async function* csvParts(jobs: Rows, job: MigrationJobDetails): AsyncGenerator<string> {
  const columns = [
    'kind', 'title', 'path', 'source_id', 'source_url', 'result', 'reason', 'fidelity', 'bytes', 'remarks', 'target_id', 'source_parent_id', 'order', 'source_hash',
  ]
  yield `\uFEFF${columns.map(cell).join(',')}\r\n`
  for await (const item of itemsOf(jobs, job.id)) {
    const view = itemView(item)
    const { sourceParentId = '', order = '' } = await placeOf(jobs, item)
    yield `${[
      view.kind, view.title, view.path ?? '', view.externalId, view.url ?? '', view.result, view.reason ?? '', view.fidelity, view.size,
      remarksOf(view).join('\n'), item.targetId, sourceParentId, order, item.sourceHash,
    ].map(cell).join(',')}\r\n`
  }
}

type Label = MigrationResult | 'unsupported' | 'lossy' | 'total' | 'pages' | 'files' | 'bases' | 'report' | 'plan' | 'source' | 'hash' | 'title' | 'path'
  | 'result' | 'remarks' | 'items' | 'complete' | 'partial' | 'onlyLossy' | 'summary' | 'finished'

const LABELS: Record<ReportLanguage, Record<Label, string>> = {
  en: {
    report: 'Import report', plan: 'Import plan. Nothing has been written yet.', source: 'Source', hash: 'SHA-256 of the source', finished: 'Finished',
    summary: 'Summary', items: 'Items', pages: 'Pages', files: 'Files', bases: 'Databases', total: 'In the source', title: 'Title', path: 'Path', result: 'Result', remarks: 'Remarks',
    created: 'New', updated: 'Updated', unchanged: 'Unchanged', conflicts: 'Conflict, left alone', leftOut: 'Left out', failed: 'Failed',
    open: 'Not done yet', withdrawn: 'Taken back', kept: 'Kept by the rollback', lossy: 'Of these simplified', unsupported: 'Not supported',
    complete: 'Everything was imported.', onlyLossy: 'Everything was imported, but some content was simplified or is not supported.',
    partial: 'Some of it was not imported or not taken back.',
  },
  ja: {
    report: 'インポートの報告', plan: 'インポートの計画です。まだ何も書き込んでいません。', source: 'インポート元', hash: 'インポート元のSHA-256', finished: '終了',
    summary: '集計', items: '項目', pages: 'ページ', files: 'ファイル', bases: 'データベース', total: 'インポート元の件数', title: 'タイトル', path: 'パス', result: '結果', remarks: '備考',
    created: '新規', updated: '更新', unchanged: '変更なし', conflicts: '競合のため変更しない', leftOut: '対象外', failed: '失敗',
    open: '未処理', withdrawn: '取り消し済み', kept: '取り消さずに残した', lossy: '一部を簡略化', unsupported: '未対応',
    complete: 'すべてインポートしました。', onlyLossy: 'すべてインポートしましたが、簡略化した内容や未対応の内容があります。',
    partial: 'インポートできなかったもの、または取り消せなかったものがあります。',
  },
}

const STYLE = 'body{font:1rem/1.6 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1f1f24;background:#fff}'
  + 'h1{font-size:1.75rem}h2{font-size:1.25rem;margin-top:2rem}table{border-collapse:collapse;width:100%}'
  + 'th,td{border-bottom:1px solid #c9c9d1;padding:.4rem .6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}td.n{text-align:right}ul{margin:0;padding-left:1.2rem}'

const COLUMNS = ['total', 'created', 'updated', 'unchanged', 'conflicts', 'leftOut', 'failed', 'open', 'withdrawn', 'kept', 'lossy'] as const satisfies ReadonlyArray<keyof MigrationTotals>

const headOf = (job: MigrationJobDetails, text: Record<Label, string>, language: ReportLanguage): string => {
  const { summary } = job
  const outcome = job.outcome === 'lossy' ? text.onlyLossy : job.outcome ? text[job.outcome] : text.plan
  const facts = [
    [text.source, `${job.name} (${job.adapter} ${job.adapterVersion})`],
    ...(job.sourceHash ? [[text.hash, job.sourceHash]] : []),
    ...(job.finishedAt === null ? [] : [[text.finished, new Date(job.finishedAt).toISOString()]]),
  ]
  // Sources without databases keep the two columns that they had.
  const kinds = summary?.bases.total ? ['pages', 'assets', 'bases'] as const : ['pages', 'assets'] as const
  const headings = { pages: text.pages, assets: text.files, bases: text.bases }
  const numbers = summary ? COLUMNS.filter((column) => column === 'total' || kinds.some((kind) => summary[kind][column] > 0)) : []
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
    + `<title>${text.report}: ${Bun.escapeHTML(job.name)}</title><style>${STYLE}</style></head><body><h1>${text.report}</h1><p>${outcome}</p>`
    + `<dl>${facts.map(([name = '', value = '']) => `<dt>${name}</dt><dd>${Bun.escapeHTML(value)}</dd>`).join('')}</dl>`
    + `<h2>${text.summary}</h2><table><thead><tr><th></th>${kinds.map((kind) => `<th>${headings[kind]}</th>`).join('')}</tr></thead><tbody>`
    + numbers.map((column) => `<tr><th scope="row">${text[column]}</th>${kinds.map((kind) => `<td class="n">${summary?.[kind][column]}</td>`).join('')}</tr>`).join('')
    + `</tbody></table>${summary?.unsupported ? `<p>${text.unsupported}: ${summary.unsupported}</p>` : ''}`
    + `<h2>${text.items}</h2><table><thead><tr>${[text.title, text.path, text.result, text.remarks].map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>\n`
}

async function* htmlParts(jobs: Rows, job: MigrationJobDetails, language: ReportLanguage): AsyncGenerator<string> {
  const text = LABELS[language]
  yield headOf(job, text, language)
  for await (const item of itemsOf(jobs, job.id)) {
    const view = itemView(item)
    const remarks = remarksOf(view).map((remark) => `<li>${Bun.escapeHTML(remark)}</li>`).join('')
    yield `<tr><td>${Bun.escapeHTML(view.title)}</td><td>${Bun.escapeHTML(view.path ?? '')}</td><td>${text[view.result]}</td>`
      + `<td>${remarks ? `<ul>${remarks}</ul>` : ''}</td></tr>\n`
  }
  yield '</tbody></table></body></html>\n'
}

/** A piece at a time, because a job can have a hundred thousand items. */
export const reportParts = (jobs: Rows, job: MigrationJobDetails, format: ReportFormat, language: ReportLanguage): AsyncIterable<string> => {
  if (format === 'json') return jsonParts(jobs, job)
  return format === 'csv' ? csvParts(jobs, job) : htmlParts(jobs, job, language)
}
