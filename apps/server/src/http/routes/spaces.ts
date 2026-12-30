import { t } from 'elysia'
import { isPersonalSpaceKey, spaceKeyOf, type Principal } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { Services } from '../../services/index.ts'
import type { SpaceView } from '../../services/spaces.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import type { AssetStorage } from '../../storage/assets.ts'
import { removeFile } from '../asset-files.ts'
import type { BaseApp } from '../base.ts'
import { unwrap } from '../errors.ts'
import type { PageCommands } from '../page-commands.ts'
import { removedPagePayload, type PageWriteEffects } from '../page-write.ts'

export interface SpaceRoutesContext {
  readonly logger: StructuredLogger
  readonly commands: PageCommands
  readonly pageWriteEffects: PageWriteEffects
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
  readonly assetStorage: AssetStorage
}

const accessSchema = t.Union([t.Literal('site'), t.Literal('members')])
const aiPolicySchema = t.Union([t.Literal('off'), t.Literal('local'), t.Literal('any')])
const subjectTypeSchema = t.Union([t.Literal('everyone'), t.Literal('group'), t.Literal('user')])
const keyParams = { params: t.Object({ key: t.String({ minLength: 1 }) }) }
const detailFields = {
  description: t.Optional(t.String()),
  icon: t.Optional(t.String()),
  access: t.Optional(accessSchema),
  publicSharing: t.Optional(t.Boolean()),
  aiPolicy: t.Optional(aiPolicySchema),
}

const slice = <T>(items: readonly T[], limit = 100, offset = 0) => {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 1_000)
  const safeOffset = Math.max(Math.trunc(offset), 0)
  return { items: items.slice(safeOffset, safeOffset + safeLimit), total: items.length, limit: safeLimit, offset: safeOffset }
}

/** What webhooks are told about a space. */
const spaceSnapshot = ({ key, name, description, icon, access, state, publicSharing, aiPolicy, updatedAt }: SpaceView) =>
  ({ key, name, description, icon, access, state, publicSharing, aiPolicy, updatedAt })

