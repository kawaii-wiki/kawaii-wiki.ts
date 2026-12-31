import type { SiteSettings } from '@kawaii-wiki/core'

/** What the video cards of pages load when a reader asks. */
const PLAYERS = ['https://www.youtube-nocookie.com', 'https://player.twitch.tv', 'https://clips.twitch.tv']

/**
 * What the wiki's own pages may put in a frame: the video players, the Draw.io
 * editor and the hosts an administrator allowed. Nothing else is framed, and no
 * plugin or `<base>` element is followed.
 *
 * Null when an administrator added HTML to the head, whose scripts may need
 * frames that cannot be known here.
 */
export const shellSecurityPolicy = (
  { drawioUrl, embedFrameHosts, customHeadHtml }: Pick<SiteSettings, 'drawioUrl' | 'embedFrameHosts' | 'customHeadHtml'>,
): string | null => {
  if (customHeadHtml.trim()) return null
  const frames = new Set(["'self'", ...PLAYERS, ...embedFrameHosts.map((host) => `https://${host}`)])
  if (drawioUrl) frames.add(new URL(drawioUrl).origin)
  return `frame-src ${[...frames].join(' ')}; object-src 'none'; base-uri 'self'`
}

/**
 * An uploaded file runs nothing and has no origin, also when it is opened by
 * itself: it must not act with the session or the cookies of whoever opens it.
 */
export const FILE_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox"

/**
 * A file that was sent to a signed-in reader is also framed by no other origin.
 * Over plain HTTP, browsers send nothing that says that a neighbouring subdomain
 * asks for the frame, and the cookie goes along.
 */
export const READER_FILE_SECURITY_POLICY = `${FILE_SECURITY_POLICY}; frame-ancestors 'self'`

/** A saved or printed page runs nothing: it is a document with pictures and its own styles. */
export const EXPORT_SECURITY_POLICY = "default-src 'none'; img-src * data:; style-src 'unsafe-inline'; base-uri 'none'"

/** Keeps tables, columns, labels and pictures readable in a page that stands on its own. */
export const EXPORT_STYLES = [
  'img{max-width:100%;height:auto}',
  'table{border-collapse:collapse;margin:1em 0}',
  'th,td{border:1px solid #bbb;padding:.35em .6em;text-align:left;vertical-align:top}',
  'th{background:#f2f2f2}',
  '.kw-columns{display:flex;flex-wrap:wrap;gap:1.5rem}',
  '.kw-column{flex:var(--kw-width,1) 1 0;min-width:min(100%,14rem)}',
  '.kw-synced{margin:1em 0;border-left:2px solid #bbb;padding-left:.9em}',
  '.kw-status{border:1px solid #777;border-radius:4px;padding:0 .35em;font-weight:600}',
  ...[
    ['gray', '#e5e7eb'], ['blue', '#dbeafe'], ['green', '#dcfce7'], ['yellow', '#fef3c7'], ['red', '#fee2e2'], ['purple', '#ede9fe'],
  ].map(([color, ground]) => `.kw-status-${color},td.kw-cell-${color},th.kw-cell-${color}{background:${ground}}`),
  '*{-webkit-print-color-adjust:exact;print-color-adjust:exact}',
].join('')
