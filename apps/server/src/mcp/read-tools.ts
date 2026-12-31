import { t } from 'elysia'
import { can, err, extractSyncedContent, normalizePath, ok, parseJsonStringArray, type Result } from '@kawaii-wiki/core'
import type { AssetUsageView, AssetView } from '../services/assets.ts'
import type { CommentView } from '../services/comments.ts'
import type { PageSummary } from '../services/pages.ts'
import { isUserActive } from '../services/users.ts'
import { missingPage, paged, pagingFields, pagingOf, readablePage, readTool, type Tool, type ToolContext } from './tool.ts'

const MAX_PAGE_CHARACTERS = 100_000
const MAX_ATTACHMENT_BYTES = 1024 * 1024
const TEXT_MIME = /^(?:text\/|application\/json$)/
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp)$/

const visiblePages = async ({ services, principal }: ToolContext): Promise<PageSummary[]> =>
  await services.pageAccess.visible(principal, await services.pages.list())

const summaryOf = (page: PageSummary) => ({
  path: page.path,
  title: page.title,
  description: page.description,
  space: page.spaceKey,
  status: page.status,
  labels: parseJsonStringArray(page.labels),
  locale: page.locale,
  ownerId: page.ownerId,
  authorId: page.authorId,
  updatedAt: page.updatedAt,
})

/** What the references in a text show to this key, with the blocks in blocks written out. */
const syncedBlocksOf = async (content: string, { services, principal }: ToolContext) => {
  const uses = extractSyncedContent(content).uses
  if (!uses.length) return {}
  let room = MAX_PAGE_CHARACTERS
  const blocks = []
  // One for all of them: what they write is bounded together, however many there are.
  const writeOut = services.syncedBlocks.writer(principal)
  for (const answer of await services.syncedBlocks.resolve(principal, uses)) {
    const { page, block, state } = answer
    if (answer.state !== 'shown') {
      blocks.push({ page, block, state })
      continue
    }
    // A block that does not fit as it is written is not written out first.
    const markdown = answer.markdown.length > room ? null : await writeOut(answer.markdown)
    if (markdown === null || markdown.length > room) {
      blocks.push({ page, block, state: 'limit' as const })
      continue
    }
    room -= markdown.length
    blocks.push({ page, block, state, path: answer.source.path, title: answer.source.title, markdown })
  }
  return { syncedBlocks: blocks }
}

/** Search marks its matches with HTML, which says nothing to a model. */
const plainSnippet = (snippet: string): string => snippet
  .replace(/<\/?mark>/g, '')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&amp;/g, '&')

const filterFields = {
  space: t.Optional(t.String({ description: 'Only pages of this space, which is the first part of the path.' })),
  pathPrefix: t.Optional(t.String({ description: 'Only pages whose path starts with this.' })),
}

const attachmentOf = ({ asset, pages }: AssetUsageView) => ({
  id: asset.id,
  filename: asset.filename,
  folder: asset.folder,
  mimeType: asset.mime,
  size: asset.size,
  url: asset.url,
  createdAt: asset.createdAt,
  usedBy: pages.map((page) => page.path),
})

/** The place of a thread in words. How the wiki finds it again is of no use to a model. */
const commentOf = ({ path: _path, anchor, ...comment }: CommentView) => ({
  ...comment,
  anchor: anchor && { state: anchor.state, quote: anchor.quote, blockId: anchor.blockId, blockKind: anchor.kind },
})

const readAttachment = async (asset: AssetView, { assetStorage }: ToolContext): Promise<Result<ArrayBuffer, string>> => {
  if (asset.size > MAX_ATTACHMENT_BYTES) return err('This attachment is larger than 1 MiB. Open it in the wiki instead.')
  if (!TEXT_MIME.test(asset.mime) && !IMAGE_MIME.test(asset.mime)) return err(`Attachments of type ${asset.mime} cannot be read here. Open it in the wiki instead.`)
  const stored = await assetStorage.get(asset.storageName)
  return stored ? ok(await new Response(stored.body).arrayBuffer()) : err('The file of this attachment is missing.')
}

