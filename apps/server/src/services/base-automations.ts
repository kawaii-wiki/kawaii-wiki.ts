/**
 * Automations of a Base: when a row is added or changed, they write values, add rows or tell the
 * webhooks of the site.
 *
 * An automation acts with the rights that the person who saved it last has when it runs, and can do
 * nothing that this person could not do by hand. Every run is written down before it starts, so that it
 * happens once: a repeated report of a change finds it, and a retry goes on behind the actions that are
 * done. Automations that set off one another stop after a few steps, and never one of them twice.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import {
  type AppError,
  type AutomationAction,
  type AutomationConfig,
  type AutomationTrigger,
  type ButtonAction,
  type ErrorKind,
  type Principal,
  type Result,
  AUTOMATION_LIMITS,
  conflict,
  err,
  forbidden,
  isPersonalPath,
  notFound,
  ok,
  parseAutomation,
  triggers,
  validationError,
} from '@kawaii-wiki/core'
import type { BaseAutomationRecord, BaseAutomationRunRecord, BaseFlowRepository } from '../repositories/base-flows.ts'
import type { BaseRepository } from '../repositories/bases.ts'
import type { PageRecord } from '../repositories/pages.ts'
import { limitedProperties, withoutLimited } from './base-access.ts'
import type { BaseChange, BaseService, OpenBase, RowWritten } from './bases.ts'
import type { IdempotencyService } from './idempotency.ts'
import type { PageAccessService } from './page-access.ts'
import type { AutomationEvent } from './webhooks.ts'

export interface AutomationRetry {
  readonly maxAttempts: number
  readonly backoffMs: readonly number[]
}

/** Longer than a run takes. A run whose worker died is tried again after this. */
const CLAIM_MS = 5 * 60_000
/** How long the list of runs goes back. The audit log keeps them as long as it keeps everything. */
const KEEP_RUNS_MS = 30 * 24 * 60 * 60 * 1_000
const PRUNE_EVERY_MS = 60 * 60 * 1_000
/** What may pass by itself. */
const PASSING: readonly ErrorKind[] = ['conflict', 'rate_limited', 'internal']

export interface AutomationView {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
  readonly trigger: AutomationTrigger
  readonly actions: readonly AutomationAction[]
  /** Who it acts for. */
  readonly owner: { readonly id: string; readonly name: string }
  readonly updatedAt: number
}

export interface AutomationRunView {
  readonly id: string
  readonly automation: { readonly id: string; readonly name: string }
  readonly row: { readonly id: string; readonly path: string; readonly title: string }
  readonly status: BaseAutomationRunRecord['status']
  readonly attempts: number
  readonly createdAt: number
  readonly updatedAt: number
  /** Why it failed, or why it did not run: `loop`, `limit`, `disabled`, or the kind of an error. */
  readonly problem?: string
  /** In the words of the error. Only for the one whose rights the run had. */
  readonly error?: string
}

export interface AutomationInput {
  readonly name?: string
  readonly enabled?: boolean
  readonly trigger?: unknown
  readonly actions?: unknown
}

export interface BaseAutomationService {
  list(principal: Principal | null, baseId: string): Promise<Result<{ automations: AutomationView[]; runs: AutomationRunView[] }, AppError>>
  create(principal: Principal | null, baseId: string, input: AutomationInput): Promise<Result<AutomationView, AppError>>
  update(principal: Principal | null, baseId: string, id: string, input: AutomationInput): Promise<Result<AutomationView, AppError>>
  remove(principal: Principal | null, baseId: string, id: string): Promise<Result<{ id: string }, AppError>>
  /** Notes the runs that a written row sets off, and starts them. */
  rowWritten(written: RowWritten): Promise<void>
  /** Runs what is due. Returns how many runs it took up. */
  processDue(): Promise<number>
  /** Waits for the runs that were started. */
  settled(): Promise<void>
}

export interface BaseAutomationOptions {
  readonly repository: BaseFlowRepository
  readonly bases: Pick<BaseRepository, 'find' | 'findPages' | 'listProperties'>
  readonly service: () => Pick<BaseService, 'openBase' | 'checkActions' | 'planActions' | 'updateRow' | 'addRow'>
  readonly access: Pick<PageAccessService, 'visible'>
  readonly principalOf: (actorId: string) => Promise<Principal | null>
  readonly nameOf: (actorId: string) => Promise<string>
  readonly idempotency: IdempotencyService
  readonly publish: (event: AutomationEvent) => Promise<unknown>
  /** What follows the creation of a page, for the rows that a run adds. */
  readonly onPageMade?: (page: PageRecord, principal: Principal, baseId: string) => Promise<void>
  readonly onChange?: (change: BaseChange) => void
  readonly warn?: (message: string, error: unknown) => void
  readonly retry?: Partial<AutomationRetry>
  readonly now?: () => number
}

