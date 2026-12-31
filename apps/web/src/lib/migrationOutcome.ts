/**
 * What an import brings, in words: the numbers beside the source's, the verdict
 * of the checks, and the report to hand to the team. The screen and the report
 * read the same functions, so that they cannot say different things.
 */
import type { CheckSeverity, MigrationCheck, MigrationChecks, MigrationItemView, MigrationJobDetails } from '@/lib/api'
import { formatBytes } from '@/lib/assets'
import { activeLocale, formatLocalDateTime, t, type MessageKey } from '@/lib/i18n'
import {
  isHeldForSpace, migrationFindingText, migrationRemark, migrationResultLabel, migrationSourceLabel, migrationStateLabel,
} from '@/lib/migrations'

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

const breakdown = (totals: Summary['pages'], isPlan: boolean): string => results.filter((result) => totals[result] > 0)
  // Nothing has failed before anything is written: it will not come.
  .map((result) => t('migrationCountOf', { what: isPlan && result === 'failed' ? t('migrationWillNotCome') : migrationResultLabel(result), count: totals[result] }))
  .concat(totals.lossy > 0 ? [t('migrationCountOf', { what: t('migrationLossy'), count: totals.lossy })] : [])
  .join(t('listSeparator'))

/** Rows of databases whose values are written again. Their pages can be unchanged. */
export const changedRowCount = (checks: MigrationChecks | null): number =>
  Object.values(checks?.changedRows ?? {}).reduce((sum, count) => sum + count, 0)

export const changedRowsText = (checks: MigrationChecks, count: number): string =>
  t('migrationCountOf', { what: t(checks.stage === 'plan' ? 'migrationRowsChanging' : 'migrationRowsChanged'), count })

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
    const rowsChanged = of === 'pages' && checks ? changedRowCount(checks) : 0
    return [{
      of,
      label: t(labels[of]),
      source: source === null ? t('migrationCountUnknown') : String(source),
      here: row && row.present !== null ? String(row.present) : '—',
      detail: [totals ? breakdown(totals, checks?.stage === 'plan') : '', rowsChanged ? changedRowsText(checks!, rowsChanged) : ''].filter(Boolean).join(t('listSeparator')),
      isShort: row?.status === 'short',
    }]
  })
  for (const row of checks?.expectations ?? []) {
    if (main.some(({ of }) => of === row.of)) continue
    const isShort = row.status === 'short'
    // Sizes are only worth a line when they differ.
    if (row.of === 'bytes' ? !isShort : !row.expected && !row.present) continue
    // Where the source does not say who may read a page, every page is held as restricted: that is no count of its own.
    if (row.of === 'restrictions' && row.status === 'unknown') continue
    const amount = (value: number | null): string => (value === null ? '—' : row.of === 'bytes' ? formatBytes(value) : String(value))
    // People and groups are not missing: nobody has said yet who they are here.
    const isPrincipal = row.of === 'people' || row.of === 'groups'
    const detail = row.status === 'not-imported' ? t('migrationChecksNotImported')
      : row.status === 'unknown' ? t('migrationChecksUnknown')
        : isShort && isPrincipal ? t('migrationChecksUnconnected', { count: (row.expected ?? 0) - (row.present ?? 0) })
          : isShort ? t('migrationChecksShort') : t('migrationChecksMatched')
    rows.push({ of: row.of, label: t(labels[row.of]), source: amount(row.expected), here: amount(row.present), detail, isShort: isShort && !isPrincipal })
  }
  return rows
}

/** How many things stop the release, so that the number goes down as each is put right. */
export const blockerCount = ({ findings }: MigrationChecks): number =>
  findings.reduce((sum, { severity, count }) => sum + (severity === 'blocker' ? count : 0), 0)

