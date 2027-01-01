/**
 * One small space in the four forms that Confluence gives it in, for the tests
 * of the adapters. The shapes of the answers follow the OpenAPI descriptions of
 * Atlassian and public exports; none of them was recorded from a real site.
 */
import type { WebhookFetcher } from '../../services/webhooks.ts'
import { PNG, zipOf } from '../test-support.ts'

export const TOKEN = 'ATATT-secret-token-1234567890'
export const EMAIL = 'admin@example.com'
export const CLOUD = 'https://example.atlassian.net'
export const DATA_CENTER = 'https://wiki.example.org/confluence'

const HOME = '<p>Welcome. See <ac:link><ri:page ri:content-title="Guide" /></ac:link>.</p>'
/** The words “ask” carry an inline comment. */
const GUIDE = '<p>Back <ac:link><ri:page ri:content-title="Home" /></ac:link>, <ac:inline-comment-marker ac:ref="marker-1">ask</ac:inline-comment-marker> <ac:link><ri:user ri:account-id="user-1" /></ac:link>.</p><p><ac:image><ri:attachment ri:filename="diagram.png" /></ac:image></p>'
const SECRET = '<p>Salaries.</p>'
const INSIDE = '<p>More salaries.</p>'
const BLOG = '<p>We launched.</p>'
const BOXED = '<p>In a folder.</p>'

/** The two versions of the guide before the current one, the third. */
const HISTORY = [
  { version: 1, title: 'Guide draft', body: '<p>First words.</p>', by: 'user-1', at: '2026-12-01T09:00:00.000Z' },
  { version: 2, title: 'Guide', body: '<p>Second words.</p>', by: 'user-2', at: '2026-12-01T15:00:00.000Z' },
] as const

/** An inline comment on the guide with a reply, and a comment below it. */
const COMMENTS = [
  { id: '400', by: 'user-2', at: '2026-12-01T11:00:00.000Z', body: '<p>Whom should we ask, <ac:link><ri:user ri:account-id="user-1" /></ac:link>? Not @admin.</p>' },
  { id: '402', parent: '400', by: 'user-1', at: '2026-12-01T12:00:00.000Z', body: '<p>Ren knows.</p>' },
  { id: '403', by: 'user-1', at: '2026-12-01T13:00:00.000Z', body: '<p>See <ac:link><ri:page ri:content-title="Secret" /></ac:link>.</p>' },
] as const

const PEOPLE: Readonly<Record<string, string>> = { 'user-1': 'Aoi', 'user-2': 'Ren' }
const GROUPS: Readonly<Record<string, string>> = { 'group-hr': 'hr', 'group-1': 'staff' }

interface Written {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly parent?: string
  readonly blog?: boolean
  /** Changed in the source since the first reading. */
  readonly edited?: boolean
}

const WRITTEN: readonly Written[] = [
  { id: '100', title: 'Home', body: HOME },
  { id: '101', title: 'Guide', body: GUIDE, parent: '100' },
  { id: '102', title: 'Secret', body: SECRET, parent: '100' },
  { id: '103', title: 'Inside', body: INSIDE, parent: '102' },
  { id: '104', title: 'Launch', body: BLOG, blog: true },
  { id: '107', title: 'Boxed', body: BOXED, parent: '106' },
]

/** What makes the space larger than a batch, or different from how it was read before. */
export interface Extra {
  /** Plain pages besides the usual ones; every fourth of them lies below the restricted page. */
  readonly notes?: number
  /** New texts by the id of a page. */
  readonly edited?: Readonly<Record<string, string>>
}

/** The id of the note at this place; the first has 2000. */
export const noteId = (index: number): string => String(2_000 + index)
const noteParent = (index: number) => (index % 4 === 3 ? '102' : '100')

const writtenWith = ({ notes = 0, edited = {} }: Extra): readonly Written[] => [
  ...WRITTEN,
  ...Array.from({ length: notes }, (_, index): Written => ({
    id: noteId(index), title: `Note ${index}`, parent: noteParent(index),
    body: `<p>Note ${index}, see <ac:link><ri:page ri:content-title="Home" /></ac:link>.</p>`,
  })),
].map((page) => (Object.hasOwn(edited, page.id) ? { ...page, body: edited[page.id]!, edited: true } : page))

