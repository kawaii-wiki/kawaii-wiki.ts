import { describe, expect, test } from 'vitest'
import type { MigrationChecks, MigrationItemView } from '@/lib/api'
import { contentRows, teamReport, type MigrationJsonReport } from './migrationOutcome'

const totals = { total: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, leftOut: 0, failed: 0, open: 0, withdrawn: 0, kept: 0, lossy: 0, bytes: 0 }
const summary = { pages: { ...totals, total: 2, created: 1, leftOut: 1 }, assets: { ...totals, total: 1, created: 1 }, bases: totals, unsupported: 0 }
const checks = {
  generatedAt: 1, stage: 'result', verdict: 'blocked', types: [], spaces: 1, delta: {} as MigrationChecks['delta'], publishable: 0,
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
const item = (more: Partial<MigrationItemView>): MigrationItemView => ({
  id: '1', kind: 'page', externalId: '1', title: 'Page', url: null, path: 'team/page', size: 1, included: true, action: 'create', state: 'applied', result: 'created',
  fidelity: 'exact', reason: null, message: null, retryable: false, issues: [], ...more,
})

describe('contentRows', () => {
  test('lists what the source has, and leaves out what it has none of', () => {
    expect(contentRows(summary, checks, null).map(({ of, source, here, isShort }) => [of, source, here, isShort])).toEqual([
      ['pages', '2', '1', true], ['files', '1', '1', false], ['versions', '4', '—', false],
    ])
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