export const readTools: readonly Tool[] = [
  readTool({
    name: 'get_current_user',
    title: 'Current user',
    description: 'Who this API key acts for, and what it may do.',
    scope: null,
    fields: {},
  }, async (_args, { services, key, principal }) => {
    const user = await services.users.findById(principal.id)
    return ok({ data: {
      id: principal.id,
      name: user?.name ?? null,
      role: principal.role,
      apiKey: { name: key.name, scopes: key.scopes, expiresAt: key.expiresAt },
    } })
  }),

  readTool({
    name: 'list_spaces',
    title: 'List spaces',
    description: 'The spaces that you can read, each with its name, your role in it and the number of pages. The key is the first part of the paths. An archived space cannot be changed.',
    scope: 'page:read',
    fields: pagingFields,
  }, async (args, context) => {
    const { items, ...rest } = paged((await context.services.spaces.list(context.principal))
      .map(({ key, name, description, type, state, role, pages, updatedAt }) => ({ key, name, description, type, state, role, pages, updatedAt })), args)
    return ok({ data: { spaces: items, ...rest } })
  }),

  readTool({
    name: 'list_pages',
    title: 'List pages',
    description: 'Pages in the order of their paths, without their text. Use search to find pages by what they say.',
    scope: 'page:read',
    fields: { ...filterFields, ...pagingFields },
  }, async ({ space, pathPrefix, ...paging }, context) => {
    const { items, ...rest } = paged((await visiblePages(context))
      .filter((page) => (space === undefined || page.spaceKey === space) && page.path.startsWith(pathPrefix ?? ''))
      .sort((a, b) => a.path.localeCompare(b.path)), paging)
    return ok({ data: { pages: items.map(summaryOf), ...rest } })
  }),

  readTool({
    name: 'get_page',
    title: 'Read a page',
    description: 'The Markdown text and the properties of a page. `updatedAt` is the version that changes are based on. Long pages come in parts: pass `nextOffset` as `offset`. A ```synced fence shows a block of another page; `syncedBlocks` has what each one shows, where you can read it.',
    scope: 'page:read',
    fields: {
      path: t.String({ minLength: 1, description: 'Path of the page, for example "docs/setup".' }),
      offset: t.Optional(t.Number({ multipleOf: 1, minimum: 0, description: 'First character of the text to return.' })),
    },
  }, async ({ path, offset = 0 }, context) => {
    const { services, principal } = context
    const found = await services.pageAccess.read(principal, normalizePath(path))
    if (!found.ok) return err(missingPage(normalizePath(path)))
    const { page, redirectedFrom } = found.value
    const end = offset + MAX_PAGE_CHARACTERS
    return ok({ data: {
      ...summaryOf(page),
      redirectedFrom,
      createdAt: page.createdAt,
      content: page.content.slice(offset, end),
      nextOffset: end < page.content.length ? end : null,
      ...await syncedBlocksOf(page.content, context),
    } })
  }),

  readTool({
    name: 'search',
    title: 'Search pages',
    description: 'Find pages by title, summary and text, and the rows of Bases also by their values. Put a phrase in double quotes, and a minus before a word to exclude it. Comments and attachments have their own tools.',
    scope: 'search:read',
    fields: {
      query: t.String({ minLength: 1, maxLength: 500 }),
      label: t.Optional(t.String({ description: 'Only pages with this label.' })),
      ...filterFields,
      ...pagingFields,
    },
  }, async ({ query, label, space, pathPrefix, ...rest }, context) => {
    const paths = new Set((await visiblePages(context)).map((page) => page.path))
    const { limit, offset } = pagingOf(rest)
    const found = await context.services.search.search(
      query,
      { limit, offset, scope: 'page', filters: { label, spaceKey: space, pathPrefix } },
      { reader: context.principal, readablePaths: [...paths], canRead: (path) => paths.has(path) },
    )
    return ok({ data: {
      hits: found.hits.map((hit) => ({ path: hit.path, title: hit.title, snippet: plainSnippet(hit.snippet), updatedAt: hit.updatedAt })),
      total: found.total,
      nextOffset: found.hasMore ? offset + limit : null,
    } })
  }),

  readTool({
    name: 'list_comments',
    title: 'List comments',
    description: 'The comments on a page, oldest first. `threadId` names the comment that a reply answers, `anchor` the words or block that a thread is about.',
    scope: 'comment:read',
    fields: { path: t.String({ minLength: 1 }), ...pagingFields },
  }, async ({ path, ...paging }, context) => {
    const page = await readablePage(path, context)
    if (!page.ok) return page
    const { services, principal } = context
    const policy = await services.comments.policy(page.value.path, principal)
    const comments = await services.comments.list(page.value.path)
    if (!policy.ok || !comments.ok || !policy.value.visible || !can(principal, 'comment:read', { path: page.value.path })) {
      return err('This key may not read the comments of this page.')
    }
    const { items, ...rest } = paged(comments.value, paging)
    return ok({ data: { path: page.value.path, comments: items.map(commentOf), ...rest } })
  }),

  readTool({
    name: 'list_attachments',
    title: 'List attachments',
    description: 'Files that are used in pages you can read.',
    scope: 'asset:read',
    fields: {
      path: t.Optional(t.String({ minLength: 1, description: 'Only files used in this page.' })),
      filename: t.Optional(t.String({ description: 'Only files whose name contains this.' })),
      ...pagingFields,
    },
  }, async ({ path, filename, ...paging }, context) => {
    const page = path === undefined ? null : await readablePage(path, context)
    if (page && !page.ok) return page
    const usage = await context.services.assets.usage(context.principal)
    if (!usage.ok) return err('This key may not read attachments.')
    const needle = filename?.toLowerCase() ?? ''
    const { items, ...rest } = paged(usage.value
      .filter(({ asset, pages }) => asset.filename.toLowerCase().includes(needle)
        && (!page || pages.some((used) => used.path === page.value.path)))
      .sort((a, b) => a.asset.filename.localeCompare(b.asset.filename) || a.asset.id.localeCompare(b.asset.id)), paging)
    return ok({ data: { attachments: items.map(attachmentOf), ...rest } })
  }),

  readTool({
    name: 'read_attachment',
    title: 'Read an attachment',
    description: 'The content of a text file or an image of up to 1 MiB.',
    scope: 'asset:read',
    fields: { id: t.String({ minLength: 1, description: '`id` from list_attachments.' }) },
  }, async ({ id }, context) => {
    const usage = await context.services.assets.usage(context.principal)
    const found = usage.ok ? usage.value.find(({ asset }) => asset.id === id) : undefined
    if (!found) return err('There is no such attachment, or this key may not read it.')
    const file = await readAttachment(found.asset, context)
    if (!file.ok) return file
    const data = attachmentOf(found)
    return ok({ data, content: [IMAGE_MIME.test(found.asset.mime)
      ? { type: 'image', data: Buffer.from(file.value).toString('base64'), mimeType: found.asset.mime }
      : { type: 'text', text: new TextDecoder().decode(file.value) }] })
  }),

  readTool({
    name: 'list_members',
    title: 'List members',
    description: 'People who wrote or own a page you can read, and yourself.',
    scope: 'member:read',
    fields: pagingFields,
  }, async (args, context) => {
    const pages = await visiblePages(context)
    const ids = new Set([context.principal.id, ...pages.flatMap((page) => [page.authorId ?? [], page.ownerId ?? []].flat())])
    const { items, ...rest } = paged([...ids].sort(), args)
    const users = await Promise.all(items.map((id) => context.services.users.findById(id)))
    return ok({ data: { members: users.filter(isUserActive).map(({ id, name, role }) => ({ id, name, role })), ...rest } })
  }),
]
