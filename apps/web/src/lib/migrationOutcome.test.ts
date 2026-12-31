import { describe, expect, test } from 'vitest'
import type { MigrationChecks } from '@/lib/api'
import { contentRows, teamReport, teamTable, verdictText, type MigrationJsonReport } from './migrationOutcome'
import { migrationRemark } from './migrations'

const totals = { total: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, leftOut: 0, failed: 0, open: 0, withdrawn: 0, kept: 0, lossy: 0, bytes: 0 }
const summary = { pages: { ...totals, total: 2, created: 1, leftOut: 1 }, assets: { ...totals, total: 1, created: 1 }, bases: totals, unsupported: 0 }
const checks = {
  generatedAt: 1, stage: 'result', verdict: 'blocked', types: [], spaces: 1, delta: {} as MigrationChecks['delta'], publishable: 0, changedDrafts: { count: 0, pages: [] }, changedRows: {}, changedRowPages: {},
  expectations: [
    { of: 'pages', expected: 2, read: 2, present: 1, status: 'short' }, { of: 'files', expected: 1, read: 1, present: 1, status: 'matched' },
    { of: 'comments', expected: 0, read: 0, present: 0, status: 'matched' }, { of: 'bytes', expected: 10, read: 10, present: 10, status: 'matched' },
    { of: 'versions', expected: 4, read: 0, present: null, status: 'not-imported' },
  ],
  findings: [
    { code: 'page-failed', severity: 'blocker', message: 'x', count: 1, examples: [] },
    { code: 'left-out', severity: 'warning', message: 'x', count: 3, examples: [{ title: 'Secret', path: 'hr/secret', isInWiki: false }] },
    { code: 'kept-by-decision', severity: 'info', message: 'x', count: 1, examples: [] },
  ],
} satisfies MigrationChecks
const item = (more: Partial<MigrationJsonReport['items'][number]>): MigrationJsonReport['items'][number] => ({
  id: '1', kind: 'page', externalId: '1', title: 'Page', url: null, path: 'team/page', size: 1, included: true, action: 'create', state: 'applied', result: 'created',
  fidelity: 'exact', reason: null, message: null, retryable: false, issues: [], ...more,
})

describe('contentRows', () => {
  test('lists what the source has, and leaves out what it has none of', () => {
    expect(contentRows(summary, checks, null).map(({ of, source, here, isShort }) => [of, source, here, isShort])).toEqual([
      ['pages', '2', '1', true], ['files', '1', '1', false], ['versions', '4', '—', false],
    ])
  })

  test('says how many rows get new values beside the pages, which can be unchanged', () => {
    const [pages] = contentRows(summary, { ...checks, changedRows: { tasks: 2, items: 1 } }, null)
    expect(pages!.detail).toContain('Rows given new values 3')
  })

  test('says what is not known before anything has been counted', () => {
    expect(contentRows(null, null, null).map(({ of, source, here, detail }) => [of, source, here, detail])).toEqual([['pages', 'Unknown', '—', '']])
  })
})

describe('teamReport', () => {
  const report = {
    job: { name: 'Team <notes>', adapter: 'notion-export', phase: 'apply', status: 'done', outcome: 'partial', summary, inventory: null },
    items: [
      item({ title: '<script>alert(1)</script>', path: 'team/a b' }),
      item({ id: '2', title: 'Held', path: 'hr/held', state: 'skipped', action: 'none', result: 'leftOut', reason: 'restricted', message: 'x' }),
    ],
    checks,
  } as unknown as MigrationJsonReport
  const html = teamReport(report, 'https://wiki.example.com')

  test('keeps what came from the source as text, and links pages to this wiki only', () => {
    expect(html).not.toContain('<script>')
    expect(html).toContain('<a href="https://wiki.example.com/team/a%20b">&#60;script&#62;alert(1)&#60;/script&#62;</a>')
    expect(html).toContain('<title>Migration report: Team &#60;notes&#62;</title>')
    // What is not in the wiki has nothing to open.
    expect(html).not.toContain('href="https://wiki.example.com/hr/')
  })

  test('says whether the team can move over, what did not come, and whom it is for', () => {
    expect(html).toContain('Ready to move over?')
    expect(html).toContain('1 thing has to be put right')
    expect(html).toContain('Not imported as planned (1)')
    expect(html).toContain('and 2 more')
    expect(html).not.toContain('An administrator chose')
    expect(html).toContain('This report names restricted pages too.')
  })
})

describe('teamTable', () => {
  const report = {
    job: {}, checks,
    items: [
      item({ title: '=SUM(A1)', path: 'team/a', severity: 'blocker', checks: ['page-failed'] }),
      item({ id: '2', title: 'Say "no"', state: 'skipped', action: 'none', result: 'leftOut', reason: 'restricted' }),
    ],
  } as unknown as MigrationJsonReport
  const [head, first, second] = teamTable(report, 'https://wiki.example.com').split('\r\n')

  test('is a spreadsheet in the language of the screen that runs no formula from the source', () => {
    expect(head).toBe('\uFEFF"Kind","Name","Result","In this wiki","In the source","Severity","Checks before a cut-over","Remarks"')
    expect(first).toContain('"\'=SUM(A1)","New","https://wiki.example.com/team/a","","To put right"')
    expect(second).toContain('"Say ""no"""')
    expect(second).toContain('It is treated as restricted.')
  })
})

describe('verdictText', () => {
  const finding = (code: string, severity: 'blocker' | 'warning', count = 1) => ({ code, severity, message: 'x', count, examples: [] })

  test('does not say that one can switch over while drafts are not published', () => {
    const blocked = { ...checks, stage: 'result' as const, verdict: 'blocked' as const, findings: [finding('file-missing', 'blocker'), finding('drafts', 'warning', 3)] }
    expect(verdictText({ ...blocked, publishable: 0 })).toContain('you can switch over')
    // Drafts that were changed here are not published yet either.
    expect(verdictText({ ...blocked, publishable: 0, changedDrafts: { count: 2, pages: [] } })).toContain('not published yet: 2.')
    const unpublished = verdictText({ ...blocked, publishable: 3 })
    expect(unpublished).not.toContain('you can switch over')
    expect(unpublished).toContain('not published yet: 3.')
  })

  test('says beside the verdict what is left out or differs, though it stops nothing', () => {
    const differs = { ...checks, stage: 'result' as const, verdict: 'warnings' as const, publishable: 0,
      findings: [finding('left-out', 'warning', 4), finding('conflict', 'warning', 2), finding('gone-from-source', 'warning', 318)] }
    expect(verdictText(differs)).toContain('Items that are not imported: 4.')
    expect(verdictText(differs)).toContain('which is not what the source has: 2.')
    expect(verdictText(differs)).toContain('the source no longer gives: 318.')
  })

  test('counts by item, and does not ask to put right what is not written yet', () => {
    const plan = { ...checks, stage: 'plan' as const, verdict: 'blocked' as const, publishable: 0, findings: [finding('broken-link', 'blocker', 3)] }
    expect(verdictText(plan)).toBe('3 things will have to be put right before a cut-over.')
  })
})

describe('migrationRemark', () => {
  const position = 'https://www.notion.so/page'

  test('names a link by its words, not by an address that may be that of the page itself', () => {
    const named = migrationRemark({ code: 'broken-link', message: 'The target of a link is not part of this import: “the guide”', position })
    expect(named).toMatch(/\. \(“the guide”\)$/)
    expect(named).not.toContain(position)
    expect(migrationRemark({ code: 'broken-link', message: `The target of a link is not part of this import: ${position}`, position }))
      .toContain(position)
  })
})