export const verdictText = (checks: MigrationChecks): string => {
  // Pages that only editors can read have not been switched over, whatever else is in order.
  const drafts = checks.stage === 'result' ? checks.publishable + checks.changedDrafts.count : 0
  // What does not stop a release, and still is not as the source has it, is said beside the verdict.
  const also: ReadonlyArray<readonly [MessageKey, number]> = [
    ['migrationVerdictDrafts', drafts],
    ['migrationVerdictRestricted', countOf(checks, 'restricted-left-out')],
    ['migrationVerdictSpaceHeld', countOf(checks, 'space-left-out')],
    ['migrationVerdictSpaceExtra', countOf(checks, 'space-members-extra')],
    ['migrationVerdictSpaceMissing', countOf(checks, 'space-members-missing')],
    ['migrationVerdictLeftOut', countOf(checks, 'left-out')],
    ['migrationVerdictConflicts', countOf(checks, 'conflict')],
    ['migrationVerdictGone', countOf(checks, 'gone-from-source')],
  ]
  const withAlso = (text: string): string =>
    [text, ...also.filter(([, count]) => count > 0).map(([key, count]) => t(key, { count }))].join(' ')
  // Until all is written there is nothing to judge, and the rest of the list is about what is still to come.
  const unwritten = countOf(checks, 'not-written')
  if (unwritten) return t('migrationChecksUnwritten', { count: unwritten })
  if (checks.verdict === 'clear') return withAlso(t('migrationChecksClear'))
  if (checks.verdict === 'warnings') {
    return withAlso(t('migrationChecksWarnings', { count: checks.findings.filter(({ severity }) => severity === 'warning').length }))
  }
  const count = blockerCount(checks)
  // Before anything is written there is nothing to put right yet.
  if (checks.stage === 'plan') return withAlso(t('migrationChecksWillBlock', { count }))
  // Nothing done here brings a file that the export does not hold, so the question is whether to do without.
  const isFilesOnly = checks.findings.every(({ severity, code }) => severity !== 'blocker' || code === 'file-missing')
  if (isFilesOnly && drafts) return withAlso(t('migrationChecksFilesMissing', { count }))
  return withAlso(t(isFilesOnly ? 'migrationChecksOnlyFiles' : 'migrationChecksBlocked', { count }))
}

/**
 * Without what only repeats: a file that is missing is listed with the pages that link to it, and
 * that the source does not say who may read a page was answered by choosing who reads them.
 */
export const readableChecks = (checks: MigrationChecks, { target, options }: Pick<MigrationJobDetails, 'target' | 'options'>): MigrationChecks => {
  const isFilesListed = checks.findings.some(({ code }) => code === 'file-missing')
  const isAnswered = Boolean(target.restrictedSpace) || options.allPagesOpen === true
  const findings = checks.findings.filter(({ code }) =>
    !(isFilesListed && (code === 'source-files-missing' || code === 'source-notion-files-missing'))
    && !(isAnswered && (code === 'source-notion-restrictions-unavailable' || code === 'source-notion-restrictions-assumed-open')))
  if (findings.length === checks.findings.length) return checks
  const worst = findings.some(({ severity }) => severity === 'blocker') ? 'blocked'
    : findings.some(({ severity }) => severity === 'warning') ? 'warnings' : 'clear'
  return { ...checks, findings, verdict: worst }
}

export const countOf = (checks: MigrationChecks | null, code: string): number =>
  checks?.findings.find((finding) => finding.code === code)?.count ?? 0

export const severityLabel = ({ severity }: Pick<MigrationCheck, 'severity'>): string =>
  t(severity === 'blocker' ? 'migrationChecksStops' : severity === 'warning' ? 'migrationWarning' : 'migrationNote')

export type SpaceOpening = NonNullable<MigrationChecks['spaceAccess']>[number]

const ROLES = { viewer: 'spaceRoleViewer', editor: 'spaceRoleEditor', full: 'spaceRoleFull' } as const
const subjectName = ({ type, name }: { readonly type: string; readonly name: string | null }): string =>
  (type === 'everyone' ? t('spaceEveryone') : name ?? '')
const listed = (names: readonly string[]): string => names.join(t('listSeparator'))
const membersText = (members: SpaceOpening['members']): string => (members.length
  ? listed(members.map((member) => t('migrationSpaceAccessMember', { name: subjectName(member), role: t(ROLES[member.role]) })))
  : t('migrationSpaceAccessAdmins'))

/** `alert` is what opens a space to more than the source did; a `note` explains. */
export interface SpaceLine {
  readonly text: string
  readonly tone: 'main' | 'alert' | 'note'
}