export const createSpaceRoutes = ({ logger, commands, pageWriteEffects, publishAutomation, assetStorage }: SpaceRoutesContext) => {
  /** The audit log and webhooks leave personal spaces out by the path. */
  const announce = async (event: string, principal: Principal | null, space: SpaceView, data: Record<string, unknown> = {}): Promise<void> => {
    audit(logger, `space.${event}`, { userId: principal?.id ?? null, path: space.key, ...data })
    await publishAutomation({ type: `space.${event}d`, actorId: principal?.id ?? null, data: { path: space.key, space: spaceSnapshot(space) } })
  }

  const auditMember = (event: 'set' | 'remove', principal: Principal | null, key: string, member: Record<string, unknown>): void =>
    audit(logger, `space.member.${event}`, { userId: principal?.id ?? null, path: key, ...member })

  /** Everything that a space holds, for good. Returns the number of pages. */
  const purgeContent = async (services: Services, principal: Principal | null, key: string): Promise<number> => {
    const pages = [...await services.pages.allActive(), ...await services.pages.trash()].filter((page) => spaceKeyOf(page.path) === key)
    const held = (await services.authz.policy()).restrictions
    for (const { path } of pages) {
      const page = await services.pages.findAny(path)
      unwrap(await services.pages.purge(path, principal))
      await pageWriteEffects({
        action: 'deleted',
        path,
        held,
        principal,
        auditAction: 'page.purge',
        automation: { type: 'page.purged', actorId: principal?.id ?? null, data: { path, ...removedPagePayload(page) } },
        // An event could reach its readers after the key is free, when it no longer says that the path was closed.
        unseen: true,
      })
    }
    // Without the space nothing says any more that its paths were closed. What an open space leaves behind was never hidden,
    // and its files stay, as they do when a page is removed for good.
    if (await services.spaces.isClosed(key)) {
      await services.pages.forgetSpace(key)
      for (const asset of await services.assets.eraseSpace(key)) await removeFile(assetStorage, asset)
    }
    return pages.length
  }

  const setState = async (
    services: Services,
    principal: Principal | null,
    key: string,
    state: 'active' | 'archived' | 'deleted',
    event: string,
  ): Promise<{ space: SpaceView }> => {
    const space = unwrap(await services.spaces.setState(principal, key, state))
    await announce(event, principal, space)
    return { space }
  }

  return (app: BaseApp) =>
    app
      .get('/api/spaces', async ({ query, services, principal }) => {
        unwrap(await services.pageAccess.requireRead(principal))
        const spaces = await services.spaces.list(principal, query.state === 'deleted' ? ['deleted'] : undefined)
        const { items, ...rest } = slice(spaces, query.limit, query.offset)
        return { spaces: items, ...rest }
      }, {
        query: t.Object({
          limit: t.Optional(t.Numeric()),
          offset: t.Optional(t.Numeric()),
          /** Deleted spaces that can be restored. */
          state: t.Optional(t.Literal('deleted')),
        }),
      })
      .post('/api/spaces', async ({ body, services, principal }) => {
        const space = unwrap(await services.spaces.create(principal, body))
        await announce('create', principal, space, { access: space.access })
        return { space }
      }, { body: t.Object({ key: t.Optional(t.String()), name: t.String(), ...detailFields }) })
      .put('/api/spaces/order', async ({ body, services, principal }) => {
        const spaces = unwrap(await services.spaces.setOrder(principal, body.keys))
        audit(logger, 'space.order', { userId: principal?.id ?? null, keys: body.keys.filter((key) => !isPersonalSpaceKey(key)) })
        return { spaces }
      }, { body: t.Object({ keys: t.Array(t.String(), { maxItems: 1_000 }) }) })
      .post('/api/spaces/personal', async ({ body, services, principal }) =>
        unwrap(await services.spaces.openPersonal(principal, body?.name)), {
        body: t.Optional(t.Object({ name: t.Optional(t.String()) })),
      })
      .get('/api/spaces/:key', async ({ params, services, principal }) => {
        unwrap(await services.pageAccess.requireRead(principal))
        return { space: unwrap(await services.spaces.get(principal, params.key)) }
      }, keyParams)
      .patch('/api/spaces/:key', async ({ params, body, services, principal }) => {
        const before = unwrap(await services.spaces.get(principal, params.key))
        const space = unwrap(await services.spaces.update(principal, params.key, body))
        if (body.access === 'members') await services.assets.settleSpace(space.key)
        await announce('update', principal, space, {
          fields: Object.keys(body),
          ...(before.access === space.access ? {} : { access: space.access, previousAccess: before.access }),
          ...(before.publicSharing === space.publicSharing ? {} : { publicSharing: space.publicSharing }),
          ...(before.aiPolicy === space.aiPolicy ? {} : { aiPolicy: space.aiPolicy }),
          ...(before.owner?.id === space.owner?.id ? {} : { ownerId: space.owner?.id ?? null }),
        })
        return { space }
      }, {
        ...keyParams,
        body: t.Object({ name: t.Optional(t.String()), ownerId: t.Optional(t.Union([t.String(), t.Null()])), ...detailFields }),
      })
      .post('/api/spaces/:key/archive', ({ params, services, principal }) =>
        setState(services, principal, params.key, 'archived', 'archive'), keyParams)
      .post('/api/spaces/:key/unarchive', ({ params, services, principal }) =>
        setState(services, principal, params.key, 'active', 'unarchive'), keyParams)
      .delete('/api/spaces/:key', ({ params, services, principal }) =>
        setState(services, principal, params.key, 'deleted', 'delete'), keyParams)
      .post('/api/spaces/:key/restore', ({ params, services, principal }) =>
        setState(services, principal, params.key, 'active', 'restore'), keyParams)
      .delete('/api/spaces/:key/purge', async ({ params, services, principal }) => {
        const { key } = unwrap(await services.spaces.requirePurge(principal, params.key))
        const space = unwrap(await services.spaces.get(principal, key))
        const pages = await purgeContent(services, principal, key)
        await services.spaces.forget(key)
        await announce('purge', principal, space, { pages })
        return { key, pages }
      }, keyParams)
      .get('/api/spaces/:key/members', async ({ params, services, principal }) => ({
        members: unwrap(await services.spaces.members(principal, params.key)),
      }), keyParams)
      .get('/api/spaces/:key/candidates', async ({ params, services, principal }) => ({
        candidates: unwrap(await services.spaces.candidates(principal, params.key)),
      }), keyParams)
      .put('/api/spaces/:key/members', async ({ params, body: { role, ...member }, services, principal }) => {
        const members = unwrap(await services.spaces.setMember(principal, params.key, member, role))
        auditMember('set', principal, params.key, { ...member, role })
        return { members }
      }, {
        ...keyParams,
        body: t.Object({
          subjectType: subjectTypeSchema,
          subjectId: t.Optional(t.Union([t.String(), t.Null()])),
          role: t.Union([t.Literal('viewer'), t.Literal('editor'), t.Literal('full')]),
        }),
      })
      .delete('/api/spaces/:key/members', async ({ params, query, services, principal }) => {
        const members = unwrap(await services.spaces.removeMember(principal, params.key, query))
        auditMember('remove', principal, params.key, query)
        return { members }
      }, { ...keyParams, query: t.Object({ subjectType: subjectTypeSchema, subjectId: t.Optional(t.String()) }) })
      // Administrators see a personal space only when its owner can no longer sign in, and each use is in the audit log.
      .get('/api/admin/personal-spaces', async ({ services, principal }) => {
        const spaces = unwrap(await services.spaces.abandoned(principal))
        audit(logger, 'space.personal.list', { userId: principal?.id ?? null, owners: spaces.map(({ owner }) => owner.id) })
        return { spaces }
      })
      .post('/api/admin/personal-spaces/:key/hand-over', async ({ params, body, services, principal }) => {
        const owner = unwrap(await services.spaces.asOwnerOf(principal, params.key))
        const { pages } = unwrap(await commands.moveTree(params.key, body.toPath, owner))
        audit(logger, 'space.personal.hand_over', { userId: principal?.id ?? null, owner: await services.spaces.ownerOf(params.key), to: spaceKeyOf(body.toPath), pages: pages.length })
        return { pages: pages.map(({ path }) => path) }
      }, { ...keyParams, body: t.Object({ toPath: t.String({ minLength: 1 }) }) })
      .delete('/api/admin/personal-spaces/:key', async ({ params, services, principal }) => {
        const owner = unwrap(await services.spaces.asOwnerOf(principal, params.key))
        const ownerId = await services.spaces.ownerOf(params.key)
        const pages = await purgeContent(services, owner, params.key)
        await services.spaces.forget(params.key)
        audit(logger, 'space.personal.delete', { userId: principal?.id ?? null, owner: ownerId, pages })
        return { pages }
      }, keyParams)
}

/** After an account or a group changed: spaces that lost their last administrator go to those of the site. */
export const replaceMissingSpaceAdmins = async (services: Services, logger: StructuredLogger, principal: Principal | null): Promise<void> => {
  for (const key of await services.spaces.replaceMissingAdmins()) {
    audit(logger, 'space.admin.replace', { userId: principal?.id ?? null, path: key, group: 'admins' })
  }
}
