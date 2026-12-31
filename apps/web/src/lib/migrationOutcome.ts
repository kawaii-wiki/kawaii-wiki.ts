/**
 * What an import brings, in words: the numbers beside the source's, the verdict
 * of the checks, and the report to hand to the team. The screen and the report
 * read the same functions, so that they cannot say different things.
 */
import type { MigrationCheck, MigrationChecks, MigrationItemView, MigrationJobDetails } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { activeLocale, formatLocalDateTime, t, type MessageKey } from '@/lib/i18n'
import { migrationFindingText, migrationRemark, migrationResultLabel, migrationSourceLabel, migrationStateLabel } from '@/lib/migrations'

type Summary = NonNullable<MigrationJobDetails['summary']>

const results = ['created', 'updated', 'unchanged', 'conflicts', 'leftOut', 'failed', 'open', 'withdrawn', 'kept'] as const

export interface ContentRow {
  readonly of: MigrationChecks['expectations'][number]['of']
  readonly label: string
  /** How much the source has. Null when it does not say. */
  readonly source: string
  /** How much is in the wiki, or will be. Null while nobody has looked. */
  readonly here: string
  /** What happens to them, such as “New 3, Unchanged 12”. */
  readonly detail: string
  /** Something of this is missing. */
  readonly isShort: boolean
}

const labels: Readonly<Record<ContentRow['of'], MessageKey>> = {
  pages: 'pages', files: 'migrationFiles', bytes: 'migrationChecksSize', databases: 'migrationDatabases', comments: 'comments',
  versions: 'migrationChecksVersions', restrictions: 'migrationChecksRestrictions', people: 'migrationChecksPeople', groups: 'migrationChecksGroups',
}

const breakdown = (totals: Summary['pages']): string => results.filter((result) => totals[result] > 0)
  .map((result) => t('migrationCountOf', { what: migrationResultLabel(result), count: totals[result] }))
  .concat(totals.lossy > 0 ? [t('migrationCountOf', { what: t('migrationLossy'), count: totals.lossy })] : [])
  .join(t('listSeparator'))

/**
 * One row for each kind of thing that the source has. Pages, files and databases
 * always; the rest only where there is something of it.
 */
export const contentRows = (
  summary: Summary | null, checks: MigrationChecks | null, inventory: MigrationJobDetails['inventory'],
): ContentRow[] => {
  const expected = new Map(checks?.expectations.map((row) => [row.of, row]))
  const main = [
    { of: 'pages', totals: summary?.pages, known: inventory?.pages },
    { of: 'files', totals: summary?.assets, known: inventory?.assets },
    { of: 'databases', totals: summary?.bases, known: inventory?.bases },
  ] as const
  const rows: ContentRow[] = main.flatMap(({ of, totals, known }) => {
    const row = expected.get(of)
    const source = row ? row.expected : known ?? null
    if (of !== 'pages' && !source && !totals?.total) return []
    return [{
      of,
      label: t(labels[of]),
      source: source === null ? t('migrationCountUnknown') : String(source),
      here: row && row.present !== null ? String(row.present) : '—',
      detail: totals ? breakdown(totals) : '',
      isShort: row?.status === 'short',
    }]
  })
  for (const row of checks?.expectations ?? []) {
    if (main.some(({ of }) => of === row.of)) continue
    const isShort = row.status === 'short'
    // Sizes are only worth a line when they differ.
    if (row.of === 'bytes' ? !isShort : !row.expected && !row.present) continue
    const amount = (value: number | null): string => (value === null ? '—' : row.of === 'bytes' ? formatBytes(value) : String(value))
    // People and groups are not missing: nobody has said yet who they are here.
    const isPrincipal = row.of === 'people' || row.of === 'groups'
    const detail = row.status === 'not-imported' ? t('migrationChecksNotImported')
      : row.status === 'unknown' ? t('migrationChecksUnknown')
        : isShort ? t(isPrincipal ? 'migrationChecksUnconnected' : 'migrationChecksShort') : t('migrationChecksMatched')
    rows.push({ of: row.of, label: t(labels[row.of]), source: amount(row.expected), here: amount(row.present), detail, isShort: isShort && !isPrincipal })
  }
  return rows
}

export const verdictText = ({ verdict, findings }: MigrationChecks): string => {
  if (verdict === 'clear') return t('migrationChecksClear')
  const severity = verdict === 'blocked' ? 'blocker' : 'warning'
  return t(verdict === 'blocked' ? 'migrationChecksBlocked' : 'migrationChecksWarnings', { count: findings.filter((finding) => finding.severity === severity).length })
}

export const countOf = (checks: MigrationChecks | null, code: string): number =>
  checks?.findings.find((finding) => finding.code === code)?.count ?? 0

export const severityLabel = ({ severity }: Pick<MigrationCheck, 'severity'>): string =>
  t(severity === 'blocker' ? 'migrationChecksStops' : severity === 'warning' ? 'migrationWarning' : 'migrationNote')

