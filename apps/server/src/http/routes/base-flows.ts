/** Forms and automations of Bases. */
import { t } from 'elysia'
import { type Principal, forbidden, validationError } from '@kawaii-wiki/core'
import type { BaseApp } from '../base.ts'
import { HttpError, unwrap } from '../errors.ts'
import { runPageWrite, type PageWriteEffectsInput } from '../page-write.ts'
import type { RequestIpServer } from '../rate-limit.ts'

/** What an answer to a form may take at most. Nobody needs to sign in to send one, so no more than this is read. */
const MAX_ANSWER_BYTES = 512 * 1024

const tooLarge = (): HttpError => new HttpError(validationError('The answer is too large', 'values'))

/**
 * The body of an answer. Only JSON, which a browser does not send to another site without asking it
 * first, and read no further than the limit.
 */
const readAnswer = async ({ request }: { readonly request: Request }, contentType: string): Promise<unknown> => {
  if (contentType !== 'application/json') throw new HttpError(validationError('A form is sent as JSON', 'values'))
  if (Number(request.headers.get('content-length')) > MAX_ANSWER_BYTES) throw tooLarge()
  const reader = request.body?.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel()
      throw tooLarge()
    }
    text += decoder.decode(value, { stream: true })
  }
  try {
    return JSON.parse(text + decoder.decode()) as unknown
  } catch {
    throw new HttpError(validationError('A form is sent as JSON', 'values'))
  }
}

export interface BaseFlowRoutesContext {
  readonly pageWriteEffects: (input: PageWriteEffectsInput) => Promise<void>
  /** Counts the requests of one visitor. */
  readonly enforceFormLimit: (kind: 'read' | 'submit', request: Request, server: RequestIpServer | null | undefined, principal: Principal | null) => void
  /** Counts an answer to one form, from whomever. False when it has taken enough for now. */
  readonly admitAnswer: (token: string) => boolean
  /** The other addresses that the web app is served from, besides the one of the request. */
  readonly trustedOrigins: readonly string[]
  readonly trustProxyHeaders: boolean
}

/**
 * Whether a browser sends this for a page of another site. An answer needs no sign-in on a public
 * form, so without this any site could send answers through the people who visit it. What is not a
 * browser says nothing about itself, and meets the limits and the ticket alone.
 */
export const isFromAnotherSite = (request: Request, trusted: readonly string[], trustProxyHeaders: boolean): boolean => {
  const origin = request.headers.get('origin')
  if (origin && trusted.includes(origin)) return false
  const site = request.headers.get('sec-fetch-site')
  if (site) return site !== 'same-origin' && site !== 'none'
  if (!origin) return false
  const host = (trustProxyHeaders && request.headers.get('x-forwarded-host')) || request.headers.get('host')
  try {
    return new URL(origin).host !== host
  } catch {
    return true
  }
}

const viewId = t.Object({ viewId: t.String() })
const baseId = t.Object({ id: t.String() })
const automationId = t.Object({ id: t.String(), automationId: t.String() })
const token = t.Object({ token: t.String({ minLength: 16, maxLength: 100 }) })
const automation = {
  name: t.Optional(t.String()),
  enabled: t.Optional(t.Boolean()),
  trigger: t.Optional(t.Unknown()),
  actions: t.Optional(t.Unknown()),
}

export const createBaseFlowRoutes = ({ pageWriteEffects, enforceFormLimit, admitAnswer, trustedOrigins, trustProxyHeaders }: BaseFlowRoutesContext) => (app: BaseApp) =>
  app
    .get('/api/base-views/:viewId/form', async ({ params, services, principal }) =>
      ({ form: unwrap(await services.baseForms.publication(principal, params.viewId)) }), { params: viewId })
    .put('/api/base-views/:viewId/form', async ({ params, body, services, principal }) =>
      ({ form: unwrap(await services.baseForms.open(principal, params.viewId, body)) }), {
      params: viewId,
      body: t.Object({ audience: t.String(), maxAnswers: t.Optional(t.Number()) }),
    })
    .delete('/api/base-views/:viewId/form', async ({ params, services, principal }) =>
      ({ form: unwrap(await services.baseForms.close(principal, params.viewId)) }), { params: viewId })

    // What whoever has the address of a form can do: see what it asks, and answer it.
    .get('/api/forms/:token', async ({ params, services, principal, request, server, set }) => {
      enforceFormLimit('read', request, server, principal)
      set.headers['cache-control'] = 'private, no-store'
      set.headers['x-robots-tag'] = 'noindex'
      return { form: unwrap(await services.baseForms.read(principal, params.token)) }
    }, { params: token })
    .post('/api/forms/:token', async ({ params, body, services, principal, request, server }) => {
      if (isFromAnotherSite(request, trustedOrigins, trustProxyHeaders)) {
        throw new HttpError(forbidden('A form can only be sent from the pages of this wiki'))
      }
      enforceFormLimit('submit', request, server, principal)
      const taken = unwrap(await services.baseForms.submit(principal, params.token, body, () => admitAnswer(params.token)))
      if (taken.page && taken.owner) {
        await runPageWrite(pageWriteEffects, {
          action: 'created', page: taken.page, principal: taken.owner, auditAction: 'page.create',
          auditData: { source: 'form', base: taken.baseId, submittedBy: principal?.id ?? null }, automationType: 'page.created',
        })
      }
      // Nothing about the row: whoever answers need not be able to see it.
      return { received: true }
    }, {
      parse: readAnswer,
      params: token,
      body: t.Object({ ticket: t.String({ maxLength: 500 }), values: t.Record(t.String(), t.Unknown()), website: t.Optional(t.String()) }),
    })

    .get('/api/bases/:id/automations', async ({ params, services, principal }) =>
      unwrap(await services.baseAutomations.list(principal, params.id)), { params: baseId })
    .post('/api/bases/:id/automations', async ({ params, body, services, principal }) =>
      ({ automation: unwrap(await services.baseAutomations.create(principal, params.id, body)) }), {
      params: baseId,
      body: t.Object(automation),
    })
    .patch('/api/bases/:id/automations/:automationId', async ({ params, body, services, principal }) =>
      ({ automation: unwrap(await services.baseAutomations.update(principal, params.id, params.automationId, body)) }), {
      params: automationId,
      body: t.Object(automation),
    })
    .delete('/api/bases/:id/automations/:automationId', async ({ params, services, principal }) =>
      unwrap(await services.baseAutomations.remove(principal, params.id, params.automationId)), { params: automationId })
