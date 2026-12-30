import { afterEach, describe, expect, test, vi } from 'vitest'
import { Api } from './api'
import { defaultMarkdownFeatureSettings, enhanceRenderedMarkdown, rendererForMarkdownFeatures } from './markdownEnhance'

describe('markdown enhancements', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('tells settings that could not be loaded apart from the defaults, and asks again', async () => {
    // A module of its own, outside of the test mode in which no server is asked.
    vi.resetModules()
    vi.stubEnv('MODE', 'production')
    const { Api: fresh } = await import('./api')
    const { loadMarkdownFeatureSettings } = await import('./markdownEnhance')
    const settings = { ...defaultMarkdownFeatureSettings, enableMath: true }
    const ask = vi.spyOn(fresh, 'publicSettings')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(settings as Awaited<ReturnType<typeof Api.publicSettings>>)
    expect(await loadMarkdownFeatureSettings()).toBeNull()
    expect(await loadMarkdownFeatureSettings()).toMatchObject({ enableMath: true })
    expect(ask).toHaveBeenCalledTimes(2)
    vi.unstubAllEnvs()
  })

  test('enhances code blocks and content tabs without duplicating controls', () => {
    const renderer = rendererForMarkdownFeatures({ enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    const root = document.createElement('div')
    root.innerHTML = `${renderer.renderMarkdown(`\`\`\`ts
const x = 1
\`\`\`

\`\`\`tabs
## macOS
Use brew.

## Windows
Use winget.
\`\`\``).html}`

    enhanceRenderedMarkdown(root, { enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    expect(root.querySelectorAll('.wiki-code-copy')).toHaveLength(1)
    expect(root.querySelector('[data-wiki-tabs]')?.getAttribute('data-tabs-enhanced')).toBe('1')
    expect(root.querySelectorAll('[role="tabpanel"]')[0]?.hasAttribute('hidden')).toBe(false)
    expect(root.querySelectorAll('[role="tabpanel"]')[1]?.hasAttribute('hidden')).toBe(true)

    enhanceRenderedMarkdown(root, { enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    expect(root.querySelectorAll('.wiki-code-copy')).toHaveLength(1)
  })

  test('loads YouTube iframes only after media-card activation', () => {
    const renderer = rendererForMarkdownFeatures({ enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    const root = document.createElement('div')
    root.innerHTML = renderer.renderMarkdown(`\`\`\`youtube
id: dQw4w9WgXcQ
title: Demo
\`\`\``).html

    enhanceRenderedMarkdown(root, { enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    expect(root.querySelector('iframe')).toBeNull()
    root.querySelector<HTMLButtonElement>('[data-wiki-media-load]')?.click()
    const frame = root.querySelector<HTMLIFrameElement>('iframe')
    expect(frame?.src).toContain('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
    expect(frame?.src).toContain('autoplay=1')
  })

  test('offers a frame only for allowed hosts and loads it only when asked', () => {
    const root = document.createElement('div')
    const card = (url: string): string => rendererForMarkdownFeatures(defaultMarkdownFeatureSettings).renderMarkdown(`\`\`\`embed\nurl: ${url}\ntitle: The talk\ndisplay: frame\n\`\`\``).html
    root.innerHTML = card('https://vimeo.com/76979871') + card('https://other.example/page') + card(`${window.location.origin.replace('http:', 'https:')}/w/home`)
    document.body.append(root)

    enhanceRenderedMarkdown(root, defaultMarkdownFeatureSettings)
    expect(root.querySelector('button')).toBeNull()
    const settings = { ...defaultMarkdownFeatureSettings, embedFrameHosts: ['player.vimeo.com'] }
    enhanceRenderedMarkdown(root, settings)
    enhanceRenderedMarkdown(root, settings)

    const buttons = [...root.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toEqual(['Show player.vimeo.com here'])
    expect(root.querySelector('iframe')).toBeNull()
    expect(root.querySelectorAll('.wiki-embed')).toHaveLength(3)
    buttons[0]!.click()
    const frame = root.querySelector('iframe')!
    expect(frame.getAttribute('src')).toBe('https://player.vimeo.com/video/76979871')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups allow-presentation')
    expect(frame.title).toBe('The talk')
  })

  test('renders Mermaid fences as inert SVG and flags invalid ones', async () => {
    const settings = { ...defaultMarkdownFeatureSettings, enableMermaid: true }
    const root = document.createElement('div')
    root.innerHTML = rendererForMarkdownFeatures(settings).renderMarkdown(`\`\`\`mermaid
flowchart LR
  A["開始<script>alert(1)</script>"] --> B[終了]
  click B "javascript:alert(1)"
\`\`\`

\`\`\`mermaid
flowchart LR
  A -->
\`\`\``).html

    enhanceRenderedMarkdown(root, settings)
    await vi.waitFor(() => expect(root.querySelector('[data-mermaid-error]')).not.toBeNull(), { timeout: 10_000 })
    const svg = root.querySelector('.wiki-mermaid-rendered svg')
    expect(svg?.textContent).toContain('終了')
    expect(root.querySelector('script')).toBeNull()
    expect(root.innerHTML).not.toContain('href="javascript:')
  }, 15_000)

  test('hydrates YouTube latest placeholders from the API', async () => {
    vi.spyOn(Api, 'youtubeLatest').mockResolvedValue({
      channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa',
      videos: [{
        id: 'abc123',
        title: 'Latest stream',
        url: 'https://www.youtube.com/watch?v=abc123',
        author: 'Channel',
        publishedAt: '2026-07-09T12:00:00Z',
        thumbnail: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg',
      }],
      fetchedAt: 1,
      expiresAt: 2,
    })
    const renderer = rendererForMarkdownFeatures({ enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    const root = document.createElement('div')
    root.innerHTML = renderer.renderMarkdown(`\`\`\`youtube-latest
channelId: UCaaaaaaaaaaaaaaaaaaaaaa
limit: 1
\`\`\``).html

    enhanceRenderedMarkdown(root, { enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    await vi.waitFor(() => {
      expect(root.querySelector('.wiki-youtube-latest-title')?.textContent).toBe('Latest stream')
    })
    expect(Api.youtubeLatest).toHaveBeenCalledWith('UCaaaaaaaaaaaaaaaaaaaaaa', 1)
  })

  test('hydrates landing page widgets from the API', async () => {
    vi.spyOn(Api, 'listPages').mockResolvedValue([
      {
        path: 'home',
        title: 'Home',
        description: 'Start page',
        icon: '⭐',
        coverUrl: '',
        coverPosition: 'center',
        lifecycle: 'active',
        status: 'verified',
        labels: [],
        ownerId: null,
        authorId: null,
        reviewAt: null,
        publishAt: null,
        navOrder: null,
        pinned: false,
        spaceKey: 'main',
        locale: 'und',
        updatedAt: 1,
      },
    ])
    vi.spyOn(Api, 'recentChanges').mockResolvedValue([
      { id: 'r1', path: 'home', title: 'Home', action: 'updated', authorId: null, authorName: null, createdAt: 1 },
    ])
    vi.spyOn(Api, 'popularPages').mockResolvedValue([
      {
        path: 'home',
        title: 'Home',
        description: 'Start page',
        icon: '⭐',
        coverUrl: '',
        coverPosition: 'center',
        lifecycle: 'active',
        status: 'verified',
        labels: [],
        ownerId: null,
        authorId: null,
        reviewAt: null,
        publishAt: null,
        navOrder: null,
        pinned: false,
        spaceKey: 'main',
        locale: 'und',
        updatedAt: 1,
        views: 3,
        lastViewedAt: 1,
      },
    ])
    const renderer = rendererForMarkdownFeatures({ enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    const root = document.createElement('div')
    root.innerHTML = renderer.renderMarkdown(`\`\`\`pages
/home
\`\`\`

\`\`\`recent
limit: 1
\`\`\`

\`\`\`popular
days: 7
limit: 1
\`\`\``).html

    enhanceRenderedMarkdown(root, { enableMath: false, enableEmoji: true, enableMermaid: false, defaultLocale: 'und', timezone: 'UTC', dateFormat: 'medium', drawioUrl: '', embedFrameHosts: [] })
    await vi.waitFor(() => {
      expect(root.querySelectorAll('.wiki-page-card-title')[0]?.textContent).toBe('Home')
      expect(root.querySelector('.wiki-activity-title')?.textContent).toBe('Home')
      expect(root.textContent).toContain('3 views')
    })
    expect(Api.popularPages).toHaveBeenCalledWith(7, 1)
  })
})
