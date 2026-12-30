/**
 * Cards for other sites, and the frames that show them inside a page. The wiki
 * never puts a frame into the HTML it stores: the browser adds one when the
 * reader asks for it, and only for hosts that an administrator allowed.
 *
 *     ```embed
 *     url: https://vimeo.com/76979871
 *     title: The talk
 *     display: frame
 *     ```
 */

export interface FrameTarget {
  /** What the frame loads. */
  readonly src: string
  readonly host: string
}

const VIDEO_ID = /^[\w-]{4,64}$/

const pathParts = (url: URL): string[] => url.pathname.split('/').filter(Boolean)

/** What shows the content of this address in a frame, for the services that have a player for it. */
const playerOf = (url: URL): string | null => {
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const parts = pathParts(url)
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? parts[0] : url.searchParams.get('v') ?? (['embed', 'shorts', 'live'].includes(parts[0] ?? '') ? parts[1] : '')
    return id && VIDEO_ID.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null
  }
  if (host === 'vimeo.com') return /^\d+$/.test(parts.at(-1) ?? '') ? `https://player.vimeo.com/video/${parts.at(-1)}` : null
  if (host === 'loom.com' && parts[0] === 'share' && VIDEO_ID.test(parts[1] ?? '')) return `https://www.loom.com/embed/${parts[1]}`
  if (host === 'figma.com' && ['file', 'design', 'proto', 'board'].includes(parts[0] ?? '')) {
    return `https://www.figma.com/embed?embed_host=kawaii-wiki&url=${encodeURIComponent(url.href)}`
  }
  if (host === 'docs.google.com' && ['document', 'spreadsheets', 'presentation'].includes(parts[0] ?? '') && parts[1] === 'd' && VIDEO_ID.test(parts[2] ?? '')) {
    return `https://docs.google.com/${parts[0]}/d/${parts[2]}/preview`
  }
  if (host === 'miro.com' && parts[0] === 'app' && parts[1] === 'board' && parts[2]) {
    return `https://miro.com/app/live-embed/${encodeURIComponent(decodeURIComponent(parts[2]))}/`
  }
  if (host === 'airtable.com' && parts[0] && parts[0] !== 'embed') return `https://airtable.com/embed/${parts.join('/')}`
  return null
}

/** The frame for an address, or null when it cannot be shown in one. Only HTTPS is framed. */
export const frameTargetOf = (address: string): FrameTarget | null => {
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    const src = playerOf(url) ?? url.href
    return { src, host: new URL(src).hostname.toLowerCase() }
  } catch {
    return null
  }
}

const HOST = /^(?:\*\.)?(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/

/** A host name as an administrator writes it, `*.example.com` for every name below one, or null. */
export const cleanFrameHost = (value: string): string | null => {
  const host = value.trim().toLowerCase()
  return HOST.test(host) && !/^(?:\*\.)?[\d.]+$/.test(host) ? host : null
}

export const isFrameHostAllowed = (host: string, allowed: readonly string[]): boolean =>
  allowed.some((entry) => (entry.startsWith('*.') ? host.endsWith(entry.slice(1)) : host === entry))

export interface EmbedInput {
  readonly url: string
  readonly title?: string
  readonly description?: string
  /** Ask to show it in a frame, where the administrator allows the host. */
  readonly frame?: boolean
}

/** The canonical Markdown of a card. '' for an address that is not on the web. */
export const embedMarkdown = ({ url, title, description, frame }: EmbedInput): string => {
  const line = (value: string | undefined): string => (value ?? '').replace(/\s+/g, ' ').replace(/```/g, "'''").trim()
  const address = line(url)
  if (!/^https?:\/\/\S+$/i.test(address)) return ''
  return [
    '```embed',
    `url: ${address}`,
    ...(line(title) ? [`title: ${line(title)}`] : []),
    ...(line(description) ? [`description: ${line(description)}`] : []),
    ...(frame ? ['display: frame'] : []),
    '```',
  ].join('\n')
}
