import { expect, test } from '@playwright/test'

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
  const confirmDialog = page.getByRole('dialog', { name: 'Confirm action' })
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
  const fitsTheScreen = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

  const owner = await send('POST', '/api/auth/login', null, { email: 'owner@example.com', password: 'correct horse battery staple' })
  const reviewer = await send('POST', '/api/auth/register', null, { email: 'reviewer@example.com', name: 'E2E Reviewer', password: 'correct horse battery staple' })
  await send('PUT', '/api/admin/users/role', owner.token, { userId: reviewer.user.id, role: 'editor' })
  await send('POST', '/api/pages', owner.token, { path: 'reviewed', title: 'Reviewed Page', content: 'First version', status: 'verified' })
  const badge = page.locator('article header')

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
  await page.getByRole('main').getByRole('link', { name: 'Reviewed Page' }).click()
  const approve = page.getByRole('region', { name: 'Review' }).getByRole('button', { name: 'Approve', exact: true })
  await expect(approve).toBeVisible()
  expect(await fitsTheScreen()).toBe(true)
  // The dialog works with the keyboard, and gives the focus back.
  await approve.press('Enter')
  const decision = page.getByRole('dialog', { name: 'Approve' })
  await expect(decision.getByLabel('Comment (optional)')).toBeFocused()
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
})
