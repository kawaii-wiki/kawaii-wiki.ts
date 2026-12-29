import { t } from 'elysia'
import type { AppError, Result, ReviewAction } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AutomationEvent } from '../../services/webhooks.ts'
import type { ReviewOutcome } from '../../services/reviews.ts'
import type { Services } from '../../services/index.ts'
import { unwrap } from '../errors.ts'
import type { PageChangedAction } from '../page-write.ts'
import { reviewSnapshot } from '../review-events.ts'
import { pageSnapshot } from '../representations.ts'
import type { BaseApp } from '../base.ts'

export interface ReviewRoutesContext {
  readonly logger: StructuredLogger
  readonly emitPageChanged: (action: PageChangedAction, path: string) => void
  readonly publishAutomation: (event: AutomationEvent) => Promise<void>
}

const EVENTS = {
  submit: { audit: 'page.review.submit', webhook: 'page.review_submitted', notification: 'requested' },
  approve: { audit: 'page.review.approve', webhook: 'page.review_approved', notification: 'approved' },
  'request-changes': { audit: 'page.review.request_changes', webhook: 'page.review_changes_requested', notification: 'changes-requested' },
  withdraw: { audit: 'page.review.withdraw', webhook: 'page.review_withdrawn', notification: 'withdrawn' },
  revoke: { audit: 'page.review.revoke', webhook: 'page.review_revoked', notification: 'revoked' },
} as const satisfies Record<ReviewAction, { audit: string; webhook: string; notification: string }>

const reviewerSchema = t.Object({ type: t.Union([t.Literal('user'), t.Literal('group')]), id: t.String() })
const pathQuery = { query: t.Object({ path: t.String() }) }

export const createReviewRoutes = ({ logger, emitPageChanged, publishAutomation }: ReviewRoutesContext) => (app: BaseApp) => {
  /** Tell everyone about a stored decision, and answer with what the page says now. */
  const finish = async (services: Services, result: Result<ReviewOutcome, AppError>) => {
    const { action, page, review, approvals, recipients, actor } = unwrap(result)
    const event = EVENTS[action]
    audit(logger, event.audit, {
      userId: actor.id, path: page.path, reviewId: review.id, revisionId: review.revisionId,
      step: review.step, approvals, requiredApprovals: review.requiredApprovals,
    })
    await services.notifications.notifyReview(recipients, event.notification, page, actor.name)
    emitPageChanged('updated', page.path)
    // One of several approvals is in the audit log. Integrations hear of the last one.
    if (action !== 'approve' || review.step === 'approved') {
      await publishAutomation({
        type: event.webhook,
        actorId: actor.id,
        data: { page: pageSnapshot(page), review: reviewSnapshot(review, page) },
      })
    }
    return { review: await services.reviews.summary(page) }
  }

  return app
    .get('/api/page/review', async ({ query, services, principal }) =>
      unwrap(await services.reviews.forPage(principal, query.path)), pathQuery)
    .get('/api/page/review/reviewers', async ({ query, services, principal }) =>
      ({ reviewers: unwrap(await services.reviews.candidates(principal, query.path)) }), pathQuery)
    .post('/api/page/review/submit', async ({ body, services, principal }) =>
      finish(services, await services.reviews.submit(principal, body)), {
      body: t.Object({
        path: t.String(),
        expectedUpdatedAt: t.Optional(t.Union([t.Number(), t.Null()])),
        reviewers: t.Optional(t.Array(reviewerSchema)),
        message: t.Optional(t.String()),
      }),
    })
    .post('/api/page/review/approve', async ({ body, services, principal }) =>
      finish(services, await services.reviews.decide(principal, 'approve', body)), {
      body: t.Object({ path: t.String(), revisionId: t.String(), comment: t.Optional(t.String()) }),
    })
    .post('/api/page/review/request-changes', async ({ body, services, principal }) =>
      finish(services, await services.reviews.decide(principal, 'request-changes', body)), {
      body: t.Object({ path: t.String(), revisionId: t.String(), comment: t.String() }),
    })
    .post('/api/page/review/withdraw', async ({ body, services, principal }) =>
      finish(services, await services.reviews.decide(principal, 'withdraw', body)), {
      body: t.Object({ path: t.String(), revisionId: t.Optional(t.String()), comment: t.Optional(t.String()) }),
    })
    .post('/api/page/review/revoke', async ({ body, services, principal }) =>
      finish(services, await services.reviews.decide(principal, 'revoke', body)), {
      body: t.Object({ path: t.String(), revisionId: t.Optional(t.String()), comment: t.String() }),
    })
    .get('/api/reviews/waiting', async ({ services, principal }) =>
      ({ reviews: unwrap(await services.reviews.waitingFor(principal)) }))
    .get('/api/admin/reviews', async ({ query, services, principal }) =>
      unwrap(await services.reviews.overview(principal, query)), {
      query: t.Object({
        show: t.Optional(t.Union([t.Literal('all'), t.Literal('verified'), t.Literal('unverified'), t.Literal('stale')])),
        state: t.Optional(t.String()),
        spaceKey: t.Optional(t.String()),
        ownerId: t.Optional(t.String()),
        limit: t.Optional(t.Numeric()),
        offset: t.Optional(t.Numeric()),
      }),
    })
    .get('/api/admin/review-policies', async ({ services, principal }) =>
      ({ policies: unwrap(await services.reviews.listPolicies(principal)) }))
    .post('/api/admin/review-policies', async ({ body, services, principal }) => {
      const policy = unwrap(await services.reviews.savePolicy(principal, body))
      const { id: policyId, pathPrefix, requiredApprovals, separateDuties, validDays, remindDays, reviewers } = policy
      audit(logger, body.id ? 'admin.review_policy.update' : 'admin.review_policy.create', {
        userId: principal?.id ?? null, policyId, pathPrefix, requiredApprovals, separateDuties, validDays, remindDays,
        reviewers: reviewers.map(({ type, id }) => `${type}:${id}`),
      })
      return { policy }
    }, {
      body: t.Object({
        id: t.Optional(t.String()),
        pathPrefix: t.String(),
        requiredApprovals: t.Number(),
        separateDuties: t.Boolean(),
        reviewers: t.Array(reviewerSchema),
        validDays: t.Union([t.Number(), t.Null()]),
        remindDays: t.Number(),
      }),
    })
    .delete('/api/admin/review-policies/:id', async ({ params, services, principal }) => {
      const result = unwrap(await services.reviews.deletePolicy(principal, params.id))
      audit(logger, 'admin.review_policy.delete', { userId: principal?.id ?? null, policyId: result.id })
      return result
    }, { params: t.Object({ id: t.String() }) })
}