const versionOf = (page: Written): number => (page.id === '101' ? 3 : page.edited ? 2 : 1)

// ---------------------------------------------------------------------------
// XML export

const id = (value: string) => `<id name="id">${value}</id>`
const property = (name: string, value: string | number) => `<property name="${name}"><![CDATA[${value}]]></property>`
const reference = (name: string, kind: string, value: string) => `<property name="${name}" class="${kind}" package="x">${id(value)}</property>`
const collection = (name: string, kind: string, ids: readonly string[]) =>
  `<collection name="${name}" class="java.util.Collection">${ids.map((value) => `<element class="${kind}" package="x">${id(value)}</element>`).join('')}</collection>`
const object = (kind: string, value: string, ...inside: string[]) => `<object class="${kind}" package="x">${id(value)}${inside.join('')}</object>`
/** Confluence writes the end of a CDATA inside a text with a space. */
const inCdata = (text: string) => text.replaceAll(']]>', ']] >')

const xmlPage = (page: Written, extra = '') => object(
  page.blog ? 'BlogPost' : 'Page', page.id,
  property('title', page.title),
  reference('space', 'Space', '1'),
  page.parent ? reference('parent', 'Page', page.parent) : '',
  collection('bodyContents', 'BodyContent', [`9${page.id}`]),
  property('version', versionOf(page)),
  property('creationDate', '2026-12-01 09:00:00.000'),
  property('lastModificationDate', '2026-12-02 10:30:00.000'),
  reference('creator', 'ConfluenceUserImpl', 'user-1'),
  page.id === '101' ? reference('lastModifier', 'ConfluenceUserImpl', 'user-2') : '',
  property('contentStatus', 'current'),
  extra,
)

const xmlTime = (value: string) => value.replace('T', ' ').replace('Z', '')

const xmlHistory = () => HISTORY.flatMap(({ version, title, body, by, at }) => [
  object(
    'Page', `${210 + version}`, property('title', title), reference('originalVersion', 'Page', '101'), property('version', version),
    property('lastModificationDate', xmlTime(at)), reference('lastModifier', 'ConfluenceUserImpl', by), property('contentStatus', 'current'),
    collection('bodyContents', 'BodyContent', [`9${210 + version}`]),
  ),
  object('BodyContent', `9${210 + version}`, property('body', body), reference('content', 'Page', `${210 + version}`), property('bodyType', 2)),
]).join('\n')

const xmlComments = () => COMMENTS.flatMap((comment) => [
  object(
    'Comment', comment.id, reference('containerContent', 'Page', '101'), 'parent' in comment ? reference('parent', 'Comment', comment.parent) : '',
    reference('creator', 'ConfluenceUserImpl', comment.by), property('creationDate', xmlTime(comment.at)),
    collection('bodyContents', 'BodyContent', [`9${comment.id}`]),
    comment.id === '400' ? collection('contentProperties', 'ContentProperty', ['401', '404']) : '',
  ),
  object('BodyContent', `9${comment.id}`, property('body', comment.body), reference('content', 'Comment', comment.id), property('bodyType', 2)),
]).join('\n')