/** What is said of who opens a space, line by line, so that the screen and the report say the same. */
export const spaceOpeningLines = (space: SpaceOpening, isWritten: boolean): SpaceLine[] => {
  const lines: SpaceLine[] = []
  const say = (text: string, tone: SpaceLine['tone'] = 'main'): void => { lines.push({ text, tone }) }
  if (space.readers === 'members') {
    if (space.current) {
      say(t('migrationSpaceAccessAfter', { members: membersText(space.members) }))
      say(t('migrationSpaceAccessNow', { members: membersText(space.current) }))
    } else say(membersText(space.members))
  } else if (space.readers === 'open') say(t('migrationSpaceAccessOpen'), 'alert')
  else {
    say(t('migrationSpaceAccessNone'))
    if (space.held && !space.isHeld) say(t(isWritten ? 'migrationSpaceAccessNewer' : 'migrationSpaceAccessAgain'))
  }
  if (space.extra.length) {
    const names = listed(space.extra.map(subjectName))
    // While somebody of the source is connected to nobody, a member here may be that very person.
    if (space.missing.some(({ isConnected }) => !isConnected)) say(t('migrationSpaceAccessUnmatched', { names }))
    else say(t('migrationSpaceAccessExtra', { names }), 'alert')
  }
  const missing = [
    ...(space.isForAllLeftOut ? [t('migrationSpaceAccessSignedIn')] : []),
    ...space.missing.map(({ name, isConnected, role }) => {
      if (!isConnected) return t('migrationSpaceAccessUnconnected', { name })
      return role ? t('migrationSpaceAccessMember', { name, role: t(ROLES[role]) }) : name
    }),
  ]
  if (missing.length) {
    say(t(space.readers === 'none' ? 'migrationSpaceAccessSource' : 'migrationSpaceAccessMissing', { names: listed(missing) }))
    // Neither a newer version nor a member of its own adds everybody, which the remark about them says.
    if (space.readers === 'members' && isWritten && space.missing.length) say(t('migrationSpaceAccessMissingHow'), 'note')
  }
  if (space.shownElsewhere) say(t('migrationSpaceAccessShownElsewhere', { count: space.shownElsewhere }), 'note')
  for (const remark of space.remarks) say(migrationRemark(remark), 'note')
  return lines
}

/** The pages of a space: those that come, and those that wait or that only some read. */
export const spacePagesLines = ({ pages, held, restricted }: SpaceOpening): string[] => [
  String(pages),
  ...(held ? [t('migrationSpaceAccessHeld', { count: held })] : []),
  ...(restricted ? [t('migrationSpaceAccessRestricted', { count: restricted })] : []),
]

/** What a finding says about one of its examples beyond the name. */
export const exampleRemarks = ({ issues = [], links = [], more }: MigrationCheck['examples'][number]): string[] => [
  ...(links.length ? [t('migrationBrokenLinks', { names: links.map((text) => t('migrationQuoted', { text })).join(t('listSeparator')) })] : []),
  ...issues.map(migrationRemark),
  ...(more ? [t('migrationRemarksMore', { count: more })] : []),
]

/** The JSON report of a job, as far as the report for the team reads it. */
export interface MigrationJsonReport {
  readonly job: Omit<MigrationJobDetails, 'actions' | 'partSize'>
  readonly items: ReadonlyArray<MigrationItemView & { readonly severity?: CheckSeverity | null; readonly checks?: readonly string[] }>
  readonly checks: MigrationChecks
}

const remarksOfItem = (item: MigrationItemView): string[] => [
  ...((item.reason || item.message) && item.reason !== 'unchanged' && !(item.reason === 'restricted' && isHeldForSpace(item.issues))
    ? [migrationRemark({ code: item.reason, message: item.message })] : []),
  ...item.issues.map(migrationRemark),
]

