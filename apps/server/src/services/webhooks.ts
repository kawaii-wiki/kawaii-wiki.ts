import type { AppError, PageStatus, Principal, Result } from '@kawaii-wiki/core'
import { mentionsPersonalSpace } from '../observability/logging.ts'
import type {
  AutomationRuleType as AutomationRuleTypeValue,
  WebhookAutomationRepository,
  WebhookDeliveryRepository,
  WebhookDeliveryStatus as WebhookDeliveryStatusValue,
  WebhookSubscriptionRepository,
} from '../repositories/webhooks.ts'
import { createAutomationRules } from './webhooks/automation.ts'
import { createWebhookDelivery, type WebhookDeliveryPolicy } from './webhooks/delivery.ts'
import { type AUTOMATION_TRIGGERS, defaultFetcher, defaultResolver } from './webhooks/shared.ts'
import { createWebhookSubscriptions } from './webhooks/subscriptions.ts'

export interface WebhookFetchTarget {
  /** Validated address that the default transport pins for this request. */
  readonly address?: string
}

export type WebhookFetcher = (url: string, init: RequestInit, target?: WebhookFetchTarget) => Promise<Response>
export type WebhookHostnameResolver = (hostname: string) => Promise<readonly string[]>

export type WebhookDeliveryStatus = WebhookDeliveryStatusValue
export type AutomationRuleType = AutomationRuleTypeValue
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number]