export const entitiesXml = (bodyOfGuide = GUIDE, extra: Extra = {}): string => `<?xml version="1.0" encoding="UTF-8"?>
<hibernate-generic datetime="2026-12-30 00:00:00.000">
${object('Space', '1', property('key', 'DOCS'), property('name', 'Documentation'), reference('homePage', 'Page', '100'))}
${writtenWith(extra).map((page) => object('BodyContent', `9${page.id}`,
    property('body', inCdata(page.id === '101' ? bodyOfGuide : page.body)),
    reference('content', page.blog ? 'BlogPost' : 'Page', page.id),
    property('bodyType', 2))).join('\n')}
${writtenWith(extra).map((page) => xmlPage(page, page.id === '101' ? collection('labellings', 'Labelling', ['500']) : '')).join('\n')}
${object('Folder', '106', property('title', 'Folder'), reference('space', 'Space', '1'), reference('parent', 'Page', '100'), property('contentStatus', 'current'))}
${xmlHistory()}
${object('Page', '202', property('title', 'Unfinished'), reference('space', 'Space', '1'), property('contentStatus', 'draft'))}
${object('ContentPermissionSet', '600', property('type', 'View'), reference('owningContent', 'Page', '102'), collection('contentPermissions', 'ContentPermission', ['601', '602']))}
${object('ContentPermission', '601', property('type', 'View'), property('groupName', 'hr'))}
${object('ContentPermission', '602', property('type', 'View'), reference('userSubject', 'ConfluenceUserImpl', 'user-2'))}
${object('SpacePermission', '800', reference('space', 'Space', '1'), property('type', 'VIEWSPACE'), property('group', 'staff'))}
${object('Attachment', '300', property('title', 'diagram.png'), property('version', 2), reference('containerContent', 'Page', '101'), property('contentStatus', 'current'), collection('contentProperties', 'ContentProperty', ['301']))}
${object('ContentProperty', '301', property('name', 'MEDIA_TYPE'), property('stringValue', 'image/png'))}
${xmlComments()}
${object('ContentProperty', '401', property('name', 'inline-marker-ref'), property('stringValue', 'marker-1'))}
${object('ContentProperty', '404', property('name', 'inline-original-selection'), property('stringValue', 'ask'))}
${object('Label', '501', property('name', 'how-to'), property('namespace', 'global'))}
${object('Labelling', '500', reference('label', 'Label', '501'), reference('content', 'Page', '101'))}
${object('ConfluenceUserImpl', 'user-1', property('name', 'aoi@example.com'))}
${object('InternalUser', '700', property('name', 'aoi@example.com'), property('lowerName', 'aoi@example.com'), property('displayName', 'Aoi'))}
${object('ConfluenceUserImpl', 'user-2', property('name', 'ren'))}
${object('InternalUser', '701', property('name', 'ren'), property('lowerName', 'ren'), property('displayName', 'Ren'), property('active', 'false'))}
</hibernate-generic>
`

export const xmlExport = (
  files: Readonly<Record<string, string | Uint8Array>> = {},
  descriptor = 'source=server\ncreatedByVersionNumber=9.2.4\nexportType=space\nspaceKey=DOCS\n',
  extra: Extra = {},
): Uint8Array =>
  zipOf({
    'exportDescriptor.properties': descriptor,
    'entities.xml': entitiesXml(GUIDE, extra),
    'attachments/101/300/1': new Uint8Array([1]),
    'attachments/101/300/2': PNG,
    ...files,
  })

// ---------------------------------------------------------------------------
// HTML export

const htmlPage = (title: string, crumbs: string, body: string, after = '') => `<!DOCTYPE html>
<html><head><title>Documentation : ${title}</title><meta charset="UTF-8"><style>body { color: red }</style></head>
<body><div id="page"><div id="main-header"><div id="breadcrumb-section"><ol id="breadcrumbs"><li class="first"><span><a href="index.html">Documentation</a></span></li>${crumbs}</ol></div>
<h1 id="title-heading"><span id="title-text"> Documentation : ${title} </span></h1></div>
<div id="content" class="view"><div class="page-metadata">Created by <span class='author'> Aoi</span>, last modified on Dec 02, 2026</div>
<div id="main-content" class="wiki-content group">${body}</div>${after}</div></div></body></html>`

const crumb = (href: string) => `<li><span><a href="${href}">x</a></span></li>`

