/**
 * Persistence of what happens around the rows of a Base by itself: forms that are open for answers,
 * automations, and the runs of automations. What a form asks for is part of its view.
 */
import type { FormAudience } from '@kawaii-wiki/core'

export interface BaseFormRecord {
  readonly viewId: string
  readonly baseId: string
  /** The secret part of the form's address. */
  readonly token: string
  readonly audience: FormAudience
  /** Answers are written with their rights. */
  readonly ownerId: string
  /** A digest of each piece of the form as it was when the owner stood behind it, separated by spaces. */
  readonly approved: string
  readonly submissions: number
  readonly maxSubmissions: number
  readonly createdAt: number
  readonly updatedAt: number
}

export interface BaseAutomationRecord {
  readonly id: string
  readonly baseId: string
  readonly name: string
  readonly enabled: boolean
  /** JSON, see `AutomationConfig`. */
  readonly config: string
  /** It acts with their rights. */
  readonly ownerId: string
  readonly createdAt: number
  readonly updatedAt: number
}

export type AutomationRunStatus = 'pending' | 'succeeded' | 'failed' | 'skipped'

export interface BaseAutomationRunRecord {
  readonly id: string
  readonly automationId: string
  readonly baseId: string
  readonly rowId: string
  /** Who made the change that set it off. Null for an answer of somebody who is not signed in. */
  readonly actorId: string | null
  readonly originId: string
  /** JSON: the ids of the automations that ran before this one, since the change by a person. */
  readonly chain: string
  readonly status: AutomationRunStatus
  readonly attempts: number
  /** How many actions are done. */
  readonly done: number
  /** When to try next. Null once it is over. */
  readonly nextAttemptAt: number | null
  readonly errorKind: string | null
  readonly error: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export type AutomationRunChanges = Partial<Pick<BaseAutomationRunRecord, 'status' | 'attempts' | 'done' | 'nextAttemptAt' | 'errorKind' | 'error'>>
  & { readonly updatedAt: number }

export interface BaseFlowRepository {
  findForm(viewId: string): Promise<BaseFormRecord | undefined>
  findFormByToken(token: string): Promise<BaseFormRecord | undefined>
  /** Adds the form, or writes over the one of its view. */
  saveForm(record: BaseFormRecord): Promise<void>
  removeForm(viewId: string): Promise<void>
  /** Counts one more answer. False when the form has had all that it takes, also when two ask at once. */
  takeAnswer(viewId: string): Promise<boolean>
  /** Gives back an answer that was counted and made no row. */
  returnAnswer(viewId: string): Promise<void>

  listAutomations(baseId: string): Promise<BaseAutomationRecord[]>
  findAutomation(id: string): Promise<BaseAutomationRecord | undefined>
  /** Adds the automation, or writes over the one with its id. */
  saveAutomation(record: BaseAutomationRecord): Promise<void>
  /** With its runs. */
  removeAutomation(id: string): Promise<void>

  /** False, and nothing is written, when there is a run with this id already. */
  addRun(record: BaseAutomationRunRecord): Promise<boolean>
  findRun(id: string): Promise<BaseAutomationRunRecord | undefined>
  /** The newest first. */
  listRuns(baseId: string, limit: number): Promise<BaseAutomationRunRecord[]>
  /** Those to try now, the oldest first. */
  listDueRuns(now: number, limit: number): Promise<BaseAutomationRunRecord[]>
  /** Takes a due run until `leaseUntil`. Only one worker gets `true`. */
  claimRun(id: string, now: number, leaseUntil: number): Promise<boolean>
  updateRun(id: string, changes: AutomationRunChanges): Promise<void>
  countRunsOfOrigin(originId: string): Promise<number>
  /** Forgets the runs that ended before a time. */
  pruneRuns(before: number): Promise<void>
}
