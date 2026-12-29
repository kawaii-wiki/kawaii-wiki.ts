import { t } from 'elysia'
import { can, err, normalizePath, ok } from '@kawaii-wiki/core'
import { pageAtVersion, refusal, writeTool, type Tool } from './tool.ts'

const pathField = { path: t.String({ minLength: 1, description: 'Path of the page, for example "docs/setup".' }) }
const versionField = {
  expectedUpdatedAt: t.Number({ description: '`updatedAt` of the page as you read it. The call is refused when the page has changed since.' }),
}
const pageFields = {
  description: t.Optional(t.String({ description: 'Summary. Taken from the text when left out.' })),
  labels: t.Optional(t.Array(t.String(), { maxItems: 50 })),
  status: t.Optional(t.String({ enum: ['draft', 'in-review', 'verified', 'outdated'], description: 'Drafts are only visible to people who can edit them.' })),
}

type Status = 'draft' | 'in-review' | 'verified' | 'outdated'
const withStatus = <T extends { readonly status?: string }>({ status, ...rest }: T) =>
  ({ ...rest, ...(status === undefined ? {} : { status: status as Status }) })

export const writeTools: readonly Tool[] = [
  writeTool({
    name: 'create_page',
    title: 'Create a page',
    description: 'Create a page at a path that has none. It is a draft unless `status` says otherwise.',
    scope: 'page:write',
    action: 'page.create',
    permission: 'page:create',
    destructive: false,
    fields: { ...pathField, title: t.String({ minLength: 1 }), content: t.String({ description: 'Markdown.' }), ...pageFields },
  }, async (input, context) => {
    const created = await context.commands.create(withStatus(input), context.principal)
    if (!created.ok) return await refusal(created.error, input.path, context)
    return ok({ updatedAt: created.value.page.updatedAt })
  }),

  writeTool({
    name: 'update_page',
    title: 'Change a page',
    description: 'Replace the title, the whole text or properties of a page. What you leave out stays. The version before is kept in the page history.',
    scope: 'page:write',
    action: 'page.update',
    permission: 'page:update',
    destructive: true,
    fields: { ...pathField, ...versionField, title: t.Optional(t.String({ minLength: 1 })), content: t.Optional(t.String({ description: 'The whole new Markdown text.' })), ...pageFields },
  }, async ({ path, ...patch }, context) => {
    const page = await pageAtVersion(path, patch.expectedUpdatedAt, context)
    if (!page.ok) return page
    if (Object.keys(patch).length === 1) return err('Nothing to change: give a title, content, description, labels or status.')
    const updated = await context.commands.update(path, withStatus(patch), context.principal)
    if (!updated.ok) return await refusal(updated.error, path, context)
    return ok({ updatedAt: updated.value.page.updatedAt })
  }),

  writeTool({
    name: 'move_page',
    title: 'Move a page',
    description: 'Give a page another path. The old path leads to the new one, and links in other pages are rewritten. The first part of the path is the space, which decides who can read the page. Nothing leads from outside into a personal space (its key starts with ~).',
    scope: 'page:write',
    action: 'page.move',
    permission: 'page:move',
    destructive: true,
    fields: { ...pathField, newPath: t.String({ minLength: 1 }), ...versionField },
  }, async ({ path, newPath, expectedUpdatedAt }, context) => {
    const target = normalizePath(newPath)
    if (!can(context.principal, 'page:read', { path: target })) return err(`This key may not do this at "${target}".`)
    const page = await pageAtVersion(path, expectedUpdatedAt, context)
    if (!page.ok) return page
    const moved = await context.commands.move(path, target, context.principal)
    if (!moved.ok) return await refusal(moved.error, target, context)
    return ok({ newPath: moved.value.page.path, updatedAt: moved.value.page.updatedAt })
  }),

  writeTool({
    name: 'delete_page',
    title: 'Delete a page',
    description: 'Move a page to the trash, from where people can restore it.',
    scope: 'page:delete',
    action: 'page.delete',
    permission: 'page:delete',
    destructive: true,
    fields: { ...pathField, ...versionField },
  }, async ({ path, expectedUpdatedAt }, context) => {
    const page = await pageAtVersion(path, expectedUpdatedAt, context)
    if (!page.ok) return page
    const removed = await context.commands.remove(path, context.principal)
    return removed.ok ? ok({}) : await refusal(removed.error, path, context)
  }),

  writeTool({
    name: 'add_comment',
    title: 'Comment on a page',
    description: 'Add a comment to a page, in the name of the person this key belongs to.',
    scope: 'comment:write',
    action: 'comment.create',
    // Some pages take comments from people without the general permission; the comment service decides.
    permission: null,
    destructive: false,
    fields: { ...pathField, body: t.String({ minLength: 1, maxLength: 5000, description: 'Markdown.' }) },
  }, async ({ path, body }, context) => {
    if (!context.allowComment()) return err('Too many comments. Try again in a minute.')
    const added = await context.commands.addComment(path, body, context.principal)
    return added.ok ? ok({ commentId: added.value.comment.id }) : await refusal(added.error, path, context)
  }),
]