export const htmlExport = (files: Readonly<Record<string, string | Uint8Array>> = {}, extra: Extra = {}): Uint8Array => {
  const notes = writtenWith(extra).slice(WRITTEN.length)
  const listed = (parent: string) => notes.filter((note) => note.parent === parent)
    .map((note) => `<ul><li><a href="Note_${note.id}.html">${note.title}</a></li></ul>`).join('')
  // An export holds what was rendered: a link to the home page, not the element of the storage format.
  const rendered = (note: Written) => note.body.replace(/<ac:link>.*<\/ac:link>/, '<a href="Home_100.html">Home</a>')
  return zipOf({
  'DOCS/index.html': `<!DOCTYPE html><html><head><title>Documentation</title></head><body><div id="main-content" class="pageSection">
<table class="confluenceTable"><tr><th>Key</th><td>DOCS</td></tr><tr><th>Name</th><td>Documentation</td></tr></table></div>
<h2>Available Pages:</h2><ul><li><a href="Home_100.html">Home</a> <img src="images/icons/contenttypes/home_page_16.png">
<ul><li><a href="Guide_101.html">Guide</a></li></ul><ul><li><a href="102.html">Secret</a><ul><li><a href="Inside_103.html">Inside</a></li></ul>${listed('102')}</li></ul>${listed('100')}</li></ul></body></html>`,
  'DOCS/Home_100.html': htmlPage('Home', '', '<p>Welcome. See <a href="Guide_101.html">Guide</a>.</p>'),
  'DOCS/Guide_101.html': htmlPage(
    'Guide', crumb('Home_100.html'),
    '<p>Back <a href="Home_100.html">Home</a>, ask <a class="confluence-userlink user-mention" data-account-id="user-1" href="/people/user-1">Aoi</a>.</p><p><span class="confluence-embedded-file-wrapper"><img class="confluence-embedded-image" src="attachments/101/300.png?version=2" data-linked-resource-default-alias="diagram.png"></span></p>',
    `<div class="pageSection group"><div class="pageSectionHeader"><h2 id="attachments" class="pageSectionTitle">Attachments:</h2></div><div class="greybox"><img src="images/icons/bullet_blue.gif"><a href="attachments/101/300.png">diagram.png</a> (image/png)<br></div></div>
<div class="pageSection group"><div class="pageSectionHeader"><h2 id="comments">Comments:</h2></div><table><tr><td><a name="comment-400"></a><p>Nice</p></td></tr></table></div>`,
  ),
  'DOCS/102.html': htmlPage('Secret', crumb('Home_100.html'), SECRET),
  'DOCS/Inside_103.html': htmlPage('Inside', crumb('Home_100.html') + crumb('102.html'), INSIDE),
  'DOCS/attachments/101/300.png': PNG,
  'DOCS/styles/site.css': 'body {}',
  ...Object.fromEntries(notes.map((note) => [`DOCS/Note_${note.id}.html`, htmlPage(
    note.title, crumb('Home_100.html') + (note.parent === '102' ? crumb('102.html') : ''), rendered(note),
  )])),
  ...files,
  })
}

// ---------------------------------------------------------------------------
// REST APIs

export interface Requests {
  readonly fetcher: WebhookFetcher
  /** Every request: method, address and the credential that came with it. */
  readonly seen: Array<{ method: string; url: string; authorization: string }>
}

type Answer = (url: URL) => unknown

const answering = (answer: Answer): Requests => {
  const seen: Requests['seen'] = []
  return {
    seen,
    fetcher: async (address, init) => {
      const headers = new Headers(init.headers)
      seen.push({ method: init.method ?? 'GET', url: address, authorization: headers.get('authorization') ?? '' })
      const value = answer(new URL(address))
      if (value instanceof Response) return value
      if (value === undefined) return new Response('not found', { status: 404 })
      return Response.json(value)
    },
  }
}

/** The second half of a list comes under a cursor, so that every list has two pages when it can. */
const paged = (url: URL, results: readonly unknown[], size = 2) => {
  const start = Number(url.searchParams.get('cursor') ?? 0)
  const next = start + size
  return {
    results: results.slice(start, next),
    _links: next < results.length ? { next: `${url.pathname}?cursor=${next}&limit=${size}` } : {},
  }
}

export interface CloudSpace extends Extra {
  /** Replaces answers, by path below `/wiki`. */
  readonly answers?: Readonly<Record<string, Answer>>
}

