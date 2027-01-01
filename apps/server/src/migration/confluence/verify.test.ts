/** The script that tries the importer against a real site, against the made ones. */
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebhookFetcher } from '../../services/webhooks.ts'
import { replaySite } from './preview.ts'
import { createRecorder, createSanitiser, type SiteFixture } from './recording.ts'
import { cloudSite, dataCenterSite, EMAIL, TOKEN, xmlExport } from './test-space.ts'
import { leftIn, verifyConfluence } from './verify.ts'

const TIMEOUT_MS = 60_000
const folders: string[] = []
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'verify-confluence-'))
  folders.push(made)
  return made
}
afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true })
})

const verify = async (env: Record<string, string>, fetcher?: WebhookFetcher) => {
  const lines: string[] = []
  const out = folder()
  const code = await verifyConfluence({
    env: { CONFLUENCE_OUT: out, CONFLUENCE_REQUESTS_PER_SECOND: '1000', ...env },
    print: (line) => lines.push(line),
    fetcher,
    resolver: async () => ['93.184.216.34'],
  })
  return { code, out, text: lines.join('\n') }
}

const CLOUD_ENV = {
  CONFLUENCE_URL: 'https://acme-internal.atlassian.net/wiki', CONFLUENCE_SPACES: 'DOCS', CONFLUENCE_EMAIL: EMAIL, CONFLUENCE_TOKEN: TOKEN,
}
const DC_ENV = { CONFLUENCE_URL: 'https://wiki.acme-internal.test/kb', CONFLUENCE_SPACES: 'DOCS', CONFLUENCE_TOKEN: TOKEN }

/** Words of the made space and of the settings, none of which may be printed or recorded. */
const OWN = [
  'acme-internal', TOKEN, EMAIL, /\bDOCS\b/, 'Documentation', 'Welcome', 'Salaries', /\bAoi\b/, /\bRen\b/, 'Guide', 'diagram', 'launched',
  'how-to', 'First words', 'Whom should', 'Ren knows', 'media-secret',
]
const expectNothingOfTheirs = (text: string): void => {
  for (const word of OWN) expect(text).not.toMatch(typeof word === 'string' ? new RegExp(word.replace(/[^\w ]/g, '\\$&')) : word)
}

/** A Data Center under `/kb`, which is what the made one calls `/confluence`. */
const under = (fetcher: WebhookFetcher): WebhookFetcher => (address, init) =>
  fetcher(address.replace('/kb/', '/confluence/'), init)

describe('trying a site', () => {
  test.each([
    ['cloud', CLOUD_ENV, () => cloudSite().fetcher],
    ['datacenter', DC_ENV, () => under(dataCenterSite({ version: '8.5.31' }).fetcher)],
  ] as const)('%s: passes, and keeps a recording without anything of the owner that replays', async (kind, env, site) => {
    const { code, out, text } = await verify(env, site())
    expect(text).toContain('PASS  check')
    expect(text).toContain('PASS  every item read')
    expect(text).toMatch(/PASS  only read requests\s+\d+ GET, 0 others/)
    expect(text).toContain('PASS  sanitised recording      replays the same')
    expect(text).toContain('Result: PASS')
    expect(code).toBe(0)
    expectNothingOfTheirs(text)

    const written = readFileSync(join(out, `${kind}-recorded.json`), 'utf8')
    expectNothingOfTheirs(written)
    const fixture = JSON.parse(written) as SiteFixture
    expect(fixture.provenance).toStartWith('Recorded from a real site')
    const { preview, missing } = await replaySite(fixture)
    expect(missing).toEqual([])
    expect(preview).toEqual(fixture.expected as typeof preview)
    if (kind === 'datacenter') expect(text).toContain('WARN  source says              version-old: ')
  }, TIMEOUT_MS)

  test('an export is checked and previewed', async () => {
    const file = join(folder(), 'space.zip')
    writeFileSync(file, xmlExport())
    const { code, text } = await verify({ CONFLUENCE_EXPORT: file, CONFLUENCE_KIND: 'xml' })
    expect(text).toContain('Result: PASS')
    expect(code).toBe(0)
    expectNothingOfTheirs(text)
  }, TIMEOUT_MS)

  test('a refused credential fails without repeating it, and writes nothing', async () => {
    const { code, out, text } = await verify(CLOUD_ENV, async () => new Response(`no ${TOKEN}`, { status: 401 }))
    expect(code).toBe(1)
    expect(text).toContain('FAIL  check                    failed: source-unauthorized')
    expectNothingOfTheirs(text)
    expect(existsSync(join(out, 'cloud-recorded.json'))).toBe(false)
  }, TIMEOUT_MS)

  test('says which settings are missing', async () => {
    const { code, text } = await verify({ CONFLUENCE_URL: CLOUD_ENV.CONFLUENCE_URL, CONFLUENCE_TOKEN: TOKEN })
    expect(code).toBe(2)
    expect(text).toContain('CONFLUENCE_SPACES')
    expectNothingOfTheirs(text)
  })

  test('the recorder sends nothing but reads', async () => {
    const sent: string[] = []
    const recorder = createRecorder(async (address) => {
      sent.push(address)
      return new Response('{}')
    })
    for (const init of [{ method: 'POST' }, { method: 'DELETE' }, { method: 'PUT' }, { body: '{}' }]) {
      await expect(recorder.fetcher('https://example.atlassian.net/x', init)).rejects.toThrow('only read')
    }
    expect(sent).toEqual([])
    expect(recorder.refused()).toBe(4)
  })
})

