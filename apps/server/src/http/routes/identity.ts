/** What an administrator does about SAML, LDAP and SCIM. */
import { t } from 'elysia'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { BaseApp } from '../base.ts'
import { unwrap } from '../errors.ts'

export const createIdentityRoutes = ({ logger }: { readonly logger: StructuredLogger }) => (app: BaseApp) =>
  app
    .get('/api/admin/identity', async ({ services, principal }) => unwrap(await services.identity.overview(principal)))
    .post('/api/admin/identity/ldap/:provider/test', async ({ params, services, principal }) =>
      unwrap(await services.identity.testDirectory(principal, params.provider)),
    { params: t.Object({ provider: t.String() }) })
    .post('/api/admin/identity/ldap/:provider/sync', async ({ params, services, principal }) => {
      const report = unwrap(await services.identity.syncDirectory(principal, params.provider))
      audit(logger, 'admin.identity.sync', { userId: principal?.id ?? null, provider: params.provider })
      return report
    }, { params: t.Object({ provider: t.String() }) })
    .post('/api/admin/identity/link-requests/:id/approve', async ({ params, services, principal }) => {
      const request = unwrap(await services.identity.approveLinkRequest(principal, params.id))
      audit(logger, 'auth.link.approve', { userId: principal?.id ?? null, targetUserId: request.userId, provider: request.provider })
      return { request }
    }, { params: t.Object({ id: t.String() }) })
    .delete('/api/admin/identity/link-requests/:id', async ({ params, services, principal }) => {
      const dismissed = unwrap(await services.identity.dismissLinkRequest(principal, params.id))
      audit(logger, 'auth.link.dismiss', { userId: principal?.id ?? null, request: dismissed.id })
      return dismissed
    }, { params: t.Object({ id: t.String() }) })
    .post('/api/admin/identity/providers/:provider/end-sessions', async ({ params, services, principal }) => {
      const ended = unwrap(await services.identity.endSessions(principal, params.provider))
      audit(logger, 'auth.provider.sessions_ended', { userId: principal?.id ?? null, provider: params.provider, users: ended.users })
      return ended
    }, { params: t.Object({ provider: t.String() }) })