/** Spreadsheets run a cell that starts like a formula, and the text comes from outside. */
const cell = (value: string): string => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`

/** One line for each item, to sort and filter in a spreadsheet, in the language of the screen. */
export const teamTable = ({ items, checks }: MigrationJsonReport, origin: string): string => {
  const findings = new Map(checks.findings.map((finding) => [finding.code, finding]))
  const head = ['migrationColumnKind', 'name', 'migrationColumnResult', 'migrationColumnWiki', 'migrationColumnSource', 'migrationColumnSeverity',
    'migrationChecks', 'migrationColumnRemarks'] as const
  const kinds = { page: 'pages', asset: 'migrationFiles', base: 'migrationDatabases', other: 'migrationUnsupported' } as const
  const rows = items.map((item) => [
    t(kinds[item.kind]),
    item.title,
    migrationResultLabel(item.result),
    item.kind !== 'asset' && item.path && (item.state === 'applied' || item.state === 'kept') ? `${origin}/${item.path}` : item.path ?? '',
    item.url ?? '',
    item.severity ? severityLabel({ severity: item.severity }) : '',
    (item.checks ?? []).flatMap((code) => {
      const finding = findings.get(code)
      return finding ? [migrationFindingText(finding, checks.stage)] : []
    }).join('\n'),
    remarksOfItem(item).join('\n'),
  ])
  // The mark at the start tells spreadsheets that the text is UTF-8.
  return `\uFEFF${[head.map((key) => t(key)), ...rows].map((values) => `${values.map(cell).join(',')}\r\n`).join('')}`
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
    const remarks = remarksOfItem(item)
    const name = inWiki(item) ? pageLink(item.path!, item.title) : escape(item.title)
    return `<li>${name} — ${escape(migrationResultLabel(item.result))}`
      + `${remarks.length ? `<ul>${remarks.map((remark) => `<li>${escape(remark)}</li>`).join('')}</ul>` : ''}</li>`
  }
  const rows = contentRows(job.summary, checks, job.inventory).map((row) =>
    `<tr><th scope="row">${escape(row.label)}</th><td class="n">${escape(row.source)}</td><td class="n">${escape(row.here)}</td>`
    + `<td>${escape(row.detail)}</td></tr>`).join('')
  const findings = checks.findings.filter(({ severity }) => severity !== 'info').map((finding) => {
    const named = finding.examples.map((example) => {
      const { title, path, isInWiki } = example
      const about = exampleRemarks(example).map((text) => `<br>${escape(text)}`).join('')
      return `<li>${path && isInWiki ? pageLink(path, path) : escape(path ?? title)}${about}</li>`
    }).join('')
    const rest = finding.count > finding.examples.length && finding.examples.length
      ? `<li>${escape(t('migrationReportMore', { count: finding.count - finding.examples.length }))}</li>` : ''
    return `<li><strong>${escape(severityLabel(finding))}</strong>${escape(t('labelSeparator'))}${escape(migrationFindingText(finding, checks.stage))}`
      + ` (${finding.count})${named ? `<ul>${named}${rest}</ul>` : ''}</li>`
  }).join('')
  const spaces = (checks.spaceAccess ?? []).map((space) => `<tr><th scope="row">${escape(space.name)} (${escape(space.key)})</th>`
    + `<td>${spaceOpeningLines(space, !isPlan).map(({ text }) => escape(text)).join('<br>')}</td>`
    + `<td>${spacePagesLines(space).map(escape).join('<br>')}</td></tr>`).join('')
  const others = items.filter((item) => NOT_AS_PLANNED.has(item.result))
  const heading = t('migrationTeamReportTitle', { name: job.name })
  return `<!doctype html><html lang="${activeLocale()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
    + `<title>${escape(heading)}</title><style>${STYLE}</style></head><body><h1>${escape(heading)}</h1>`
    + `<p>${escape(migrationSourceLabel(job.adapter))} · ${escape(migrationStateLabel({ ...job, actions: ['check'] }))}`
    + ` · ${escape(t('migrationChecksAt', { time: formatLocalDateTime(checks.generatedAt) }))}</p>`
    + `<h2>${escape(t('migrationTeamReportVerdict'))}</h2><p><strong>${escape(verdictText(checks))}</strong></p>`
    + (spaces ? `<h2>${escape(t('migrationSpaceAccess'))}</h2><table><thead><tr><th>${escape(t('migrationSpaceAccessSpace'))}</th>`
      + `<th>${escape(t('migrationSpaceAccessReaders'))}</th><th>${escape(t('migrationSpaceAccessPages'))}</th></tr></thead>`
      + `<tbody>${spaces}</tbody></table>` : '')
    + `<h2>${escape(t(isPlan ? 'migrationPlan' : 'migrationResult'))}</h2><table><thead><tr><th></th>`
    + `<th>${escape(t('migrationChecksExpected'))}</th><th>${escape(t(isPlan ? 'migrationChecksPlanned' : 'migrationChecksPresent'))}</th>`
    + `<th>${escape(t('migrationContentsDetail'))}</th></tr></thead><tbody>${rows}</tbody></table>`
    + (findings ? `<h2>${escape(t('migrationChecks'))}</h2><ul>${findings}</ul>` : '')
    + (others.length ? `<h2>${escape(t('migrationTeamReportOthers', { count: others.length }))}</h2><ul>${others.map(line).join('')}</ul>` : '')
    + `<h2>${escape(t('migrationTeamReportAll'))}</h2><details><summary>${escape(t('migrationTeamReportShowAll', { count: items.length }))}</summary>`
    + `<ul>${items.map(line).join('')}</ul></details>`
    + `<p class="note">${escape(t('migrationTeamReportPrivate'))}</p></body></html>\n`
}
