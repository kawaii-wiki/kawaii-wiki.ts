import { t, type MessageKey } from './i18n'

/**
 * Page HTML is rendered once on the server, in English, and shared by every
 * reader. These are the fixed words the core renderer puts around the author's
 * content; they are swapped for the reader's language in the browser, which also
 * covers pages rendered and stored before this existed.
 */
const fixedText: Record<string, MessageKey> = {
  'Calendar event': 'blockCalendarEvent',
  'Download .ics': 'blockDownloadIcs',
  'External player loads only after activation.': 'blockExternalPlayer',
  'Latest YouTube videos': 'blockLatestVideos',
  Link: 'blockLink',
  'Load channel': 'blockLoadChannel',
  'Load clip': 'blockLoadClip',
  'Loading...': 'loading',
  'Load video': 'blockLoadVideo',
  'Loading latest videos...': 'blockLoadingVideos',
  'Loading pages...': 'blockLoadingPages',
  'Loading popular pages...': 'blockLoadingPopular',
  'Loading recent changes...': 'blockLoadingChanges',
  Location: 'blockLocation',
  'Open on Twitch': 'blockOpenTwitch',
  'Open on YouTube': 'blockOpenYouTube',
  Pages: 'pages',
  Platform: 'blockPlatform',
  'Popular pages': 'blockPopularPages',
  'Recent changes': 'recentChanges',
  'A synced block is shown in the wiki.': 'syncedBlockNote',
  'This synced block is not available.': 'syncedBlockUnavailable',
  'If you need what belongs here, ask someone who edits this page.': 'syncedUnavailableToReader',
  'Click it to delete it, or ask whoever placed it here what belongs here.': 'syncedUnavailableInEditor',
  'To remove it, edit this page. For what belongs here, ask whoever placed it.': 'syncedUnavailableToEditor',
  'Try again': 'retry',
  'This synced block shows itself, so it is not repeated here.': 'syncedBlockCycle',
  'This synced block is nested too deeply to be shown here.': 'syncedBlockDeep',
  'There are too many synced blocks to show this one.': 'syncedBlockLimit',
  'The synced block could not be loaded.': 'syncedBlockFailed',
  'Synced from': 'syncedBlockFrom',
  'Edit at source': 'syncedBlockEdit',
  'Its source is a draft or not published yet, so only people who can edit it see this.': 'syncedOnlyEditors',
  'Its source is restricted, so only people who can open it see this.': 'syncedOnlyAllowed',
  'This table is shown in the wiki.': 'blockBaseNote',
  'Twitch embed': 'blockTwitchEmbed',
  'Watch stream': 'blockWatchStream',
  'YouTube embed': 'blockYouTubeEmbed',
}

const calloutTitles: Record<string, MessageKey> = {
  danger: 'calloutDanger',
  info: 'calloutInfo',
  note: 'calloutNote',
  quote: 'calloutQuote',
  success: 'calloutSuccess',
  tip: 'calloutTip',
  warning: 'calloutWarning',
}

const mediaTitles: Record<string, MessageKey> = {
  'Twitch channel': 'blockTwitchChannel',
  'Twitch clip': 'blockTwitchClip',
  'Twitch video': 'blockTwitchVideo',
  'YouTube video': 'blockYouTubeVideo',
}

const chromeSelector = [
  '.wiki-event-kicker',
  '.wiki-event-details span',
  '.wiki-event-actions a',
  '.wiki-media-kicker',
  '.wiki-media-note',
  '.wiki-media-actions button',
  '.wiki-media-actions a',
  '.wiki-media-body > h3',
  '.wiki-youtube-latest-header h3',
  '.wiki-page-widget-header h3',
  '.wiki-page-widget-header p',
  '.wiki-callout-title',
  '.kw-synced-from',
  '.kw-synced-edit',
  '.kw-synced-retry',
].join(', ')

const translate = (element: HTMLElement, source: string): string | null => {
  if (element.classList.contains('wiki-callout-title')) {
    const key = calloutTitles[source]
    return key ? t(key) : null
  }
  const days = /^(\d+) days$/.exec(source)
  if (days) return t('blockPopularDays', { count: Number(days[1]) })
  const media = /^((?:YouTube|Twitch) \w+) ([\w-]+)$/.exec(source)
  const mediaKey = media && mediaTitles[media[1]!]
  if (mediaKey) return t(mediaKey, { id: media[2]! })
  const key = fixedText[source]
  return key ? t(key) : null
}

/** Safe to re-run: the English source is kept, so a language switch starts from it again. */
export const localizeBlocks = (root: HTMLElement): void => {
  for (const element of root.querySelectorAll<HTMLElement>(chromeSelector)) {
    if (element.childElementCount) continue
    const source = element.dataset.wikiText ?? element.textContent?.trim() ?? ''
    const text = translate(element, source)
    if (text === null) continue
    element.dataset.wikiText = source
    if (element.textContent !== text) element.textContent = text
  }
}
