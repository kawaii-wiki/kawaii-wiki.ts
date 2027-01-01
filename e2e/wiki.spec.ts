import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { docxFile, pdfFile } from '../apps/server/src/attachments/test-support.ts'
import { PNG, zipOf } from '../apps/server/src/migration/test-support.ts'

// This flow owns a fresh database and cannot be replayed against the same
// server after setup has completed. The structural assertions below remain
// deterministic; visual pixels allow only minor host font/glow differences.
test.describe.configure({ retries: 0 })

test('owner setup, page creation, and search work through the production app', async ({ page }) => {
  await page.goto('/setup')
  await page.getByLabel('Site title').fill('E2E Wiki')
  await page.getByLabel('Display name').fill('E2E Owner')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Create wiki' }).click()
  await expect(page).toHaveURL(/\/home$/)

  const created = await page.evaluate(async () => {
    const token = localStorage.getItem('token')
    const response = await fetch('/api/pages', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        path: 'e2e-release-page',
        title: 'E2E Release Page',
        content: '# Browser smoke\n\nA searchable production-build page.\n\n```bash\ndocker compose up -d\n```',
        status: 'verified',
      }),
    })
    return response.ok
  })
  expect(created).toBe(true)

  await page.goto('/_search')
  await page.getByRole('combobox', { name: 'Search the wiki' }).fill('Browser smoke')
  await expect(page.getByText('E2E Release Page')).toBeVisible()

  const appearanceUpdated = await page.evaluate(async () => {
    const token = localStorage.getItem('token')
    const response = await fetch('/api/admin/settings', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ themePreset: 'minimal' }),
    })
    return response.ok
  })
  expect(appearanceUpdated).toBe(true)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/e2e-release-page')
  await expect.poll(() => page.locator('html').getAttribute('data-theme-preset')).toBe('minimal')

  const codeColours = await page.locator('.prose pre').evaluate((pre) => {
    const code = pre.querySelector('code')!
    return {
      background: getComputedStyle(pre).backgroundColor,
      foreground: getComputedStyle(code).color,
    }
  })
  expect(codeColours).toEqual({ background: 'rgb(244, 244, 242)', foreground: 'rgb(32, 33, 36)' })

  const searchCenter = await page.getByRole('textbox', { name: 'Search' }).evaluate((input) => {
    const rect = input.getBoundingClientRect()
    return rect.left + rect.width / 2
  })
  expect(Math.abs(searchCenter - 720)).toBeLessThan(8)
  const headerClearance = await page.locator('.app-shell-header').evaluate((header) => {
    const search = header.querySelector<HTMLInputElement>('.app-header-search input')!.getBoundingClientRect()
    const actions = header.querySelector<HTMLElement>('.app-header-actions')!.getBoundingClientRect()
    return actions.left - search.right
  })
  expect(headerClearance).toBeGreaterThanOrEqual(12)

  const activeRowSpacing = await page.locator('.page-tree-row-active').first().evaluate((row) => {
    const icon = row.querySelector('svg')?.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    return icon ? icon.left - rect.left : 0
  })
  expect(activeRowSpacing).toBeGreaterThanOrEqual(7)
  await expect(page.locator('aside a[href="/_new"]')).toContainText('New page')
  await expect(page.locator('aside a[href="/_new"]')).not.toContainText('+ +')

  const graphButton = page.getByRole('button', { name: 'Show graph' })
  await expect(graphButton).toBeVisible()
  await expect(page.locator('.interactive-graph')).toHaveCount(0)
  await graphButton.click()
  await expect(page.locator('.interactive-graph:visible')).toBeVisible()
  const visibleGraphHeight = await page.locator('.interactive-graph-canvas').evaluateAll((graphs) =>
    graphs.map((graph) => graph.getBoundingClientRect().height).find((height) => height > 0) ?? 0,
  )
  expect(visibleGraphHeight).toBeLessThanOrEqual(240)
  await page.reload()
  await expect(page.locator('.interactive-graph')).toHaveCount(0)

  const more = page.getByText('More actions', { exact: true })
  await more.click()
  const moreDetails = more.locator('xpath=ancestor::details')
  await expect(moreDetails).toHaveAttribute('open', '')
  await page.getByRole('heading', { name: 'E2E Release Page' }).click()
  await expect(moreDetails).not.toHaveAttribute('open', '')

  await expect(page.locator('.app-shell-header')).toHaveScreenshot('centered-header.png', {
    animations: 'disabled',
    maxDiffPixelRatio: 0.02,
  })
  await expect(page.locator('.prose').first()).toHaveScreenshot('minimal-prose.png', {
    animations: 'disabled',
    maxDiffPixelRatio: 0.05,
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/home')
  await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Search pages and commands' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)

  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/e2e-release-page')
  await page.getByText('More actions', { exact: true }).click()
  const pageMenu = await page.getByRole('button', { name: 'Move to trash' }).evaluate((item) => {
    const rect = item.parentElement!.getBoundingClientRect()
    return { left: rect.left, right: rect.right }
  })
  expect(pageMenu.left).toBeGreaterThanOrEqual(0)
  expect(pageMenu.right).toBeLessThanOrEqual(320)
  await page.setViewportSize({ width: 390, height: 844 })

  await page.goto('/_admin')
  await expect(page).toHaveURL(/\/_admin$/)
  const settingsSearch = page.getByRole('searchbox', { name: 'Search settings' })
  await expect(settingsSearch).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)

  await page.setViewportSize({ width: 1440, height: 900 })
  await settingsSearch.fill('git')
  await expect(page.getByRole('link', { name: 'Git', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Pages', exact: true })).toBeHidden()

  await page.goto('/_edit/e2e-release-page')
  await page.getByRole('button', { name: 'Page settings' }).click()
  await page.getByRole('button', { name: 'Archive' }).click()
  const confirmDialog = page.getByRole('dialog', { name: 'Archive' })
  await expect(confirmDialog.getByRole('button', { name: 'Cancel' })).toBeVisible()
  await expect(confirmDialog.getByRole('button', { name: 'Archive' })).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Back to editor' }).click()
  await expect(page.getByRole('button', { name: 'Choose files' })).toBeVisible()
  // The CSS reset clears button backgrounds; loaded after the utilities it left white text on white.
  const saveBackground = await page.getByRole('button', { name: 'Save', exact: true })
    .evaluate((button) => getComputedStyle(button).backgroundColor)
  expect(saveBackground).not.toBe('rgba(0, 0, 0, 0)')

  await page.evaluate(() => localStorage.removeItem('token'))
  await page.goto('/_login')
  await expect(page.getByLabel('Email')).toBeVisible()
  await expect(page.getByLabel('Password')).toBeVisible()
  await expect(page.getByLabel('6-digit authentication code or backup code')).toHaveCount(0)

  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('not my password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByText('Invalid email or password.')).toBeVisible()
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)

  // A draft is for its editors only, and the browser opens export links without the sign-in.
  const draft = 'ガイド/はじめに'
  expect(await page.evaluate(async (path) => {
    const response = await fetch('/api/pages', {
      method: 'POST',
      headers: { authorization: `Bearer ${localStorage.getItem('token')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path, title: 'はじめに', content: '下書きの本文', status: 'draft', locale: 'ja' }),
    })
    return response.ok
  }, draft)).toBe(true)
  await page.goto(`/${draft}`)
  await more.click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Markdown' }).click()
  expect((await download).suggestedFilename()).toBe('はじめに.md')
  await more.click()
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: 'Print' }).click()
  const printable = await popup
  await expect(printable.getByText('下書きの本文')).toBeVisible()
  await expect(printable.locator('html')).toHaveAttribute('lang', 'ja')
})

const japanesePage = `# 攻略チャートの読み方と、はじめて遊ぶ人が最初の一週間でやっておきたいことのまとめ

序盤は無理に先へ進まず、町の依頼を片付けて装備を整えます。[料理の一覧](/home)と \`fishing.toml\` も参考にしてください。

## おすすめの順番

1. 港町で釣り竿を受け取る
2. 市場で素材を売り、かばんを広げる

> 雨の日だけ現れる魚がいます。

| 場所 | 出現する時間 | 備考 |
| --- | --- | --- |
| 灯台の下 | 夜 | 満月の日は二倍 |

\`\`\`ts
// 天気ごとの出現率
export const rate = (weather: 'rain' | 'sun'): number => (weather === 'rain' ? 0.4 : 0.1)
\`\`\`

## とても長い見出しでも途中で切れずに折り返して最後まで読めることを確かめるための見出し

本文が続きます。
`

const violations = async (page: Page, tags: string[], part = 'html'): Promise<string[]> => {
  const { violations: found } = await new AxeBuilder({ page }).include(part).withTags(tags).analyze()
  return found.flatMap((rule) => rule.nodes.map((node) => `${rule.id} ${node.target.join(' ')}: ${node.any[0]?.message ?? rule.help}`))
}

test('every theme is readable, and the default one looks as it did', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/_login')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)

  const send = (method: string, url: string, body: unknown): Promise<boolean> => page.evaluate(async ([method, url, body]) => {
    const headers = { authorization: `Bearer ${localStorage.getItem('token')}`, 'content-type': 'application/json' }
    return (await fetch(url!, { method, headers, body })).ok
  }, [method, url, JSON.stringify(body)] as const)
  const show = async (preset: string, mode: 'light' | 'dark', path: string): Promise<void> => {
    expect(await send('PUT', '/api/admin/settings', { themePreset: preset })).toBe(true)
    await page.evaluate((mode) => localStorage.setItem('kawaii-wiki.ts:theme', mode), mode)
    await page.goto(path)
    await expect.poll(() => page.locator('html').getAttribute('data-theme-preset')).toBe(preset)
    await page.evaluate(() => document.fonts.ready)
  }
  expect(await send('POST', '/api/pages', { path: 'guide/chart', title: '攻略チャートの読み方', content: japanesePage, locale: 'ja' })).toBe(true)

  const problems: string[] = []
  const check = async (where: string, tags: string[]): Promise<void> => {
    problems.push(...(await violations(page, tags)).map((problem) => `${where}: ${problem}`))
  }
  const heading = page.getByRole('heading', { name: 'おすすめの順番' })

  for (const mode of ['light', 'dark'] as const) {
    for (const [device, viewport] of [['desktop', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(viewport)
      await show('classic', mode, '/guide/chart')
      await expect(heading).toBeVisible()
      await expect.soft(page).toHaveScreenshot(`classic-${mode}-${device}.png`, {
        animations: 'disabled',
        maxDiffPixelRatio: 0.02,
        // The day the test runs, and how often the page was read.
        mask: [page.locator('time'), page.locator('[data-volatile]')],
      })
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const path of ['/guide/chart', '/_search?q=E2E', '/_edit/guide/chart', '/_edit/guide/chart?view=settings', '/_new', '/_changes', '/_history/guide/chart', '/_admin']) {
      await show('classic', mode, path)
      await expect(page.locator('main h1, main h2, main form').first()).toBeVisible({ timeout: 15_000 })
      await check(`${path} ${mode}`, ['wcag2a', 'wcag2aa', 'wcag21aa'])
    }
    for (const preset of ['kawaii', 'pop', 'minimal', 'gamer']) {
      await show(preset, mode, '/guide/chart')
      await expect(heading).toBeVisible()
      await check(`${preset} ${mode}`, ['wcag2aa'])
    }
  }
  expect([...new Set(problems)]).toEqual([])
})

test('the text of an attachment is found, and administrators see what could not be read', async ({ page }) => {
  await page.goto('/_login')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)

  const headers = { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` }
  const upload = async (name: string, mimeType: string, bytes: Uint8Array): Promise<string> => {
    const response = await page.request.post('/api/assets', { headers, multipart: { file: { name, mimeType, buffer: Buffer.from(bytes) } } })
    expect(response.ok()).toBe(true)
    return (await response.json() as { url: string }).url
  }
  const links = [
    await upload('contract.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docxFile({ paragraphs: ['業務委託契約書の第三条'] })),
    await upload('scan.pdf', 'application/pdf', pdfFile({ pages: [''] })),
  ]
  const created = await page.request.post('/api/pages', {
    headers,
    data: { path: 'legal/contracts', title: 'Contracts', content: links.map((url) => `[file](${url})`).join(' '), status: 'verified' },
  })
  expect(created.ok()).toBe(true)

  await page.goto('/_admin#attachment-text')
  const scan = page.getByRole('row', { name: /scan\.pdf/ })
  await expect(async () => {
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(scan).toContainText('No text', { timeout: 1_000 })
    await expect(page.getByRole('row', { name: /contract\.docx/ })).toContainText('Searchable', { timeout: 1_000 })
  }).toPass({ timeout: 25_000 })
  expect(await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'])).toEqual([])
  await scan.getByRole('button', { name: 'Read scan.pdf again' }).click()
  await expect(scan).toContainText('Waiting')

  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/_search?q=委託契約')
  await page.getByRole('button', { name: 'Attachments', exact: true }).click()
  await page.getByRole('combobox', { name: 'File type' }).selectOption('docx')
  const result = page.getByRole('option', { name: /contract\.docx/ })
  await expect(result).toContainText('Attachment of “Contracts”')
  await expect(result.locator('mark')).toHaveText('委託契約')
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  expect(await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main')).toEqual([])
  await result.click()
  await expect(page).toHaveURL(/\/legal\/contracts#attachments$/)
})

test('on a phone the text is on the first screen, and the settings are a step away by keyboard', async ({ page }) => {
  await page.goto('/_login')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/_edit/e2e-release-page')

  const text = page.getByRole('textbox', { name: 'Content editor' })
  await expect(text).toBeInViewport()
  await text.focus()
  await page.keyboard.type('Draft from the phone. ')

  // The settings open as a step of their own. Going back returns to the draft.
  await page.getByRole('button', { name: 'Page settings' }).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/view=settings/)
  await expect(page.getByRole('heading', { name: 'Page settings' })).toBeFocused()
  await expect(text).toBeHidden()
  await page.goBack()
  await expect(page).not.toHaveURL(/view=settings/)
  await expect(text).toContainText('Draft from the phone.')
  await expect(page.getByRole('heading', { name: 'E2E Release Page', level: 1 })).toBeFocused()
})

test('a Base is made in the text of a page and filled in with the keyboard', async ({ page }) => {
  await page.goto('/_login')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)
  const headers = { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` }
  const created = await page.request.post('/api/pages', { headers, data: { path: 'year-plan', title: 'Year plan', content: 'What we do.\n', status: 'verified' } })
  expect(created.ok()).toBe(true)

  await page.goto('/_edit/year-plan')
  await page.locator('[contenteditable=true]').click()
  await page.keyboard.press('Control+End')
  await page.getByRole('button', { name: 'Base', exact: true }).click()
  await page.getByLabel('Name', { exact: true }).fill('Tasks')
  await page.getByRole('button', { name: 'Insert', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(/\/year-plan$/)

  const tasks = page.getByRole('region', { name: 'Tasks' })
  const newRow = tasks.getByRole('textbox', { name: 'New row' })
  for (const title of ['Paint the fence', 'Buy paint']) {
    await newRow.fill(title)
    await page.keyboard.press('Enter')
    await expect(tasks.getByRole('link', { name: title })).toBeVisible()
    await expect(newRow).toBeFocused()
  }

  // From the title to the status, choose the second one, and come back to the cell.
  await tasks.getByRole('link', { name: 'Paint the fence' }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Status' }).getByRole('searchbox')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const status = tasks.getByRole('button', { name: /Status.*Paint the fence.*In progress/ })
  await expect(status).toBeFocused()
  expect(await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main')).toEqual([])

  // The same rows as a board, where a card is dragged into another column.
  await tasks.getByRole('button', { name: 'Add a view' }).click()
  await page.getByLabel('Layout').selectOption('board')
  await page.getByRole('dialog').getByRole('button', { name: 'Add a view' }).click()
  const column = (name: string) => tasks.getByRole('region', { name, exact: true })
  await expect(column('In progress').getByRole('listitem')).toHaveCount(1)
  await column('To do').getByRole('listitem').dragTo(column('Done'))
  await expect(column('Done').getByRole('listitem')).toContainText('Buy paint')
  expect(await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main')).toEqual([])

  // A row is a page with its values, and the narrow screen loses nothing.
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/year-plan/paint-the-fence')
  await expect(page.getByRole('heading', { name: 'Paint the fence', level: 1 })).toBeVisible()
  await expect(page.getByRole('main')).toContainText('In progress')
  await page.goto('/year-plan')
  await expect(tasks).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  expect(await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main')).toEqual([])
})

test('every screen of a Base passes the accessibility checks, light and dark', async ({ page }) => {
  test.setTimeout(240_000)
  // A control that is gone or renamed fails here, and not after the whole time of the test.
  page.setDefaultTimeout(15_000)
  await page.goto('/_login')
  await page.getByLabel('Email').fill('owner@example.com')
  await page.getByLabel('Password').fill('correct horse battery staple')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/_login/)
  const headers = { authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` }
  const send = async (method: 'post' | 'put' | 'patch' | 'get', url: string, data?: unknown): Promise<any> => {
    const answer = await page.request[method](url, { headers, ...(data === undefined ? {} : { data }) })
    expect(answer.ok(), `${method} ${url} ${await answer.text()}`).toBe(true)
    return await answer.json()
  }

  // A Base with one property of each kind that has a look of its own, and one view of each layout.
  await send('post', '/api/pages', { path: 'catalogue', title: 'Catalogue', content: 'Everything we keep.\n', status: 'verified' })
  const colours = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red']
  const options = colours.map((color) => ({ id: color, name: `The ${color} one`, color }))
  const { base } = await send('post', '/api/bases', {
    page: 'catalogue', name: 'Things',
    properties: [
      { name: 'Status', type: 'status', config: { options: options.map((option, index) => ({ ...option, group: ['todo', 'in_progress', 'done'][index % 3] })) } },
      { name: 'Colour', type: 'select', config: { options } },
      { name: 'Colours', type: 'multi_select', config: { options } },
      { name: 'Due', type: 'date' },
      { name: 'Count', type: 'number' },
      { name: 'Note', type: 'text' },
      { name: 'Story', type: 'long_text' },
      { name: 'Done', type: 'checkbox' },
      { name: 'Site', type: 'url' },
      { name: 'Mail', type: 'email' },
      { name: 'Phone', type: 'phone' },
      { name: 'Keeper', type: 'person' },
      { name: 'See also', type: 'page' },
      { name: 'Made', type: 'created_at' },
    ],
  })
  const { property: double } = await send('post', `/api/bases/${base.id}/properties`, { name: 'Double', type: 'formula', config: { formula: { expression: 'prop("Count") * 2' } }, expectedVersion: base.schemaVersion })
  expect(double).toBeTruthy()
  const id = (name: string): string => base.properties.find((property: { name: string }) => property.name === name).id
  const today = new Date().toISOString().slice(0, 10)
  for (const [index, color] of colours.entries()) {
    await send('post', `/api/bases/${base.id}/rows`, {
      title: `Thing ${index + 1}`,
      values: {
        [id('Status')]: color, [id('Colour')]: color, [id('Colours')]: [color, colours[(index + 1) % colours.length]],
        [id('Due')]: { start: today }, [id('Count')]: index, [id('Note')]: 'A short note', [id('Story')]: 'A longer story', [id('Done')]: index % 2 === 0 ? true : null,
        [id('Site')]: 'https://example.com', [id('Mail')]: 'keeper@example.com', [id('Phone')]: '+81 3 0000 0000',
      },
    })
  }
  const views: [string, string, Record<string, unknown>][] = [
    ['Board', 'board', { groupBy: [id('Status')] }],
    ['List', 'list', {}],
    ['Gallery', 'gallery', {}],
    ['Calendar', 'calendar', { date: id('Due') }],
    ['Timeline', 'timeline', { date: id('Due') }],
    ['Chart', 'chart', { groupBy: [id('Colour')] }],
    ['Form', 'form', { form: { fields: ['Status', 'Colour', 'Colours', 'Due', 'Count', 'Note', 'Story', 'Done', 'Site', 'Mail', 'Phone'].map((name) => ({ property: id(name), help: `About ${name}` })) } }],
    ['Grouped', 'table', { groupBy: [id('Colour')], aggregates: [{ property: id('Count'), function: 'sum' }] }],
  ]
  let formView = ''
  for (const [name, type, config] of views) {
    const made = await send('post', `/api/bases/${base.id}/views`, { name, type, config })
    if (type === 'form') formView = made.view.id
  }

  const found = new Map<string, string>()
  const scan = async (screen: string, part: string): Promise<void> => {
    // A panel or dialog that is still fading in is not yet as it will be read. On a slow machine
    // the fade may not even have started, so its class is waited for first.
    await expect(page.locator('[class*="-enter-active"]')).toHaveCount(0)
    await page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity).map((animation) => animation.finished.catch(() => null))))
    for (const what of await violations(page, ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'], part)) {
      if (!found.has(what)) found.set(what, screen)
    }
  }

  const things = page.getByRole('region', { name: 'Things', exact: true })
  const tabs = things.getByRole('navigation', { name: 'Views' })
  const dialog = page.getByRole('dialog').last()
  const close = async (): Promise<void> => {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  const opened = async (screen: string, opener: Locator): Promise<void> => {
    // By keyboard, as these are to work for those who have no mouse.
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await scan(screen, '[role=dialog]')
  }
  const show = async (name: string): Promise<void> => {
    await tabs.getByRole('button', { name, exact: true }).click()
    await expect(tabs.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'true')
    await expect(things.locator('[aria-busy=true]')).toHaveCount(0)
  }

  const everyScreen = async (theme: string): Promise<void> => {
    await page.goto('/catalogue')
    await expect(things.getByRole('link', { name: 'Thing 1', exact: true })).toBeVisible()
    await scan(`${theme} table`, 'main')
    for (const [name] of views) {
      await show(name)
      await scan(`${theme} ${name}`, 'main')
    }
    await show('Table')

    for (const panel of ['Filter', 'Sort', 'Group', 'Properties']) {
      await opened(`${theme} ${panel} panel`, things.getByRole('button', { name: new RegExp(`^${panel}([^a-z].*)?$`) }))
      const add = dialog.getByRole('button', { name: /^Add a (condition|filter|sort)/ }).first()
      if (await add.count()) {
        await add.click()
        await scan(`${theme} ${panel} panel with a choice`, '[role=dialog]')
      }
      await close()
      const reset = things.getByRole('button', { name: 'Reset', exact: true })
      if (await reset.count()) await reset.click()
    }

    const more = things.getByRole('button', { name: 'More actions for Things' })
    await opened(`${theme} menu of the Base`, more)
    await close()
    for (const item of ['Export', 'Import', 'Templates', 'Automations']) {
      await more.click()
      await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^${item}`) }).click()
      await expect(dialog.getByRole('heading').first()).toBeVisible()
      await scan(`${theme} ${item}`, '[role=dialog]')
      const add = dialog.getByRole('button', { name: /^(New template|New automation|Add a template|Add an automation)/ })
      if (await add.count()) {
        await add.first().click()
        await scan(`${theme} a new one in ${item}`, '[role=dialog]')
      }
      await close()
    }

    await opened(`${theme} menu of a view`, tabs.getByRole('button', { name: 'Table', exact: true }))
    await close()
    await opened(`${theme} a new view`, tabs.getByRole('button', { name: 'Add a view' }))
    await close()

    // The header of a column: its menu, what it is, who sees it, and a new one.
    await opened(`${theme} menu of a column`, things.getByRole('columnheader', { name: /Colour$/ }).getByRole('button').first())
    await dialog.getByRole('button', { name: /^Edit the property/ }).click()
    await expect(dialog.getByRole('heading').first()).toBeVisible()
    await scan(`${theme} edit a property`, '[role=dialog]')
    await close()
    await things.getByRole('columnheader', { name: /Count$/ }).getByRole('button').first().click()
    await dialog.getByRole('button', { name: /^Who can see this/ }).click()
    await expect(dialog.getByRole('heading').first()).toBeVisible()
    await scan(`${theme} who sees a property`, '[role=dialog]')
    await close()
    await opened(`${theme} a new property`, things.getByRole('button', { name: 'Add a property' }).first())
    for (const type of ['formula', 'relation', 'rollup', 'button', 'select']) {
      const choice = dialog.getByLabel('Type', { exact: true })
      if (!await choice.locator(`option[value=${type}]`).count()) continue
      await choice.selectOption(type)
      await scan(`${theme} a new ${type} property`, '[role=dialog]')
    }
    await close()

    // The cells that open something of their own.
    for (const name of ['Status', 'Colours', 'Due', 'Keeper', 'See also']) {
      await opened(`${theme} the cell of ${name}`, things.getByRole('button', { name: new RegExp(`^Edit ${name} of Thing 1:`) }).first())
      await close()
    }
    await opened(`${theme} menu of a row`, things.getByRole('button', { name: 'More actions for Thing 1', exact: true }))
    await close()
    await things.getByRole('checkbox', { name: 'Select Thing 1' }).check()
    await scan(`${theme} a chosen row`, 'main')
    await opened(`${theme} set a property of chosen rows`, things.getByRole('button', { name: 'Set a property' }))
    await close()
    await things.getByRole('button', { name: 'Clear the selection' }).click()
    await opened(`${theme} a row beside the table`, things.getByRole('link', { name: 'Thing 1', exact: true }))
    await close()

    await page.goto('/catalogue/thing-1')
    await expect(page.getByRole('heading', { name: 'Thing 1', level: 1 })).toBeVisible()
    await expect(page.getByRole('main')).toContainText('A short note')
    await scan(`${theme} the page of a row`, 'main')
  }

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await everyScreen('light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveClass(/\bdark\b/)
  await everyScreen('dark')

  // The form as whoever has its link sees it, and what it says when something is missing.
  const { form } = await send('put', `/api/base-views/${formView}/form`, { audience: 'public' })
  await page.goto(`/_form/${form.token}`)
  await expect(page.getByRole('button', { name: /^(Send|Submit)/ })).toBeVisible()
  await scan('the public form', 'main')
  await page.getByRole('button', { name: /^(Send|Submit)/ }).click()
  await scan('the public form with an answer missing', 'main')

  expect([...found].map(([what, screen]) => `[${screen}] ${what}`)).toEqual([])
})

test('a page is submitted, approved by someone else, and no longer verified after an edit', async ({ page, request }) => {
  const send = async (method: string, path: string, token: string | null, data?: unknown) => {
    const response = await request.fetch(path, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true)
    return await response.json()
  }
  const signIn = async (token: string): Promise<void> => {
    await page.goto('/_login')
    await page.evaluate((value) => localStorage.setItem('token', value), token)
  }
  const fitsTheScreen = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth
    // Nothing is cut off either: a table that is wider scrolls.
    && [...document.querySelectorAll('main table')].every((table) => {
      const box = table.parentElement!
      return box.scrollWidth <= box.clientWidth || getComputedStyle(box).overflowX === 'auto'
    }))

  const owner = await send('POST', '/api/auth/login', null, { email: 'owner@example.com', password: 'correct horse battery staple' })
  const reviewer = await send('POST', '/api/auth/register', null, { email: 'reviewer@example.com', name: 'E2E Reviewer', password: 'correct horse battery staple' })
  await send('PUT', '/api/admin/users/role', owner.token, { userId: reviewer.user.id, role: 'editor' })
  await send('POST', '/api/pages', owner.token, { path: 'reviewed', title: 'Reviewed Page', content: 'First version', status: 'verified' })
  await send('PUT', '/api/admin/settings', owner.token, { themePreset: 'classic' })
  const badge = page.locator('article header')
  const barriers = async () => {
    // Colours are only right once a dialog has faded in.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
    return await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main, [role="dialog"]')
  }

  await signIn(owner.token)
  await page.goto('/reviewed')
  await page.getByText('More actions', { exact: true }).click()
  await page.getByRole('button', { name: 'Submit for review' }).click()
  const submission = page.getByRole('dialog', { name: 'Submit for review' })
  await submission.getByLabel('E2E Reviewer').check()
  await submission.getByRole('button', { name: 'Submit for review' }).click()
  await expect(badge.getByText('In review')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)

  await signIn(reviewer.token)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/_reviews')
  await expect(page.getByRole('main').getByRole('link', { name: 'Reviewed Page' })).toBeVisible()
  expect(await barriers()).toEqual([])
  await page.getByRole('main').getByRole('link', { name: 'Reviewed Page' }).click()
  const approve = page.getByRole('region', { name: 'Review' }).getByRole('button', { name: 'Approve', exact: true })
  await expect(approve).toBeVisible()
  expect(await fitsTheScreen()).toBe(true)
  expect(await barriers()).toEqual([])
  // The dialog works with the keyboard, and gives the focus back.
  await approve.press('Enter')
  const decision = page.getByRole('dialog', { name: 'Approve' })
  await expect(decision.getByLabel('Comment (optional)')).toBeFocused()
  expect(await barriers()).toEqual([])
  await page.keyboard.press('Escape')
  await expect(approve).toBeFocused()
  await approve.press('Enter')
  await decision.getByRole('button', { name: 'Approve' }).click()
  await expect(badge.getByText('Verified')).toBeVisible()

  await send('PUT', '/api/page?path=reviewed', owner.token, { content: 'Second version' })
  await page.goto('/reviewed')
  await expect(badge.getByText('Changed since review')).toBeVisible()
  await expect(badge.getByText('Verified')).toHaveCount(0)
  await page.getByRole('link', { name: 'Show the reviewed version' }).click()
  await expect(page).toHaveURL(/\?revision=/)
  await expect(page.getByRole('combobox', { name: /^From/ })).toHaveValue(new URL(page.url()).searchParams.get('revision')!)
  await expect(page.locator('del')).toHaveText('First')

  await signIn(owner.token)
  await page.goto('/_admin#reviews')
  await expect(page.getByRole('link', { name: 'Reviewed Page' })).toBeVisible()
  expect(await fitsTheScreen()).toBe(true)
  expect(await barriers()).toEqual([])
  await page.goto('/_admin#review-policies')
  await expect(page.getByRole('heading', { name: 'New review policy' })).toBeVisible()
  expect(await fitsTheScreen()).toBe(true)
  expect(await barriers()).toEqual([])
})

test('a space is created, gets a member, and takes pages out of the sight of others', async ({ browser, request }) => {
  const send = async (method: string, path: string, token: string | null, data?: unknown) => {
    const response = await request.fetch(path, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true)
    return await response.json()
  }
  const signedIn = async (token: string): Promise<Page> => {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4100', viewport: { width: 1280, height: 900 } })
    await context.addInitScript((value) => localStorage.setItem('token', value), token)
    return await context.newPage()
  }
  const isUsable = async (view: Page): Promise<void> => {
    await expect.poll(() => view.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
    expect(await view.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
    expect(await violations(view, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main, [role="dialog"]')).toEqual([])
  }

  const owner = await send('POST', '/api/auth/login', null, { email: 'owner@example.com', password: 'correct horse battery staple' })
  const reader = await send('POST', '/api/auth/register', null, { email: 'space-reader@example.com', name: 'E2E Reader', password: 'correct horse battery staple' })
  for (const [path, title] of [['plans/launch', 'Launch plan'], ['plans/launch/budget', 'Launch budget']]) {
    await send('POST', '/api/pages', owner.token, { path, title, content: 'Text', status: 'verified' })
  }

  const admin = await signedIn(owner.token)
  await admin.goto('/_spaces')
  await admin.getByRole('button', { name: 'Create space' }).click()
  const creation = admin.getByRole('dialog', { name: 'Create space' })
  await creation.getByLabel('Name').fill('Secret plans')
  await expect(creation.getByText('start with /secret-plans/')).toBeVisible()
  await creation.getByLabel('Members only').check()
  await isUsable(admin)
  await creation.getByRole('button', { name: 'Create space' }).click()
  await expect(admin).toHaveURL(/\/_spaces\/secret-plans$/)
  await expect(admin.getByText('No pages in this space yet')).toBeVisible()

  // The reader has the pages open while they move away.
  const guest = await signedIn(reader.token)
  await guest.goto('/plans/launch/budget')
  await expect(guest.getByRole('heading', { name: 'Launch budget', level: 1 })).toBeVisible()
  await expect(guest.getByRole('navigation').getByText('Secret plans')).toHaveCount(0)

  await admin.goto('/plans/launch')
  await admin.getByText('More actions', { exact: true }).click()
  await admin.getByRole('button', { name: 'Move', exact: true }).click()
  const move = admin.getByRole('dialog', { name: 'Move page' })
  await move.getByLabel('Space').selectOption({ label: 'Secret plans' })
  await expect(move.getByLabel('Also move the 1 page below')).toBeChecked()
  await expect(move.getByText('can no longer read it.').first()).toBeVisible()
  await isUsable(admin)
  await move.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(admin).toHaveURL(/\/secret-plans\/launch$/)
  await expect(guest.getByRole('heading', { name: 'Launch budget', level: 1 })).toHaveCount(0)

  // A Base in the space tells nothing to somebody outside, also where a page for everybody shows its view.
  const { base } = await send('POST', '/api/bases', owner.token, { page: 'secret-plans/launch', name: 'Suppliers' })
  await send('POST', `/api/bases/${base.id}/rows`, owner.token, { title: 'Falcon supplier' })
  await send('POST', '/api/pages', owner.token, { path: 'suppliers', title: 'Supplier overview', content: `\`\`\`base\nview: ${base.views[0].id}\n\`\`\``, status: 'verified' })
  await guest.goto('/suppliers')
  await expect(guest.getByRole('main').getByText('This Base was deleted, or you do not have access to it.')).toBeVisible()
  await expect(guest.getByRole('main')).not.toContainText('Falcon')

  // As a member the reader gets the space at once, on a phone too.
  await admin.goto('/_spaces/secret-plans?section=members')
  await admin.getByLabel('Person or group').selectOption({ label: 'E2E Reader' })
  await admin.getByRole('button', { name: 'Add member' }).click()
  await expect(admin.getByLabel('Role of E2E Reader')).toHaveValue('viewer')
  // The last person with full access stays, and the page says why.
  await admin.getByLabel('Role of E2E Owner').selectOption('viewer')
  await expect(admin.getByRole('alert')).toContainText('at least one person with full access')
  await expect(admin.getByLabel('Role of E2E Owner')).toHaveValue('full')
  await guest.setViewportSize({ width: 320, height: 720 })
  await guest.goto('/_spaces')
  await guest.getByRole('main').getByRole('link', { name: 'Secret plans' }).click()
  await expect(guest.getByRole('main').getByRole('link', { name: 'Launch budget' })).toBeVisible()
  await expect(guest.getByRole('button', { name: 'Settings' })).toHaveCount(0)
  await isUsable(guest)
  await guest.goto('/suppliers')
  await expect(guest.getByRole('link', { name: 'Falcon supplier', exact: true })).toBeVisible()

  await admin.setViewportSize({ width: 320, height: 720 })
  await admin.emulateMedia({ colorScheme: 'dark' })
  for (const path of ['/_spaces', '/_spaces/secret-plans?section=members', '/_spaces/secret-plans?section=settings', '/_admin#spaces']) {
    await admin.goto(path)
    await expect(admin.getByRole('main').getByRole('heading', { level: path.startsWith('/_admin') ? 2 : 1 }).first()).toBeVisible()
    await isUsable(admin)
    await admin.evaluate(() => { document.documentElement.style.fontSize = '200%' })
    expect(await admin.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  }
})

test('an archive is previewed, imported and rolled back from the administration', async ({ page, request }) => {
  const { token } = await (await request.post('/api/auth/login', { data: { email: 'owner@example.com', password: 'correct horse battery staple' } })).json() as { token: string }
  const importedPage = async (): Promise<number> =>
    (await request.get('/api/page?path=archive/start', { headers: { authorization: `Bearer ${token}` } })).status()
  const barriers = async () => {
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
    return await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main, [role="dialog"]')
  }
  await page.goto('/_login')
  await page.evaluate((value) => localStorage.setItem('token', value), token)
  await page.goto('/_admin#migrations')

  await page.getByRole('button', { name: 'New import job' }).click()
  await page.getByLabel('Source', { exact: true }).selectOption('markdown-zip')
  await page.getByText('Name, folder, conflicts and status').click()
  await page.getByLabel('Name', { exact: true }).fill('Old notes')
  await page.getByLabel('Folder for the pages').fill('archive')
  await page.getByLabel('ZIP archive').setInputFiles({
    name: 'notes.zip', mimeType: 'application/zip',
    buffer: Buffer.from(zipOf({ 'start.md': '# Start\n\n![Logo](logo.png) [Next](next.md)', 'next.md': '# Next', 'logo.png': PNG, 'tool.exe': 'x' })),
  })
  expect(await barriers()).toEqual([])
  await page.getByRole('button', { name: 'Create import job' }).click()
  await expect(page.getByRole('heading', { name: 'Old notes' })).toBeFocused()

  // The file is sent, checked and previewed without being asked, and nothing is written.
  await expect(page.getByText('Nothing has been written yet.')).toBeVisible()
  await expect(page.getByRole('table', { name: 'Changes to the wiki' }).getByRole('row', { name: /^Pages 2 2 New 2/ })).toBeVisible()
  const items = page.getByRole('list', { name: 'Pages and files' })
  await expect(items.getByRole('listitem').filter({ hasText: 'tool.exe' })).toContainText('Not supported')
  expect(await importedPage()).toBe(404)

  await page.setViewportSize({ width: 320, height: 720 })
  await page.getByRole('button', { name: 'Change next' }).click()
  const change = page.getByRole('dialog', { name: 'Change next' })
  expect(await barriers()).toEqual([])
  await change.getByLabel('Path').fill('archive/second')
  await change.getByRole('button', { name: 'Save' }).click()
  await expect(items.getByRole('listitem').filter({ hasText: 'archive/second' })).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)

  await page.getByRole('button', { name: 'Import into the wiki' }).click()
  const confirm = page.getByRole('dialog', { name: 'Import into the wiki' })
  await expect(confirm.getByRole('button', { name: 'Import into the wiki' })).toBeDisabled()
  await confirm.getByLabel('There is a current backup of this wiki').check()
  await confirm.getByRole('button', { name: 'Import into the wiki' }).click()
  await expect(page.getByText('Imported, some content simplified')).toBeVisible()
  expect(await importedPage()).toBe(200)

  // The pages arrive as drafts, and are published together from the checks.
  await page.getByRole('button', { name: 'Publish 2 draft pages' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Publish 2 draft pages' }).click()
  await expect(page.getByText('Published 2 pages.')).toBeVisible()
  expect(await barriers()).toEqual([])
  const report = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Report for the team (HTML)' }).click()
  expect((await report).suggestedFilename()).toMatch(/^import-.*\.html$/)

  await page.getByRole('button', { name: 'All import jobs' }).click()
  await page.getByRole('button', { name: 'New import job' }).click()
  await page.getByLabel('Source', { exact: true }).selectOption('markdown-zip')
  await page.getByLabel('Newer version of').selectOption({ index: 1 })
  await expect(page.getByLabel('Newer version of').locator('option:checked')).toHaveText(/^\s*Old notes, .*, 2 pages\s*$/)
  await expect(page.getByLabel('Folder for the pages')).toHaveValue('archive')
  expect(await barriers()).toEqual([])
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Old notes' }).click()

  await page.getByRole('button', { name: 'Roll back import' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Roll back import' }).click()
  await expect(page.getByText('Rolled back in full')).toBeVisible()
  expect(await importedPage()).toBe(404)
  expect(await barriers()).toEqual([])
})

test('comments stay with their text, are answered on a phone, and are attached again by keyboard', async ({ page, request }) => {
  test.setTimeout(90_000)
  const send = async (method: string, path: string, token: string | null, data?: unknown) => {
    const response = await request.fetch(path, { method, data, headers: token ? { authorization: `Bearer ${token}` } : {} })
    expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true)
    return await response.json()
  }
  const signIn = async (token: string): Promise<void> => {
    await page.goto('/_login')
    await page.evaluate((value) => localStorage.setItem('token', value), token)
  }
  const barriers = async (): Promise<string[]> => {
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
    return await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main, [role="dialog"]')
  }
  const rollback = 'The rollback takes about ten minutes on a quiet day.'
  const content = `Every release is built twice.\n\n## Rollback\n\n${rollback}\n\n- Ask the operator\n- Tell the support team\n`

  const owner = await send('POST', '/api/auth/login', null, { email: 'owner@example.com', password: 'correct horse battery staple' })
  const reader = await send('POST', '/api/auth/register', null, { email: 'commenter@example.com', name: 'Rita Reader', password: 'correct horse battery staple' })
  await send('POST', '/api/pages', owner.token, { path: 'commented', title: 'Commented Page', content, status: 'verified' })
  const rail = page.getByRole('toolbar', { name: 'Comments beside the text' })
  const beside = page.getByRole('dialog', { name: 'Comments on this passage' })
  const list = page.locator('#comments')

  // Select words, and name somebody who may read the page.
  await signIn(owner.token)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/commented')
  await expect(rail).toBeVisible()
  await page.getByText(rollback).evaluate((element) => {
    const text = element.firstChild as Text
    const range = document.createRange()
    range.setStart(text, text.data.indexOf('about ten minutes'))
    range.setEnd(text, text.data.indexOf('about ten minutes') + 'about ten minutes'.length)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
  })
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  const field = beside.getByRole('textbox', { name: 'Comment body' })
  await expect(field).toBeFocused()
  await expect(beside.getByText('about ten minutes')).toBeVisible()
  await page.keyboard.type('Is it still ten, @Rit')
  await expect(beside.getByRole('option', { name: '@Rita Reader' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('Is it still ten, @Rita Reader ')
  expect(await barriers()).toEqual([])
  await page.keyboard.press('Control+Enter')
  await expect(beside.getByRole('link', { name: '@Rita Reader' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(beside).toHaveCount(0)
  await expect(rail.getByRole('button', { name: `1 comment on: ${rollback}` })).toBeFocused()

  // The arrow keys go from block to block.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()
  await page.keyboard.type('Who is that at night?')
  await page.keyboard.press('Control+Enter')
  await expect(rail.getByRole('button', { name: '1 comment on: Ask the operator' })).toBeVisible()

  // The person who was named comes from the notification, on a phone.
  await signIn(reader.token)
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/home')
  const { notifications } = await send('GET', '/api/notifications', reader.token)
  expect(notifications).toHaveLength(1)
  await page.goto(`/commented#comment-${notifications[0].payload.commentId}`)
  await expect(beside.getByText('Is it still ten,')).toBeVisible()
  await beside.getByRole('button', { name: 'Reply' }).click()
  await beside.getByRole('textbox', { name: 'Reply' }).fill('Measured last week: yes.')
  await beside.getByRole('button', { name: 'Reply' }).click()
  await expect(beside.getByText('Measured last week: yes.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  expect(await barriers()).toEqual([])

  // The text goes. The thread stays with its quote, until somebody chooses a new place.
  await send('PUT', '/api/page?path=commented', owner.token, { content: content.replace(rollback, 'See the handbook.').replace('Ask the', 'First, ask the') })
  await signIn(owner.token)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/commented')
  await expect(rail.getByRole('button', { name: '1 comment on: First, ask the operator' })).toBeVisible()
  await expect(list.getByRole('heading', { name: 'Text no longer on the page' })).toBeVisible()
  await expect(list.getByRole('blockquote').filter({ hasText: 'about ten minutes' })).toBeVisible()
  await list.getByRole('button', { name: 'Attach again' }).press('Enter')
  const places = page.getByRole('toolbar', { name: 'Blocks to attach the comment to' })
  await expect(places.locator('button:focus')).toHaveCount(1)
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(places.getByRole('button', { name: 'Attach here: See the handbook.' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(list.getByRole('heading', { name: 'Text no longer on the page' })).toHaveCount(0)
  await expect(list.getByText('Measured last week: yes.')).toBeVisible()

  // The editor shows the same threads at the same text, also while the text is changed.
  await page.goto('/_edit/commented')
  await page.getByRole('button', { name: 'Comments (2)' }).click()
  const editorList = page.getByRole('region', { name: 'Comments' })
  await expect(editorList.getByRole('button', { name: 'Show in the text' })).toHaveCount(2)
  const editorWidth = () => page.getByRole('textbox', { name: 'Content editor' }).evaluate((element) => element.getBoundingClientRect().width)
  expect(await editorWidth()).toBeGreaterThan(500)
  // Enlarged text needs the width that the comments take beside it.
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  expect(await editorWidth()).toBeGreaterThan(500)
  await page.evaluate(() => { document.documentElement.style.fontSize = '' })
  await page.getByRole('textbox', { name: 'Content editor' }).getByText('See the handbook.').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Delete')
  await expect(editorList.getByRole('heading', { name: 'Text no longer on the page' })).toBeVisible()

  // A comment on words that are not saved yet waits for them, and goes on where they are after Save.
  await page.keyboard.type('Read the handbook, then the handbook of the proxy.')
  for (let step = 0; step < ' of the proxy.'.length; step += 1) await page.keyboard.press('ArrowLeft')
  for (let step = 0; step < 'the handbook'.length; step += 1) await page.keyboard.press('Shift+ArrowLeft')
  await editorList.getByRole('button', { name: 'Comment at the cursor' }).click()
  await editorList.getByRole('textbox', { name: 'Comment body' }).fill('Which edition?')
  await editorList.getByRole('button', { name: 'Post comment' }).click()
  await expect(editorList.getByRole('alert')).toContainText('Save')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(beside.getByRole('textbox', { name: 'Comment body' })).toHaveValue('Which edition?')
  await beside.getByRole('button', { name: 'Post comment' }).click()
  await expect(beside.getByText('Which edition?')).toBeVisible()
  const { comments } = await send('GET', '/api/page/comments?path=commented', owner.token)
  expect(comments.at(-1)).toMatchObject({ body: 'Which edition?', anchor: { exact: 'the handbook', prefix: 'Read the handbook, then ' } })

  await page.goto('/commented')
  await list.getByRole('button', { name: 'Resolve' }).first().click()
  await expect(list.getByRole('button', { name: 'Resolved (1)' })).toBeVisible()
})

/** A stand-in for a Draw.io editor: it speaks the same protocol, and draws nothing. */
const drawioStandIn = `<!doctype html><button type="button">Save</button><script>
const reply = (message) => parent.postMessage(JSON.stringify(message), '*')
addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.action === 'export') reply({ event: 'export', data: 'data:image/png;base64,${Buffer.from(PNG).toString('base64')}' })
})
document.querySelector('button').onclick = () => reply({ event: 'save', xml: '<mxfile/>', exit: true })
reply({ event: 'init' })
</script>`

test('tables, columns, labels, cards and diagrams are read, printed and changed by keyboard', async ({ page, context, request }) => {
  test.setTimeout(180_000)
  // Nothing outside the wiki is asked for anything, except the two services an administrator names below.
  const outside: string[] = []
  const refused: string[] = []
  await context.route((url) => url.protocol !== 'data:' && url.protocol !== 'blob:' && url.hostname !== '127.0.0.1', async (route) => {
    const url = new URL(route.request().url())
    if (url.hostname === 'draw.test') return route.fulfill({ contentType: 'text/html', body: drawioStandIn })
    if (url.hostname === 'player.vimeo.com') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><p>player</p>' })
    outside.push(url.href)
    return route.abort()
  })
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) refused.push(message.text())
  })

  // The tests before this one can use up the sign-ins that a minute allows.
  let token = ''
  await expect.poll(async () => {
    const response = await request.post('/api/auth/login', { data: { email: 'owner@example.com', password: 'correct horse battery staple' } })
    if (response.ok()) ({ token } = await response.json() as { token: string })
    return response.status()
  }, { timeout: 75_000, intervals: [5_000] }).toBe(200)
  await page.goto('/_login')
  await page.evaluate((value) => localStorage.setItem('token', value), token)

  const picture = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 160 })
    const draw = canvas.getContext('2d')!
    draw.fillStyle = '#ffffff'
    draw.fillRect(0, 0, 320, 160)
    draw.strokeStyle = '#1e1e1e'
    draw.lineWidth = 3
    draw.strokeRect(20, 50, 110, 60)
    draw.strokeRect(190, 50, 110, 60)
    draw.beginPath()
    draw.moveTo(130, 80)
    draw.lineTo(190, 80)
    draw.stroke()
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'))
    const form = new FormData()
    form.set('file', new File([blob], 'flow.excalidraw.png', { type: 'image/png' }))
    const response = await fetch('/api/assets', { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('token')}` }, body: form })
    return (await response.json() as { url: string }).url
  })
  const content = [
    '## Plan',
    '',
    '<!-- kw:table v=1 widths=40,30,30 header=row,column bg=B3:yellow -->',
    '| Task | Owner | State |',
    '| --- | --- | --- |',
    '| Alpha | Rita | :status[Done]{color=green} |',
    '| Beta | Sam | < |',
    '',
    '<!-- kw:columns v=1 widths=2,1 -->',
    '',
    'Due on :date[2026-12-30].',
    '',
    '<!-- kw:column -->',
    '',
    `![Flow](${picture} "kw:excalidraw v=1")`,
    '',
    '<!-- /kw:columns -->',
    '',
    '```embed',
    'url: https://vimeo.com/76979871',
    'title: The talk',
    'display: frame',
    '```',
    '',
    '```embed',
    'url: https://unlisted.example/thing',
    'title: Somewhere else',
    'display: frame',
    '```',
    '',
  ].join('\n')
  const send = (method: string, url: string, body?: unknown): Promise<unknown> => page.evaluate(async ([method, url, body]) => {
    const headers = { authorization: `Bearer ${localStorage.getItem('token')}`, 'content-type': 'application/json' }
    const response = await fetch(url!, { method, headers, body })
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status}`)
    return response.json()
  }, [method, url, body === undefined ? undefined : JSON.stringify(body)] as const)
  await send('PUT', '/api/admin/settings', { themePreset: 'classic', drawioUrl: 'https://draw.test/', embedFrameHosts: ['player.vimeo.com'] })
  await send('POST', '/api/pages', { path: 'blocks', title: 'Blocks', content, status: 'verified' })

  const text = page.locator('.page-text .prose')
  const barriers = async (): Promise<string[]> => {
    // Colours that are still fading in are not yet what a reader sees.
    await expect.poll(() => page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
    return await violations(page, ['wcag2a', 'wcag2aa', 'wcag21aa'], 'main, [role="dialog"]')
  }
  const problems: string[] = []
  const fits = (): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
  const show = async (mode: 'light' | 'dark', width: number): Promise<void> => {
    await page.evaluate((mode) => localStorage.setItem('kawaii-wiki.ts:theme', mode), mode)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/blocks')
    await expect(text.getByRole('table')).toBeVisible()
    await expect.poll(() => text.locator('img.kw-diagram').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(320)
    await page.evaluate(() => document.fonts.ready)
  }
  const snapshot = (name: string) => expect.soft(text).toHaveScreenshot(name, { animations: 'disabled', maxDiffPixelRatio: 0.02 })

  await show('light', 1280)
  await expect(text.getByRole('rowheader', { name: 'Alpha' })).toBeVisible()
  await expect(text.getByRole('columnheader', { name: 'Owner' })).toBeVisible()
  await expect(text.locator('td[colspan="2"]')).toHaveText('Sam')
  const columns = await text.locator('.kw-column').evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top))
  expect(columns[0]).toBe(columns[1])
  // Only the allowed host is offered, and it is not asked for anything before the reader does.
  const load = text.getByRole('button', { name: 'Show player.vimeo.com here' })
  await expect(load).toBeVisible()
  await expect(text.getByRole('button', { name: /^Show .* here$/ })).toHaveCount(1)
  await expect(text.locator('iframe')).toHaveCount(0)
  problems.push(...await barriers())
  await snapshot('blocks-light.png')
  await load.press('Enter')
  await expect(text.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-presentation')
  await expect(page.frameLocator('.page-text iframe').getByText('player')).toBeVisible()

  await show('dark', 1280)
  problems.push(...await barriers())
  await snapshot('blocks-dark.png')

  await show('light', 320)
  const stacked = await text.locator('.kw-column').evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top))
  expect(stacked[1]).toBeGreaterThan(stacked[0]!)
  expect(await fits()).toBe(true)
  await snapshot('blocks-mobile.png')

  await show('light', 794)
  await page.emulateMedia({ media: 'print' })
  await expect(load).toBeHidden()
  await snapshot('blocks-print.png')
  await page.emulateMedia({ media: 'screen' })

  // The editor shows every block, and leaves the text as it was.
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/_edit/blocks')
  const editor = page.locator('.visual-editor')
  const save = page.getByRole('button', { name: 'Save', exact: true })
  await expect(editor.getByRole('table')).toBeVisible()
  await expect(page.getByText(/shown as Markdown source/)).toHaveCount(0)
  await editor.getByText('Due on').click()
  await page.keyboard.press('End')
  await page.keyboard.type('x')
  await expect(save).toBeEnabled()
  await page.keyboard.press('Backspace')
  await expect(save).toBeDisabled()

  // A table by keyboard: to the next cell, to the tools, a row, and back.
  await editor.getByRole('cell', { name: 'Rita' }).click()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Alt+F10')
  const tools = page.getByRole('toolbar', { name: 'Table tools' })
  await expect(tools.getByRole('button', { name: 'Add row above' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(editor.getByRole('row')).toHaveCount(4)
  problems.push(...await barriers())
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
  await page.keyboard.press('Control+z')
  await expect(editor.getByRole('row')).toHaveCount(3)
  await page.keyboard.press('Control+Shift+z')
  await expect(editor.getByRole('row')).toHaveCount(4)

  // A label from the "/" menu, on a new line.
  await editor.getByText('Due on').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/status')
  await expect(page.getByRole('option', { name: /Status label/ })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Label').fill('Review')
  problems.push(...await barriers())
  await dialog.getByLabel('Label').press('Enter')
  await expect(editor.locator('.kw-status', { hasText: 'Review' })).toBeVisible()

  // Excalidraw is loaded from the wiki itself, with its fonts.
  await page.getByRole('button', { name: 'Sketch (Excalidraw)' }).click()
  const canvas = dialog.locator('.diagram-host canvas').last()
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  // The middle of the canvas, clear of the panels of the tools.
  const area = (await canvas.boundingBox())!
  const [x, y] = [area.x + area.width / 2, area.y + area.height / 2]
  await canvas.click({ position: { x: area.width / 2, y: area.height / 2 } })
  await page.keyboard.press('r')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 160, y + 100, { steps: 5 })
  await page.mouse.up()
  problems.push(...await violations(page, ['wcag2a'], '[role="dialog"] > div:first-child'))
  await dialog.getByRole('button', { name: 'Save diagram' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(editor.locator('img[data-kw-diagram="excalidraw"]')).toHaveCount(2)

  // The sketch that was made can be opened again.
  const sketch = editor.locator('img[data-kw-diagram="excalidraw"][alt="Sketch"]')
  await sketch.click()
  await page.keyboard.press('Enter')
  await expect(canvas).toBeVisible({ timeout: 30_000 })
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Cancel' }).first().click()
  await expect(dialog).toHaveCount(0)

  // Draw.io runs on the host that the administrator named.
  await page.getByRole('button', { name: 'Diagram (Draw.io)' }).click()
  await page.frameLocator('.diagram-host iframe').getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(editor.locator('img[data-kw-diagram="drawio"]')).toHaveCount(1)

  await save.click()
  await expect.poll(async () => ((await send('GET', '/api/page?path=blocks')) as { page: { content: string } }).page.content).toContain('"kw:drawio v=1"')
  const saved = ((await send('GET', '/api/page?path=blocks')) as { page: { content: string } }).page.content
  // What was not touched is written as it was.
  for (const part of ['<!-- kw:table v=1 widths=40,30,30 header=row,column', '| Beta | Sam | < |', '<!-- kw:columns v=1 widths=2,1 -->', `![Flow](${picture} "kw:excalidraw v=1")`, 'url: https://unlisted.example/thing\ntitle: Somewhere else\ndisplay: frame']) {
    expect(saved).toContain(part)
  }
  expect(saved).toContain(':status[Review]')
  expect(saved).toMatch(/!\[Sketch\]\(\/assets\/[^ )]+\.excalidraw\.png "kw:excalidraw v=1"\)/)

  expect([...new Set(problems)]).toEqual([])
  expect(outside).toEqual([])
  expect(refused).toEqual([])
})

test('HTML that is pasted and a sketch that is opened in the editor run nothing', async ({ page, request }) => {
  test.setTimeout(150_000)
  let token = ''
  await expect.poll(async () => {
    const response = await request.post('/api/auth/login', { data: { email: 'owner@example.com', password: 'correct horse battery staple' } })
    if (response.ok()) ({ token } = await response.json() as { token: string })
    return response.status()
  }, { timeout: 75_000, intervals: [5_000] }).toBe(200)
  await page.goto('/_login')
  await page.evaluate((value) => localStorage.setItem('token', value), token)

  // A sketch whose file holds an element that Excalidraw would draw as a frame that runs its HTML.
  const sketch = await page.evaluate(async () => {
    const scene = JSON.stringify({ type: 'excalidraw', version: 2, source: 'e2e', appState: {}, files: {}, elements: [{
      id: 'frame', type: 'iframe', x: 0, y: 0, width: 400, height: 300, angle: 0, version: 1, versionNonce: 1, isDeleted: false,
      customData: { generationData: { status: 'done', html: '<p>from the file</p>' } },
    }] })
    const canvas = Object.assign(document.createElement('canvas'), { width: 8, height: 8 })
    canvas.getContext('2d')!.fillRect(0, 0, 8, 8)
    const picture = new Uint8Array(await (await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!), 'image/png'))).arrayBuffer())
    // The scene goes into a text chunk, after the signature and the header chunk of 33 bytes together.
    const text = new TextEncoder().encode(`tEXtapplication/vnd.excalidraw+json\0${scene}`)
    let crc = 0xffffffff
    for (const byte of text) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
    const number = (value: number) => new Uint8Array([value >>> 24, value >>> 16, value >>> 8, value])
    const form = new FormData()
    form.set('file', new File([picture.slice(0, 33), number(text.length - 4), text, number(~crc >>> 0), picture.slice(33)], 'framed.excalidraw.png', { type: 'image/png' }))
    const response = await fetch('/api/assets', { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('token')}` }, body: form })
    return (await response.json() as { url: string }).url
  })
  const created = await request.post('/api/pages', {
    headers: { authorization: `Bearer ${token}` },
    data: { path: 'pasted', title: 'Pasted', content: `Safe\n\n![Framed](${sketch} "kw:excalidraw v=1")\n`, status: 'verified' },
  })
  expect(created.ok()).toBe(true)

  await page.goto('/_edit/pasted')
  const editor = page.locator('.visual-editor')
  await editor.getByText('Safe').click()
  await page.keyboard.press('End')
  // Pictures that cannot load, in wrappers that the editor writes itself. Their handlers must not run.
  await editor.evaluate(async (element) => {
    const picture = (mark: string) => `<img src="x:" onerror="document.documentElement.dataset.ran = '${mark}'">`
    const data = new DataTransfer()
    data.setData('text/html', `<div data-md-block="embed" data-md-source="kept">${picture('block')}</div><div data-md-columns="1"><div data-md-column="1">${picture('columns')}</div></div>`)
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    // Another picture that cannot load, to wait as long as those would have needed.
    await new Promise((resolve) => Object.assign(new Image(), { onerror: resolve, src: 'x:' }))
  })
  await expect(editor).toContainText('kept')
  expect(await page.locator('html').getAttribute('data-ran')).toBeNull()

  await editor.locator('img[data-kw-diagram="excalidraw"]').click()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.diagram-host canvas').last()).toBeVisible({ timeout: 30_000 })
  // The drawing is scrolled into view some moments after it has opened.
  await page.waitForTimeout(1_500)
  await expect(dialog.locator('iframe')).toHaveCount(0)

  // Nor does a frame come in with what is pasted or dropped onto the canvas. One that did would say so.
  await page.evaluate(() => window.addEventListener('message', (event) => {
    if (event.data === 'frame ran') document.documentElement.dataset.ran = 'frame'
  }))
  const framed = (type: 'excalidraw' | 'excalidraw/clipboard'): string => JSON.stringify({ type, version: 2, source: 'e2e', appState: {}, files: {}, elements: [{
    id: type, type: 'iframe', x: 0, y: 0, width: 400, height: 300, angle: 0, version: 1, versionNonce: 1, isDeleted: false,
    customData: { generationData: { status: 'done', html: '<script>parent.postMessage("frame ran", "*")</script>' } },
  }] })
  const canvas = (await dialog.locator('.diagram-host canvas').last().boundingBox())!
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  await page.evaluate((text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, framed('excalidraw/clipboard'))
  await dialog.locator('.diagram-host .excalidraw').first().evaluate((element, text) => {
    const data = new DataTransfer()
    data.items.add(new File([text], 'dropped.excalidraw', { type: 'application/vnd.excalidraw+json' }))
    element.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  }, framed('excalidraw'))
  await page.waitForTimeout(1_500)
  await expect(dialog.locator('iframe')).toHaveCount(0)
  expect(await page.locator('html').getAttribute('data-ran')).toBeNull()
})