describe('sanitising', () => {
  const sanitiser = () => createSanitiser({ roots: ['https://acme.atlassian.net'], canonical: 'https://example.atlassian.net' })

  test('keeps what a converter has to handle, and the same word for the same title', () => {
    const { markup, json } = sanitiser()
    const page = json({ title: 'Payroll & Bonuses', status: 'current', version: { number: 3 } }) as { title: string; status: string }
    const body = markup(
      '<p>Call <strong>Kim</strong> on 555: *now*, 給与は秘密。<ac:link><ri:page ri:content-title="Payroll &amp; Bonuses" /></ac:link></p>'
      + '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">java</ac:parameter><ac:parameter ac:name="title">Keys</ac:parameter>'
      + '<ac:plain-text-body><![CDATA[int key = 42;]]></ac:plain-text-body></ac:structured-macro>'
      + '<ac:task-list><ac:task><ac:task-status>complete</ac:task-status><ac:task-body>Fire Kim</ac:task-body></ac:task></ac:task-list>',
    )
    expect(page.status).toBe('current')
    expect(body).toContain(`ri:content-title="${page.title}"`)
    expect(body).toContain('<p>Aaaa <strong>Aaa</strong> aa 111: *aaa*, あああああ。')
    expect(body).toContain('<ac:parameter ac:name="language">java</ac:parameter>')
    expect(body).toContain('<![CDATA[aaa aaa = 11;]]>')
    expect(body).toContain('<ac:task-status>complete</ac:task-status><ac:task-body>Aaaa Aaa</ac:task-body>')
    for (const word of ['Payroll', 'Kim', '555', '給与', 'Keys', 'key']) expect(body).not.toContain(word)
  })

  test('keeps the ending of a file name, and no other part of a word that has a dot', () => {
    const made = sanitiser()
    for (const word of ['john.smith', 'jane.doe', 'project.zeus']) expect(made.name(word)).toMatch(/^w\d+$/)
    expect(made.name('Minutes of Aoi.PDF')).toMatch(/^w\d+\.pdf$/)
    expect(made.address('https://acme.atlassian.net/wiki/people/mary.jones')).not.toContain('jones')
  })

  test('keeps a link pointing into a site that is served under a path', () => {
    const made = createSanitiser({ roots: ['https://intra.acme.test/kb'], canonical: 'https://wiki.example.org/confluence' })
    expect(made.markup('<a href="/kb/pages/viewpage.action?pageId=42">x</a>')).toContain('href="/confluence/pages/viewpage.action?pageId=1000001"')
    expect(made.address('https://intra.acme.test/kb/display/HR/Pay')).toStartWith('https://wiki.example.org/confluence/display/w')
  })

  test('hides letters written as entities, and keeps the words that name a page relative to another', () => {
    const body = sanitiser().markup('<p>M&uuml;ller&#x4b;&#105;&nbsp;&amp;</p><ac:link><ri:page ri:content-title="@home" /></ac:link>')
    expect(body).toContain('<p>A&auml;aaaaAa&nbsp;&amp;</p>')
    expect(body).toContain('ri:content-title="@home"')
  })

  test('a recording that still names its owner is not written', () => {
    const source = { secrets: ['s3cret-token'], spaces: ['HR', 'AA'], username: 'admin', host: 'wiki' }
    const left = (text: string, originals: string[] = []) => leftIn({ text }, originals, source)
    expect(left('operation administer of https://wiki.example.org/confluence, AA aa')).toBe(0)
    expect(left('by admin')).toBe(1)
    expect(left('token s3cret-token')).toBe(1)
    expect(left('space HR')).toBe(1)
    expect(left('see http://wiki/x')).toBe(1)
    expect(left('Kim Lee wrote', ['Kim Lee'])).toBe(1)
  })

  test('covers ADF, properties, people and addresses', () => {
    const made = sanitiser().json({
      body: { atlas_doc_format: { representation: 'atlas_doc_format', value: JSON.stringify({
        type: 'doc', version: 1,
        content: [
          { type: 'panel', attrs: { panelType: 'info' }, content: [{ type: 'text', text: 'Secret plan', marks: [{ type: 'link', attrs: { href: 'https://intra.acme.test/plan' } }] }] },
          { type: 'mention', attrs: { id: 'abc123', text: '@Kim Lee' } },
        ],
      }) } },
      results: [{ key: 'salary-band', value: { kimLee: 90000, note: 'Raise soon' } }],
      author: { accountId: '5b10ac8d', displayName: 'Kim Lee', email: 'kim@acme.test' },
      _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/HR/pages/42/Kim+Lee' },
    })
    const text = JSON.stringify(made)
    for (const word of ['acme', 'Secret', 'plan"', 'Kim', 'kim', 'salary', 'Raise', '90000', 'abc123', '5b10ac8d', '/HR/']) expect(text).not.toContain(word)
    expect(text).toContain('\\"panelType\\":\\"info\\"')
    expect(text).toContain('"base":"https://example.atlassian.net/wiki"')
  })
})