/** The JSON report of a job, as far as the report for the team reads it. */
export interface MigrationJsonReport {
  readonly job: Omit<MigrationJobDetails, 'actions' | 'partSize'>
  readonly items: ReadonlyArray<MigrationItemView>
  readonly checks: MigrationChecks
}

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`)

const STYLE = 'body{font:1rem/1.6 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem;color:#1f1f24;background:#fff}'
  + 'h1{font-size:1.75rem}h2{font-size:1.25rem;margin-top:2rem}table{border-collapse:collapse;width:100%}'
  + 'th,td{border-bottom:1px solid #c9c9d1;padding:.4rem .6rem .4rem 0;text-align:left;vertical-align:top;overflow-wrap:anywhere}'
  + 'td.n{text-align:right}ul{padding-left:1.2rem}li{margin:.4rem 0;overflow-wrap:anywhere}p.note{font-size:.875rem;color:#4b4b55}'

/** Items that somebody may have to do something about, or ask about. */
const NOT_AS_PLANNED: ReadonlySet<MigrationItemView['result']> = new Set(['conflicts', 'leftOut', 'failed', 'open', 'kept', 'unsupported'])

/**
 * The report to hand to the team, in the language of the screen. Addresses of
 * pages are those of this wiki, so that a reader can open them.
 */
export const teamReport = ({ job, items, checks }: MigrationJsonReport, origin: string): string => {
  const isPlan = checks.stage === 'plan'
  const pageLink = (path: string, text: string): string =>
    `<a href="${escape(`${origin}/${path.split('/').map(encodeURIComponent).join('/')}`)}">${escape(text)}</a>`
  const inWiki = ({ kind, state, path }: MigrationItemView): boolean => (kind === 'page' || kind === 'base') && Boolean(path) && (state === 'applied' || state === 'kept')
  const line = (item: MigrationItemView): string => {
    const remarks = [...(item.reason || item.message ? [migrationRemark({ code: item.reason, message: item.message })] : []), ...item.issues.map(migrationRemark)]
    const name = inWiki(item) ? pageLink(item.path!, item.title) : escape(item.title)
    return `<li>${name} — ${escape(migrationResultLabel(item.result))}`
      + `${remarks.length ? `<ul>${remarks.map((remark) => `<li>${escape(remark)}</li>`).join('')}</ul>` : ''}</li>`
  }
  const rows = contentRows(job.summary, checks, job.inventory).map((row) =>
    `<tr><th scope="row">${escape(row.label)}</th><td class="n">${escape(row.source)}</td><td class="n">${escape(row.here)}</td>`
    + `<td>${escape(row.detail)}</td></tr>`).join('')
  const findings = checks.findings.filter(({ severity }) => severity !== 'info').map((finding) => {
    const named = finding.examples.map(({ title, path, isInWiki }) => `<li>${path && isInWiki ? pageLink(path, path) : escape(path ?? title)}</li>`).join('')
    const rest = finding.count > finding.examples.length && finding.examples.length
      ? `<li>${escape(t('migrationReportMore', { count: finding.count - finding.examples.length }))}</li>` : ''
    return `<li><strong>${escape(severityLabel(finding))}</strong>${escape(t('labelSeparator'))}${escape(migrationFindingText(finding))}`
      + ` (${finding.count})${named ? `<ul>${named}${rest}</ul>` : ''}</li>`
  }).join('')
  const others = items.filter((item) => NOT_AS_PLANNED.has(item.result))
  const heading = t('migrationTeamReportTitle', { name: job.name })
  return `<!doctype html><html lang="${activeLocale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
    + `<title>${escape(heading)}</title><style>${STYLE}</style></head><body><h1>${escape(heading)}</h1>`
    + `<p>${escape(migrationSourceLabel(job.adapter))} · ${escape(migrationStateLabel({ ...job, actions: ['check'] }))}`
    + ` · ${escape(t('migrationChecksAt', { time: formatLocalDateTime(checks.generatedAt) }))}</p>`
    + `<h2>${escape(t('migrationTeamReportVerdict'))}</h2><p><strong>${escape(verdictText(checks))}</strong></p>`
    + `<h2>${escape(t(isPlan ? 'migrationPlan' : 'migrationResult'))}</h2><table><thead><tr><th></th>`
    + `<th>${escape(t('migrationChecksExpected'))}</th><th>${escape(t(isPlan ? 'migrationChecksPlanned' : 'migrationChecksPresent'))}</th>`
    + `<th>${escape(t('migrationContentsDetail'))}</th></tr></thead><tbody>${rows}</tbody></table>`
    + (findings ? `<h2>${escape(t('migrationChecks'))}</h2><ul>${findings}</ul>` : '')
    + (others.length ? `<h2>${escape(t('migrationTeamReportOthers', { count: others.length }))}</h2><ul>${others.map(line).join('')}</ul>` : '')
    + `<h2>${escape(t('migrationTeamReportAll'))}</h2><details><summary>${escape(t('migrationTeamReportShowAll', { count: items.length }))}</summary>`
    + `<ul>${items.map(line).join('')}</ul></details>`
    + `<p class="note">${escape(t('migrationTeamReportPrivate'))}</p></body></html>\n`
}
