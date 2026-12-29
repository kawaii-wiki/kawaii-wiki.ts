import { t } from '@/lib/i18n'

/**
 * Markdown inserted by the editor toolbars. Block keywords (`title:`, `start:`)
 * are syntax and stay as they are; the sample text follows the interface language.
 */
const pad = (value: number): string => String(value).padStart(2, '0')

const eventFence = (title: string, extra = ''): string => {
  const start = new Date(Date.now() + 60 * 60 * 1000)
  start.setMinutes(0, 0, 0)
  const end = new Date(start.getTime() + 30 * 60 * 1000)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const format = (date: Date): string =>
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return `\`\`\`event
title: ${title}
start: ${format(start)}
end: ${format(end)}
timezone: ${zone}
location:
url:
${extra}description:
\`\`\`
`
}

export const eventSnippet = (): string => eventFence(t('snippetEventTitle'))

export const streamSnippet = (): string =>
  eventFence(t('snippetStreamTitle'), 'platform: YouTube\nchannelUrl: https://youtube.com/@handle\n')

export const tableSnippet = (): string => `| ${t('snippetColumn')} | ${t('snippetValue')} |
| --- | --- |
|  |  |
`

export const calloutSnippet = (): string => `\`\`\`callout
type: info
title: ${t('snippetCalloutTitle')}

${t('snippetCallout')}
\`\`\`
`

export const infoboxSnippet = (): string => `\`\`\`infobox
title: ${t('snippetInfoboxTitle')}
image:
caption:
${t('snippetInfoboxField')}

${t('snippetInfoboxDetails')}
\`\`\`
`

export const linksSnippet = (): string => `\`\`\`links
[YouTube](https://youtube.com/@handle)
[X](https://x.com/handle)
[${t('snippetShop')}](https://booth.pm/)
\`\`\`
`

export const embedSnippet = (): string => `\`\`\`embed
url: https://example.com
title:
description:
\`\`\`
`

export const youtubeSnippet = (): string => `\`\`\`youtube
url: https://www.youtube.com/watch?v=dQw4w9WgXcQ
title:
\`\`\`
`

export const twitchSnippet = (): string => `\`\`\`twitch
channel: twitch
title:
\`\`\`
`