interface Chain {
  readonly originId: string
  readonly ran: readonly string[]
  readonly actorId: string | null
}

/** Why a step stopped a run, and whether to try it again. */
interface Stopped {
  readonly error: AppError
  readonly again: boolean
}

const stopped = (error: AppError): Stopped => ({ error, again: PASSING.includes(error.kind) })

const hash = (...parts: readonly (string | number)[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)

const configOf = ({ config }: BaseAutomationRecord): AutomationConfig => JSON.parse(config) as AutomationConfig

const writesOf = ({ actions }: AutomationConfig): ButtonAction[] => actions.filter((action): action is ButtonAction => action.type !== 'webhook')

const missing = (): AppError => notFound('Automation not found')

export const createBaseAutomationService = ({
  repository, bases, service, access, principalOf, nameOf, idempotency, publish,
  onPageMade = async () => undefined, onChange = () => undefined, warn = () => undefined, retry = {}, now = Date.now,
}: BaseAutomationOptions): BaseAutomationService => {
  const maxAttempts = retry.maxAttempts ?? 3
  const backoffMs = retry.backoffMs?.length ? retry.backoffMs : [60_000, 300_000]
  /** Set while a run writes, so that what its writes set off knows where it came from. */
  const chain = new AsyncLocalStorage<Chain>()
  let queue: Promise<unknown> = Promise.resolve()
  let prunedAt = 0

  /**
   * Whether this person may be told what an automation does: not of one that watches or writes a property
   * that they are not shown, or that reaches into a Base that they cannot see.
   */
  const mayRead = async (
    principal: Principal | null, opened: OpenBase, config: AutomationConfig,
    /** What has been found about other Bases, so that a list asks about each only once. */
    seen: Map<string, boolean> = new Map(),
  ): Promise<boolean> => {
    const hidden = new Set(opened.all.map(({ id }) => id))
    for (const { id } of opened.properties) hidden.delete(id)
    if (config.trigger.type === 'row_changed' && hidden.has(config.trigger.property)) return false
    for (const action of writesOf(config)) {
      if (action.type === 'set') {
        if (hidden.has(action.property)) return false
        continue
      }
      // One that is gone tells nothing any more, and has to be there to be repaired or removed.
      if (!seen.has(action.base)) {
        seen.set(action.base, !await bases.find(action.base) || (await service().openBase(principal, action.base)).ok)
      }
      if (!seen.get(action.base)) return false
    }
    return true
  }

  const viewOf = async (record: BaseAutomationRecord): Promise<AutomationView> => {
    const { trigger, actions } = configOf(record)
    return {
      id: record.id, name: record.name, enabled: record.enabled, trigger, actions,
      owner: { id: record.ownerId, name: await nameOf(record.ownerId) }, updatedAt: record.updatedAt,
    }
  }

  const editedBase = async (principal: Principal | null, baseId: string): Promise<Result<OpenBase, AppError>> => {
    const found = await service().openBase(principal, baseId)
    if (!found.ok) return found
    return principal && found.value.canEdit ? found : err(forbidden())
  }

  const lockedRefusal = (): AppError => conflict('This Base is locked; unlock it before you change its automations')

  /** For the audit log and the webhooks, which are told nothing that a limited column is set to. */
  const report = async (principal: Principal, opened: OpenBase, action: string, data: Record<string, unknown>): Promise<void> => {
    const limited = await limitedProperties(null, opened.base.id, opened.all, bases)
    onChange({
      action, actorId: principal.id, baseId: opened.base.id, home: opened.home.path,
      data: limited.size ? withoutLimited(action, data, opened.all, limited) : data,
    })
  }

  /** The record of an automation as it is saved now, checked with the rights of whoever saves it. */
  const checked = async (
    principal: Principal, opened: OpenBase, input: AutomationInput, before: BaseAutomationRecord | undefined,
  ): Promise<Result<Pick<BaseAutomationRecord, 'name' | 'config'>, AppError>> => {
    const name = (input.name ?? before?.name ?? '').trim()
    if (!name || name.length > AUTOMATION_LIMITS.name) return err(validationError(`A name of 1 to ${AUTOMATION_LIMITS.name} characters is needed`, 'name'))
    const stored = before ? configOf(before) : undefined
    const parsed = parseAutomation({ trigger: input.trigger ?? stored?.trigger, actions: input.actions ?? stored?.actions }, opened.properties)
    if (!parsed.ok) return parsed
    const writes = writesOf(parsed.value)
    let actions = parsed.value.actions
    if (writes.length) {
      const fitting = await service().checkActions(principal, opened.base.id, writes)
      if (!fitting.ok) return fitting
      const left = [...fitting.value]
      actions = actions.map((action) => action.type === 'webhook' ? action : left.shift()!)
    }
    return ok({ name, config: JSON.stringify({ trigger: parsed.value.trigger, actions }) })
  }

  const save = async (principal: Principal, opened: OpenBase, record: BaseAutomationRecord, action: string): Promise<Result<AutomationView, AppError>> => {
    await repository.saveAutomation(record)
    const { trigger, actions } = configOf(record)
    await report(principal, opened, action, { automationId: record.id, name: record.name, enabled: record.enabled, trigger, actions })
    return ok(await viewOf(record))
  }

  const reportRun = async (run: BaseAutomationRunRecord, automation: BaseAutomationRecord | undefined, status: string, problem?: string): Promise<void> => {
    const base = await bases.find(run.baseId)
    const [home, row] = base ? await Promise.all([bases.findPages([base.pageId]), bases.findPages([run.rowId])]) : [[], []]
    onChange({
      action: 'base.automation.run', actorId: automation?.ownerId ?? null, baseId: run.baseId, home: home[0]?.path ?? '',
      ...(row[0] ? { row: { id: row[0].id, path: row[0].path } } : {}),
      data: { automationId: run.automationId, name: automation?.name ?? '', status, triggeredBy: run.actorId, ...(problem ? { problem } : {}) },
    })
  }

  const finish = async (
    run: BaseAutomationRunRecord, automation: BaseAutomationRecord | undefined, status: 'succeeded' | 'skipped', problem?: string,
  ): Promise<void> => {
    await repository.updateRun(run.id, { status, nextAttemptAt: null, errorKind: problem ?? null, error: null, updatedAt: now() })
    await reportRun(run, automation, status, problem)
  }

  const fail = async (run: BaseAutomationRunRecord, automation: BaseAutomationRecord | undefined, { error, again }: Stopped): Promise<void> => {
    const attempts = run.attempts + 1
    const retries = again && attempts < maxAttempts
    await repository.updateRun(run.id, {
      status: retries ? 'pending' : 'failed', attempts, errorKind: error.kind, error: error.message.slice(0, 1_000), updatedAt: now(),
      nextAttemptAt: retries ? now() + (backoffMs[attempts - 1] ?? backoffMs.at(-1)!) : null,
    })
    if (!retries) await reportRun(run, automation, 'failed', error.kind)
  }

  /** The steps that a run takes, in order. Null when they are all done. */
  const act = async (run: BaseAutomationRunRecord, automation: BaseAutomationRecord, owner: Principal, opened: OpenBase): Promise<Stopped | null> => {
    const config = configOf(automation)
    const actor = run.actorId && !run.actorId.startsWith('api-key:') ? run.actorId : null
    const plan = await service().planActions(owner, run.baseId, run.rowId, automation.name, writesOf(config), actor)
    if (!plan.ok) return stopped(plan.error)

    const steps: ((index: number) => Promise<Stopped | null>)[] = []
    if (Object.keys(plan.value.values).length) {
      steps.push(async () => {
        const written = await service().updateRow(owner, run.baseId, run.rowId, { values: plan.value.values })
        return written.ok ? null : stopped(written.error)
      })
    }
    for (const row of plan.value.rows) {
      steps.push(async (index) => {
        let made: PageRecord | undefined
        // A step that stopped halfway is not taken again: nobody knows whether its row is there.
        const outcome = await idempotency.once(owner.id, `base-automation:${run.id}:${index}`, 'add-row', async () => {
          const added = await service().addRow(
            owner, row.base, { title: row.title, values: row.values, ...(row.template === undefined ? {} : { template: row.template }) },
            { source: 'automation', automation: automation.id }, (page) => { made = page },
          )
          // A row that is there is done, also when something after it was refused: it is not added again.
          if (made) return ok(made.id)
          return added.ok ? ok(added.value.page.id) : added
        })
        if (made) await onPageMade(made, owner, row.base).catch((error: unknown) => warn('A row of an automation lacks what follows a new page', error))
        if (outcome.kind === 'done') return null
        if (outcome.kind === 'failed') return stopped(outcome.error)
        return { error: conflict('The automation stopped halfway; look at the rows that it was to add'), again: false }
      })
    }
    if (config.actions.some(({ type }) => type === 'webhook')) {
      steps.push(async () => {
        // Personal spaces are their owners' alone: nothing about them leaves the wiki.
        if (isPersonalPath(opened.home.path) || isPersonalPath(plan.value.path)) return null
        await publish({
          // The same run is the same delivery, however often it is published.
          id: `base-automation:${run.id}`, type: 'base.automation.notify', actorId: owner.id,
          data: { automation: { id: automation.id, name: automation.name }, base: { id: run.baseId, page: opened.home.path }, page: { id: run.rowId, path: plan.value.path } },
        })
        return null
      })
    }

    for (let index = run.done; index < steps.length; index += 1) {
      const problem = await steps[index]!(index)
      if (problem) return problem
      await repository.updateRun(run.id, { done: index + 1, updatedAt: now() })
    }
    return null
  }

  const runOne = async (run: BaseAutomationRunRecord): Promise<void> => {
    let automation: BaseAutomationRecord | undefined
    try {
      automation = await repository.findAutomation(run.automationId)
      // What was saved since is not what the change set off.
      if (!automation?.enabled || automation.updatedAt > run.createdAt) return await finish(run, automation, 'skipped', 'disabled')
      const owner = await principalOf(automation.ownerId)
      if (!owner) return await fail(run, automation, stopped(forbidden('The person behind this automation can no longer sign in')))
      const found = await service().openBase(owner, run.baseId)
      if (!found.ok || !found.value.canEdit) {
        return await fail(run, automation, stopped(forbidden('The person behind this automation may no longer change this Base')))
      }
      // Whether a change set it off says what the column holds.
      const { trigger } = configOf(automation)
      if (trigger.type === 'row_changed' && found.value.limited.has(trigger.property)) {
        return await fail(run, automation, stopped(forbidden('The person behind this automation may no longer see what it watches')))
      }
      const here: Chain = { originId: run.originId, ran: [...JSON.parse(run.chain) as string[], run.automationId], actorId: run.actorId }
      const record = automation
      const problem = await chain.run(here, async () => await act(run, record, owner, found.value))
      return problem ? await fail(run, automation, problem) : await finish(run, automation, 'succeeded')
    } catch (error) {
      warn('An automation run broke off', error)
      await fail(run, automation, stopped({ kind: 'internal', message: 'The run broke off' }))
    }
  }

  const processDue = async (): Promise<number> => {
    let total = 0
    for (;;) {
      let taken = 0
      for (const run of await repository.listDueRuns(now(), 25)) {
        if (!await repository.claimRun(run.id, now(), now() + CLAIM_MS)) continue
        taken += 1
        await runOne(run)
      }
      total += taken
      if (!taken) break
    }
    if (now() - prunedAt >= PRUNE_EVERY_MS) {
      prunedAt = now()
      await repository.pruneRuns(now() - KEEP_RUNS_MS)
    }
    return total
  }

  const start = (): void => {
    // Outside the run that may have asked, which has its own place in the chain.
    queue = chain.exit(() => queue.then(processDue).catch((error: unknown) => warn('Automation runs could not be processed', error)))
  }

  /** Notes one run, unless what led to this change has set off too much already. */
  const note = async (automation: BaseAutomationRecord, written: RowWritten, from: Chain): Promise<boolean> => {
    const before = await repository.countRunsOfOrigin(from.originId)
    // One note says that there is no more, and then nothing more is written down.
    if (before > AUTOMATION_LIMITS.runsPerChange) return false
    const over = before === AUTOMATION_LIMITS.runsPerChange ? 'limit'
      : from.ran.includes(automation.id) || from.ran.length >= AUTOMATION_LIMITS.chain ? 'loop'
      : null
    const at = now()
    const run: BaseAutomationRunRecord = {
      id: hash(automation.id, written.rowId, written.kind, written.version, written.at),
      automationId: automation.id, baseId: written.baseId, rowId: written.rowId, actorId: from.actorId,
      originId: from.originId, chain: JSON.stringify(from.ran), status: over ? 'skipped' : 'pending', attempts: 0, done: 0,
      nextAttemptAt: over ? null : at, errorKind: over, error: null, createdAt: at, updatedAt: at,
    }
    if (!await repository.addRun(run)) return false
    if (over) await reportRun(run, automation, 'skipped', over)
    return !over
  }

  return {
    async list(principal, baseId) {
      const found = await editedBase(principal, baseId)
      if (!found.ok) return found
      const opened = found.value
      const shown: BaseAutomationRecord[] = []
      const seen = new Map<string, boolean>()
      for (const record of await repository.listAutomations(baseId)) if (await mayRead(principal, opened, configOf(record), seen)) shown.push(record)
      const runs = (await repository.listRuns(baseId, AUTOMATION_LIMITS.runs)).filter((run) => shown.some(({ id }) => id === run.automationId))
      // Of a row that they cannot see, they hear nothing.
      const rows = new Map((await access.visible(principal, await bases.findPages([...new Set(runs.map(({ rowId }) => rowId))]))).map((page) => [page.id, page]))
      return ok({
        automations: await Promise.all(shown.map(viewOf)),
        runs: runs.flatMap((run): AutomationRunView[] => {
          const row = rows.get(run.rowId)
          if (!row) return []
          const automation = shown.find(({ id }) => id === run.automationId)!
          return [{
            id: run.id, automation: { id: automation.id, name: automation.name }, row: { id: row.id, path: row.path, title: row.title },
            status: run.status, attempts: run.attempts, createdAt: run.createdAt, updatedAt: run.updatedAt,
            ...(run.errorKind ? { problem: run.errorKind } : {}),
            ...(run.error && automation.ownerId === principal!.id ? { error: run.error } : {}),
          }]
        }),
      })
    },

    async create(principal, baseId, input) {
      const found = await editedBase(principal, baseId)
      if (!found.ok) return found
      const opened = found.value
      if (opened.settings.locked) return err(lockedRefusal())
      if ((await repository.listAutomations(baseId)).length >= AUTOMATION_LIMITS.perBase) {
        return err(validationError(`A Base has at most ${AUTOMATION_LIMITS.perBase} automations`, 'automations'))
      }
      const fitting = await checked(principal!, opened, input, undefined)
      if (!fitting.ok) return fitting
      const at = now()
      return await save(principal!, opened, {
        id: crypto.randomUUID(), baseId, ...fitting.value, enabled: input.enabled ?? true, ownerId: principal!.id, createdAt: at, updatedAt: at,
      }, 'base.automation.create')
    },

    async update(principal, baseId, id, input) {
      const found = await editedBase(principal, baseId)
      if (!found.ok) return found
      const opened = found.value
      const before = await repository.findAutomation(id)
      if (!before || before.baseId !== baseId || !await mayRead(principal, opened, configOf(before))) return err(missing())
      // Switching one off is always possible: also in a locked Base, and when it no longer fits.
      const onlyStops = input.enabled === false && input.name === undefined && input.trigger === undefined && input.actions === undefined
      if (opened.settings.locked && !onlyStops) return err(lockedRefusal())
      const fitting = onlyStops ? ok({ name: before.name, config: before.config }) : await checked(principal!, opened, input, before)
      if (!fitting.ok) return fitting
      return await save(principal!, opened, {
        ...before, ...fitting.value, enabled: input.enabled ?? before.enabled,
        // Whoever saves it stands behind it, so nobody changes what runs with another's rights.
        ownerId: onlyStops ? before.ownerId : principal!.id, updatedAt: now(),
      }, 'base.automation.update')
    },

    async remove(principal, baseId, id) {
      const found = await editedBase(principal, baseId)
      if (!found.ok) return found
      const opened = found.value
      const before = await repository.findAutomation(id)
      if (!before || before.baseId !== baseId || !await mayRead(principal, opened, configOf(before))) return err(missing())
      if (opened.settings.locked) return err(lockedRefusal())
      await repository.removeAutomation(id)
      await report(principal!, opened, 'base.automation.delete', { automationId: id, name: before.name })
      return ok({ id })
    },

    async rowWritten(written) {
      try {
        const waiting = (await repository.listAutomations(written.baseId))
          .filter((automation) => automation.enabled && triggers(configOf(automation).trigger, written.kind, written.changed))
        if (!waiting.length) return
        const from = chain.getStore() ?? { originId: hash(written.rowId, written.kind, written.version, written.at), ran: [], actorId: written.actorId }
        let noted = false
        for (const automation of waiting) noted = await note(automation, written, from) || noted
        if (noted) start()
      } catch (error) {
        // The row is written; a run that could not be noted must not make its writer think otherwise.
        warn('Automations could not be noted', error)
      }
    },

    processDue,

    async settled() {
      for (let last: Promise<unknown> | null = null; last !== queue;) {
        last = queue
        await last
      }
    },
  }
}
