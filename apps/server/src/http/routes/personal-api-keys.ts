import { t } from 'elysia'
import type { Principal } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { BaseApp } from '../base.ts'
import { unwrap } from '../errors.ts'
import type { RequestIpServer } from '../rate-limit.ts'

export interface PersonalApiKeyRoutesContext {
  readonly logger: StructuredLogger
  readonly enforceCredentialLimit: (
    request: Request,
    server: RequestIpServer | null | undefined,
    scope: string,
    principal?: Principal | null,
  ) => void
}

const keyParams = { params: t.Object({ id: t.String() }) }

export const createPersonalApiKeyRoutes = ({ logger, enforceCredentialLimit }: PersonalApiKeyRoutesContext) => (app: BaseApp) => {
  const record = (action: 'create' | 'rotate' | 'revoke', principal: Principal | null, apiKeyId: string, data: Record<string, unknown> = {}): void =>
    audit(logger, `personal-api-key.${action}`, { userId: principal?.id ?? null, apiKeyId, ...data })

  return app
    .get('/api/me/api-keys', async ({ services, principal }) => ({
      apiKeys: unwrap(await services.personalApiKeys.list(principal)),
    }))
    .post('/api/me/api-keys', async ({ body, services, principal, request, server }) => {
      enforceCredentialLimit(request, server, 'personal-api-key', principal)
      const issued = unwrap(await services.personalApiKeys.create(principal, body))
      record('create', principal, issued.apiKey.id, { scopes: issued.apiKey.scopes, expiresAt: issued.apiKey.expiresAt })
      return issued
    }, {
      body: t.Object({
        name: t.String(),
        scopes: t.Array(t.String()),
        expiresAt: t.Optional(t.Union([t.Number(), t.Null()])),
      }),
    })
    .post('/api/me/api-keys/:id/rotate', async ({ params, services, principal, request, server }) => {
      enforceCredentialLimit(request, server, 'personal-api-key', principal)
      const issued = unwrap(await services.personalApiKeys.rotate(principal, params.id))
      record('rotate', principal, issued.apiKey.id)
      return issued
    }, keyParams)
    .delete('/api/me/api-keys/:id', async ({ params, services, principal }) => {
      const apiKey = unwrap(await services.personalApiKeys.revoke(principal, params.id))
      record('revoke', principal, apiKey.id)
      return { apiKey }
    }, keyParams)
    .get('/api/admin/personal-api-keys', async ({ services, principal }) => ({
      apiKeys: unwrap(await services.personalApiKeys.listAll(principal)),
    }))
    .delete('/api/admin/personal-api-keys/:id', async ({ params, services, principal }) => {
      const apiKey = unwrap(await services.personalApiKeys.revokeAny(principal, params.id))
      record('revoke', principal, apiKey.id, { ownerId: apiKey.userId })
      return { apiKey }
    }, keyParams)
}