export const cloudSite = ({ answers = {}, ...extra }: CloudSpace = {}): Requests => answering((url) => {
  const all = writtenWith(extra)
  if (url.hostname === 'media.example.net') return new Response(PNG)
  const path = url.pathname.replace(/^\/ex\/confluence\/[^/]+/, '').replace(/^\/wiki/, '')
  const replaced = answers[path]
  if (replaced) return replaced(url)

  const withBody = url.searchParams.get('body-format')
  const page = (written: Written) => ({
    id: written.id,
    status: 'current',
    title: written.title,
    spaceId: '1',
    ...(written.parent ? { parentId: written.parent, parentType: written.parent === '106' ? 'folder' : 'page' } : {}),
    position: Number(written.id),
    authorId: 'user-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    version: { number: versionOf(written), createdAt: '2026-12-02T10:30:00.000Z' },
    _links: { webui: `/spaces/DOCS/pages/${written.id}` },
    ...(withBody ? { body: { [withBody]: { representation: withBody, value: written.body } } } : {}),
  })

  if (path === '/api/v2/spaces') {
    return url.searchParams.get('keys')!.split(',').includes('DOCS')
      ? { results: [{ id: '1', key: 'DOCS', name: 'Documentation', homepageId: '100' }], _links: {} }
      : { results: [], _links: {} }
  }
  if (path === '/api/v2/spaces/1/pages') return paged(url, all.filter((written) => !written.blog).map(page))
  if (path === '/api/v2/spaces/1/blogposts') return paged(url, all.filter((written) => written.blog).map(page))
  if (path === '/api/v2/pages/100/descendants') {
    return paged(url, [
      { id: '101', type: 'page', title: 'Guide', parentId: '100', depth: 1 },
      { id: '105', type: 'whiteboard', title: 'Board', parentId: '100', depth: 1 },
      { id: '106', type: 'folder', title: 'Folder', parentId: '100', depth: 1 },
    ])
  }
  if (/^\/api\/v2\/(folders|whiteboards|databases)\/\d+\/restriction-state$/.test(path)) return { state: 'OPEN' }
  if (path === '/api/v2/spaces/1/permissions') {
    return paged(url, [{ id: '1', principal: { type: 'group', id: 'group-1' }, operation: { key: 'read', targetType: 'space' } }])
  }
  if (path === '/api/v2/pages/102/permissions') {
    const allowed = [
      { operation: 'read', principal: { principalType: 'user', principalId: 'user-2' } },
      { operation: 'read', principal: { principalType: 'group', principalId: 'group-hr' } },
    ]
    return paged(url, allowed.filter(({ operation }) => operation === (url.searchParams.get('operation') ?? 'read')), 250)
  }
  const cloudComment = (comment: (typeof COMMENTS)[number]) => ({
    id: comment.id,
    status: 'current',
    // The inline comment was edited once: its list only has the newer form.
    version: comment.id === '400'
      ? { number: 2, authorId: comment.by, createdAt: '2026-12-02T08:00:00.000Z' }
      : { number: 1, authorId: comment.by, createdAt: comment.at },
    body: { [withBody ?? 'storage']: { representation: withBody, value: comment.body } },
    ...(comment.id === '400'
      ? { resolutionStatus: 'open', properties: { inlineMarkerRef: 'marker-1', inlineOriginalSelection: 'ask' } }
      : {}),
  })
  if (path === '/api/v2/inline-comments/400/versions/1') return { number: 1, authorId: 'user-2', createdAt: COMMENTS[0].at }
  const replies = /^\/api\/v2\/(?:footer|inline)-comments\/(\d+)\/children$/.exec(path)
  if (replies) return paged(url, COMMENTS.filter((comment) => 'parent' in comment && comment.parent === replies[1]).map(cloudComment))
  const history = /^\/api\/v2\/pages\/(\d+)\/versions$/.exec(path)
  const edited = history && all.find((written) => written.id === history[1] && written.edited)
  // An edited page has the text it had before as its first version.
  if (edited) {
    const before = writtenWith({ ...extra, edited: {} }).find((written) => written.id === edited.id)!
    return paged(url, [
      { number: 2, authorId: 'user-1', createdAt: '2026-12-02T10:30:00.000Z', page: { id: edited.id, title: edited.title } },
      {
        number: 1, authorId: 'user-1', createdAt: '2026-12-01T09:00:00.000Z',
        page: { id: edited.id, title: before.title, ...(withBody ? { body: { [withBody]: { representation: withBody, value: before.body } } } : {}) },
      },
    ])
  }
  if (path === '/api/v2/pages/101/versions') {
    return paged(url, [
      { number: 3, authorId: 'user-1', createdAt: '2026-12-02T10:30:00.000Z', page: { id: '101', title: 'Guide' } },
      ...HISTORY.toReversed().map(({ version, title, body, by, at }) => ({
        number: version, authorId: by, createdAt: at,
        page: { id: '101', title, ...(withBody ? { body: { [withBody]: { representation: withBody, value: body } } } : {}) },
      })),
    ])
  }
  const content = /^\/api\/v2\/(pages|blogposts)\/(\d+)\/([a-z-]+)$/.exec(path)
  if (content) {
    const [, , pageId, what] = content
    if (what === 'restriction-state') return { state: pageId === '102' ? 'VIEW_RESTRICTED' : 'OPEN' }
    if (what === 'attachments') {
      return paged(url, pageId === '101' ? [{
        id: 'att300', title: 'diagram.png', mediaType: 'image/png', fileId: 'file-uuid-1', fileSize: PNG.byteLength,
        version: { number: 2, authorId: 'user-1', createdAt: '2026-12-02T10:30:00.000Z' }, webuiLink: '/pages/viewpageattachments.action?pageId=101',
      }] : [])
    }
    if (what === 'labels') return paged(url, pageId === '101' ? [{ id: '1', name: 'how-to', prefix: 'global' }] : [])
    if (what === 'properties') return paged(url, pageId === '101' ? [{ key: 'editor', value: 'v2' }] : [])
    if (what === 'footer-comments') return paged(url, pageId === '101' ? [cloudComment(COMMENTS[2])] : [])
    if (what === 'inline-comments') return paged(url, pageId === '101' ? [cloudComment(COMMENTS[0])] : [])
  }
  if (path === '/rest/api/group/by-id') {
    const groupId = url.searchParams.get('id') ?? ''
    return GROUPS[groupId] ? { id: groupId, name: GROUPS[groupId] } : undefined
  }
  if (path === '/rest/api/user/bulk') {
    return { results: url.searchParams.getAll('accountId').flatMap((accountId) => (PEOPLE[accountId] ? [{ accountId, displayName: PEOPLE[accountId] }] : [])) }
  }
  if (path === '/rest/api/content/101/child/attachment/att300/download') {
    return new Response(null, { status: 302, headers: { location: 'https://media.example.net/file?token=media-secret' } })
  }
  return undefined
})

