import { renderMarkdown } from '@kawaii-wiki/core'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Api } from './api'
import { setLocale } from './i18n'
import { defaultMarkdownFeatureSettings, enhanceRenderedMarkdown, rendererForMarkdownFeatures } from './markdownEnhance'

const fence = (info: string, body: string): string => `\`\`\`${info}\n${body}\n\`\`\`\n`

/** One of every block whose surrounding words come from the renderer. */
const everyBlock = [
  fence('event', 'title: 配信\nstart: 2026-07-04 10:00\ntimezone: Asia/Tokyo\nlocation: 渋谷\nplatform: 会場\nurl: https://a.test/\nchannelUrl: https://b.test/'),
  fence('youtube', 'id: dQw4w9WgXcQ'),
  fence('youtube-latest', 'channelId: UCaaaaaaaaaaaaaaaaaaaaaa'),
  fence('twitch', 'channel: demo'),
  fence('twitch', 'video: 123'),
  fence('twitch', 'clip: abc'),
  fence('pages', 'paths: home'),
  fence('recent', 'limit: 3'),
  fence('popular', 'days: 7'),
  ...['info', 'note', 'tip', 'success', 'warning', 'danger', 'quote'].map((type) => fence('callout', `type: ${type}\n本文`)),
  fence('ts', '1'),
].join('\n')

/** Names and formats that stay as they are in Japanese. */
const names = /YouTube|Twitch|RSS|Google Calendar|\.ics|https?:\/\/\S+|dQw4w9WgXcQ|demo|abc|Asia\/Tokyo|GMT|JST/g

const visibleText = (root: HTMLElement): string[] => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found: string[] = []
  while (walker.nextNode()) found.push(walker.currentNode.textContent?.trim() ?? '')
  return found.filter(Boolean)
}

const render = (): HTMLElement => {
  const root = document.createElement('div')
  // The server writes event dates in the site language, which is Japanese for this wiki.
  root.innerHTML = rendererForMarkdownFeatures({ ...defaultMarkdownFeatureSettings, defaultLocale: 'ja' }).renderMarkdown(everyBlock).html
  enhanceRenderedMarkdown(root)
  return root
}

describe('text inside rendered blocks', () => {
  afterEach(() => {
    setLocale('en')
    vi.restoreAllMocks()
  })

  const pending = (): void => {
    const never = new Promise<never>(() => undefined)
    vi.spyOn(Api, 'youtubeLatest').mockReturnValue(never)
    vi.spyOn(Api, 'listPages').mockReturnValue(never)
    vi.spyOn(Api, 'recentChanges').mockReturnValue(never)
    vi.spyOn(Api, 'popularPages').mockReturnValue(never)
  }

  test('leaves no renderer English in Japanese', () => {
    pending()
    setLocale('ja')
    const root = render()

    expect(root.querySelectorAll('.wiki-media-card')).toHaveLength(4)
    expect(root.querySelectorAll('.wiki-page-widget')).toHaveLength(3)
    expect(root.querySelectorAll('.wiki-callout')).toHaveLength(7)
    expect(visibleText(root).filter((text) => /[A-Za-z]{2,}/.test(text.replace(names, '')))).toEqual([])
  })

  test('returns to the original words when the language is switched back', () => {
    pending()
    const english = visibleText(render())
    setLocale('ja')
    const root = render()
    expect(visibleText(root)).not.toEqual(english)

    setLocale('en')
    enhanceRenderedMarkdown(root)
    expect(visibleText(root)).toEqual(english)
  })

  test('keeps titles written by the author', () => {
    setLocale('ja')
    const root = document.createElement('div')
    root.innerHTML = renderMarkdown(fence('callout', 'type: tip\ntitle: Read this first\nbody')).html
    enhanceRenderedMarkdown(root)
    expect(root.querySelector('.wiki-callout-title')?.textContent).toBe('Read this first')
  })

  test('ignores a slow response that belongs to the previous language', async () => {
    const answers: Array<(pages: []) => void> = []
    vi.spyOn(Api, 'popularPages').mockImplementation(() => new Promise((resolve) => { answers.push(resolve) }))
    const root = document.createElement('div')
    root.innerHTML = renderMarkdown(fence('popular', 'days: 7')).html

    enhanceRenderedMarkdown(root)
    setLocale('ja')
    enhanceRenderedMarkdown(root)
    expect(answers).toHaveLength(2)

    answers[1]!([])
    await vi.waitFor(() => expect(root.textContent).toContain('人気のページはまだありません'))
    answers[0]!([])
    await new Promise((resolve) => setTimeout(resolve))
    expect(root.textContent).not.toContain('No popular pages yet')
  })
})