export interface WebhookSubscriptionView {
  readonly id: string
  readonly name: string
  readonly targetUrl: string
  readonly eventTypes: readonly string[]
  readonly enabled: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export interface WebhookDeliveryView {
  readonly id: string
  readonly subscriptionId: string
  readonly subscriptionName: string | null
  readonly eventId: string
  readonly eventType: string
  readonly status: WebhookDeliveryStatus
  readonly attempts: number
  readonly nextAttemptAt: number | null
  readonly responseStatus: number | null
  readonly responseBody: string | null
  readonly error: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly deliveredAt: number | null
}

export interface AutomationRuleConditions {
  readonly pathPrefix?: string
  readonly label?: string
  readonly status?: PageStatus
  readonly authorId?: string
  readonly locale?: string
  readonly spaceKey?: string
}

export interface AutomationRuleActions {
  readonly addLabel?: string
  readonly setStatus?: PageStatus
  readonly setReviewAt?: number | null
  readonly moveToPath?: string
  readonly fireWebhookEvent?: string
}

export interface EventAutomationRuleConfig {
  readonly trigger: AutomationTrigger
  readonly conditions?: AutomationRuleConditions
  readonly actions: AutomationRuleActions
}

export interface LegacyPageUpdatedMetadataRuleConfig {
  readonly pathPrefix: string
  readonly label?: string
  readonly status?: PageStatus
}

export interface AutomationRuleView {
  readonly id: string
  readonly name: string
  readonly type: AutomationRuleType
  readonly enabled: boolean
  readonly priority: number
  readonly stopOnMatch: boolean
  readonly config: EventAutomationRuleConfig
  readonly createdAt: number
  readonly updatedAt: number
}

export interface CreateWebhookSubscriptionInput {
  readonly name?: string
  readonly targetUrl: string
  readonly secret: string
  readonly eventTypes: readonly string[]
  readonly enabled?: boolean
}

export interface UpdateWebhookSubscriptionInput {
  readonly name?: string
  readonly targetUrl?: string
  readonly secret?: string
  readonly eventTypes?: readonly string[]
  readonly enabled?: boolean
}

export interface CreateAutomationRuleInput {
  readonly name?: string
  readonly type: AutomationRuleType
  readonly enabled?: boolean
  readonly priority?: number
  readonly stopOnMatch?: boolean
  readonly config: EventAutomationRuleConfig | LegacyPageUpdatedMetadataRuleConfig
}

export interface UpdateAutomationRuleInput {
  readonly name?: string
  readonly enabled?: boolean
  readonly priority?: number
  readonly stopOnMatch?: boolean
  readonly config?: EventAutomationRuleConfig | LegacyPageUpdatedMetadataRuleConfig
}

export interface AutomationEvent {
  /**
   * Set this when the event may be published again after a failure. Each
   * webhook then gets it once, however often it is published.
   */
  readonly id?: string
  readonly type: string
  readonly actorId?: string | null
  readonly data: Record<string, unknown>
}

export interface WebhookPayload {
  readonly schemaVersion: 1
  readonly id: string
  readonly type: string
  readonly occurredAt: string
  readonly actor: { readonly id: string | null }
  readonly data: Record<string, unknown>
}

export interface WebhookService {
  listSubscriptions(principal: Principal | null): Promise<Result<WebhookSubscriptionView[], AppError>>
  createSubscription(
    principal: Principal | null,
    input: CreateWebhookSubscriptionInput,
  ): Promise<Result<WebhookSubscriptionView, AppError>>
  updateSubscription(
    principal: Principal | null,
    id: string,
    input: UpdateWebhookSubscriptionInput,
  ): Promise<Result<WebhookSubscriptionView, AppError>>
  deleteSubscription(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>
  listDeliveries(
    principal: Principal | null,
    filters?: { readonly status?: WebhookDeliveryStatus; readonly limit?: number },
  ): Promise<Result<WebhookDeliveryView[], AppError>>
  retryDelivery(principal: Principal | null, id: string): Promise<Result<WebhookDeliveryView, AppError>>
  listAutomationRules(principal: Principal | null): Promise<Result<AutomationRuleView[], AppError>>
  createAutomationRule(
    principal: Principal | null,
    input: CreateAutomationRuleInput,
  ): Promise<Result<AutomationRuleView, AppError>>
  updateAutomationRule(
    principal: Principal | null,
    id: string,
    input: UpdateAutomationRuleInput,
  ): Promise<Result<AutomationRuleView, AppError>>
  deleteAutomationRule(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>
  publish(event: AutomationEvent): Promise<WebhookDeliveryView[]>
  processDueDeliveries(limit?: number): Promise<WebhookDeliveryView[]>
}

export interface WebhookServiceOptions {
  readonly fetcher?: WebhookFetcher
  readonly resolver?: WebhookHostnameResolver
  readonly allowPrivateTargets?: boolean
  readonly now?: () => number
  readonly policy?: Partial<WebhookDeliveryPolicy>
  readonly onDeliveryFailure?: (deliveryId: string, status: number | null) => void
  readonly pageService?: import('./pages.ts').PageService
  /** Who changes pages for automation rules. */
  readonly automationPrincipal?: () => Promise<Principal>
}

/** Subscribers and rules never hear of a personal space, which only its owner knows of. */
const isAboutPersonalSpace = (data: Record<string, unknown>): boolean =>
  mentionsPersonalSpace(data)
  || Object.values(data).some((value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    && mentionsPersonalSpace(value as Record<string, unknown>))

export const createWebhookService = (
  subscriptionRepository: WebhookSubscriptionRepository,
  deliveryRepository: WebhookDeliveryRepository,
  automationRepository: WebhookAutomationRepository,
  options: WebhookServiceOptions = {},
): WebhookService => {
  const fetcher = options.fetcher ?? defaultFetcher
  const resolver = options.resolver ?? defaultResolver
  const allowPrivateTargets = options.allowPrivateTargets ?? false
  const now = options.now ?? (() => Date.now())

  const subscriptions = createWebhookSubscriptions(subscriptionRepository, { allowPrivateTargets, now })
  const automation = createAutomationRules(automationRepository, {
    now,
    pageService: options.pageService,
    principal: options.automationPrincipal,
  })
  const delivery = createWebhookDelivery(deliveryRepository, {
    fetcher,
    resolver,
    allowPrivateTargets,
    now,
    findSubscription: subscriptions.findById,
    policy: options.policy,
    onFailure: options.onDeliveryFailure,
  })

  return {
    listSubscriptions: subscriptions.list,
    createSubscription: subscriptions.create,
    updateSubscription: subscriptions.update,
    deleteSubscription: subscriptions.delete,
    listDeliveries: delivery.listDeliveries,
    retryDelivery: delivery.retryDelivery,
    listAutomationRules: automation.list,
    createAutomationRule: automation.create,
    updateAutomationRule: automation.update,
    deleteAutomationRule: automation.delete,

    async publish(event) {
      if (isAboutPersonalSpace(event.data)) return []
      const applied = await automation.applyRules(event)
      const payload: WebhookPayload = {
        schemaVersion: 1,
        id: event.id ?? crypto.randomUUID(),
        type: event.type,
        occurredAt: new Date(now()).toISOString(),
        actor: { id: event.actorId ?? null },
        data: applied.data,
      }
      const deliveries = await delivery.publish(payload, await subscriptions.enabledForEvent(payload.type))
      for (const [index, extra] of applied.extraEvents.entries()) {
        const extraPayload: WebhookPayload = {
          schemaVersion: 1,
          id: event.id ? `${event.id}:${index}` : crypto.randomUUID(),
          type: extra.type,
          occurredAt: new Date(now()).toISOString(),
          actor: { id: extra.actorId ?? null },
          data: extra.data,
        }
        deliveries.push(...await delivery.publish(extraPayload, await subscriptions.enabledForEvent(extraPayload.type)))
      }
      // Delivery happens out of band: page writes wait only for durable enqueue.
      // Kick the worker promptly; the periodic timer remains the retry safety net.
      void delivery.processDueDeliveries().catch(() => undefined)
      return deliveries
    },

    processDueDeliveries: delivery.processDueDeliveries,
  }
}