export interface DataCenterSite extends Extra {
  readonly version?: string | null
  readonly scan?: boolean
  readonly answers?: Readonly<Record<string, Answer>>
}

export const dataCenterSite = ({ version = '9.2.4', scan = true, answers = {}, ...extra }: DataCenterSite = {}): Requests => answering((url) => {
  const path = url.pathname.replace(/^\/confluence/, '')
  const replaced = answers[path]
  if (replaced) return replaced(url)
  const expand = url.searchParams.get('expand') ?? ''

  const content = (written: Written) => ({
    id: written.id,
    type: written.blog ? 'blogpost' : 'page',
    status: 'current',
    title: written.title,
    extensions: { position: Number(written.id) },
    ancestors: written.parent === '102' ? [{ id: '100' }, { id: '102' }]
      : written.parent ? [{ id: '100' }] : [],
    history: { createdDate: '2026-12-01T09:00:00.000Z', createdBy: { userKey: 'user-1', displayName: 'Aoi' } },
    version: {
      number: versionOf(written), when: '2026-12-02T10:30:00.000Z',
      by: written.id === '101' ? { userKey: 'user-2', displayName: 'Ren' } : { userKey: 'user-1', displayName: 'Aoi' },
    },
    metadata: { labels: { results: written.id === '101' ? [{ name: 'how-to', prefix: 'global' }] : [] } },
    restrictions: {
      read: { restrictions: {
        user: { results: written.id === '102' ? [{ type: 'known', userKey: 'user-2', displayName: 'Ren' }] : [] },
        group: { results: written.id === '102' ? [{ type: 'group', name: 'hr' }] : [] },
      } },
      update: { restrictions: { user: { results: [] }, group: { results: [] } } },
    },
    ...(expand.includes('body.storage')
      ? { body: { storage: { value: written.body.replace('ri:account-id="user-1"', 'ri:userkey="user-1"'), representation: 'storage' } } }
      : {}),
    _links: { webui: `/display/DOCS/${written.title}` },
  })
  // A page in a folder of Cloud stands at the top here.
  const written = writtenWith(extra).map((page) => (page.parent === '106' ? { ...page, parent: '100' } : page))

  // Server information came with Confluence 9; every version has the manifest of application links.
  if (path === '/rest/api/server-information') {
    return version === null || Number.parseInt(version, 10) < 9 ? undefined : { version, buildNumber: '9200' }
  }
  if (path === '/rest/applinks/1.0/manifest') {
    return version === null ? undefined : { id: 'link-1', name: 'Confluence', typeId: 'confluence', version, buildNumber: 9_200 }
  }
  if (path === '/rest/api/space/DOCS/permissions') {
    return [{ operation: { operationKey: 'read', targetType: 'space' }, subject: { type: 'group', displayName: 'staff' } }]
  }
  if (path === '/rest/api/content/101' && url.searchParams.get('status') === 'historical') {
    const found = HISTORY.find(({ version: number }) => number === Number(url.searchParams.get('version')))
    return found && {
      id: '101', title: found.title, version: { number: found.version, when: found.at, by: { userKey: found.by, displayName: PEOPLE[found.by] } },
      body: { storage: { value: found.body, representation: 'storage' } },
    }
  }
  if (path === '/rest/api/space/DOCS') return { key: 'DOCS', name: 'Documentation', homepage: { id: '100' } }
  if (path === '/rest/api/content/scan') {
    if (!scan) return undefined
    const start = Number(url.searchParams.get('cursor') ?? 0)
    const size = url.searchParams.get('limit') === '1' ? 1 : 2
    return {
      results: written.slice(start, start + size).map(content),
      _links: start + size < written.length ? { next: `/rest/api/content/scan?cursor=${start + size}` } : {},
    }
  }
  if (path === '/rest/api/content') {
    const start = Number(url.searchParams.get('start'))
    const all = written.filter((page) => (url.searchParams.get('type') === 'blogpost') === Boolean(page.blog))
    return { results: all.slice(start, start + 2).map(content), _links: start + 2 < all.length ? { next: 'more' } : {} }
  }
  const child = /^\/rest\/api\/content\/(\d+)\/(child\/attachment|child\/comment|property)$/.exec(path)
  if (child) {
    const [, pageId, what] = child
    if (pageId !== '101') return { results: [], _links: {} }
    if (what === 'child/attachment') {
      return { results: [{
        id: 'att300', title: 'diagram.png', version: { number: 2, when: '2026-12-02T10:30:00.000Z' },
        metadata: { mediaType: 'image/png' }, extensions: { fileSize: PNG.byteLength },
        _links: { download: '/download/attachments/101/diagram.png?version=2' },
      }], _links: {} }
    }
    if (what === 'child/comment') {
      return { results: COMMENTS.map((comment) => ({
        id: comment.id,
        type: 'comment',
        ancestors: 'parent' in comment ? [{ id: comment.parent, type: 'comment' }] : [],
        history: { createdDate: comment.at, createdBy: { userKey: comment.by, displayName: PEOPLE[comment.by] } },
        version: { number: 1, when: comment.at },
        body: { storage: { value: comment.body.replace('ri:account-id="user-1"', 'ri:userkey="user-1"'), representation: 'storage' } },
        extensions: comment.id === '400'
          ? { location: 'inline', inlineProperties: { markerRef: 'marker-1', originalSelection: 'ask' } }
          : { location: comment.id === '403' ? 'footer' : 'inline' },
      })), _links: {} }
    }
    return { results: [{ key: 'editor', value: 'v2' }], _links: {} }
  }
  if (path === '/rest/api/user') return { displayName: PEOPLE[url.searchParams.get('key') ?? url.searchParams.get('username') ?? ''] ?? 'Aoi' }
  if (path === '/download/attachments/101/diagram.png') return new Response(PNG)
  return undefined
})
