/**
 * What single sign-on and provisioning store: who made or switched off an
 * account, which group memberships they ask for, the SCIM resources, sign-ins
 * that are under way and links that wait for an administrator.
 */
import type { Role } from '@kawaii-wiki/core'
import type { AuthAccountRecord } from './auth-accounts.ts'
import type { AuthzGroupRecord } from './authz.ts'
import type { UserRecord } from './users.ts'

export interface ExchangeRecord {
  readonly key: string
  readonly value: string
  readonly expiresAt: number
  readonly createdAt: number
}

export interface ProvisionedUserRecord {
  readonly userId: string
  /** The source that made the account. Its role follows that source. */
  readonly createdBy: string | null
  /** The source that switched the account off. Only it may switch it on again. */
  readonly deactivatedBy: string | null
  readonly updatedAt: number
}

export interface MembershipClaimRecord {
  readonly source: string
  readonly userId: string
  readonly groupKey: string
  /** 1 when the membership is there because a source asked for it. */
  readonly managed: number
  readonly createdAt: number
}

export interface ScimUserRecord {
  readonly userId: string
  /** `userName` as it is compared: SCIM takes no notice of case. */
  readonly userNameKey: string
  readonly userName: string
  readonly externalId: string | null
  /** JSON of the other attributes that the identity provider sent. */
  readonly data: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ScimUserWithAccount extends ScimUserRecord {
  readonly email: string
  readonly name: string
  readonly disabledAt: number | null
}

export interface ScimGroupRecord {
  readonly id: string
  readonly groupKey: string
  readonly displayName: string
  readonly displayKey: string
  readonly externalId: string | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly deletedAt: number | null
}

export interface LinkRequestRecord {
  readonly id: string
  readonly requestKey: string
  readonly provider: string
  readonly providerSubject: string
  readonly email: string
  readonly name: string
  readonly userId: string
  readonly reason: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ClaimFilter {
  readonly source?: string
  readonly userId?: string
  readonly groupKey?: string
}

export interface NewScimUser {
  /** Absent when the account exists already. */
  readonly user?: UserRecord
  readonly record: ScimUserRecord
  readonly provisioned?: ProvisionedUserRecord
  readonly account?: AuthAccountRecord
}

export type GuardedResult = 'done' | 'unchanged' | 'last-admin' | 'missing'

/** Another account, resource or link has this name or identifier already. */
export class DuplicateIdentityError extends Error {
  constructor() {
    super('The identity is taken')
    this.name = 'DuplicateIdentityError'
  }
}

export interface IdentityRepository {
  /** False when there is a value under this key. */
  insertExchange(record: ExchangeRecord): Promise<boolean>
  findExchange(key: string): Promise<ExchangeRecord | undefined>
  /** True for exactly one of those who ask to remove the same value. */
  deleteExchange(key: string): Promise<boolean>
  deleteExpiredExchanges(now: number): Promise<void>

  listAccounts(provider?: string): Promise<AuthAccountRecord[]>
  accountsForUser(userId: string): Promise<AuthAccountRecord[]>
  unlinkAccounts(userId: string, provider: string): Promise<void>

  findProvisioned(userId: string): Promise<ProvisionedUserRecord | undefined>
  listProvisioned(): Promise<ProvisionedUserRecord[]>
  saveProvisioned(record: ProvisionedUserRecord): Promise<void>

  /** Also ends sessions. Never leaves the wiki without an active administrator, also when two ask at once. */
  deactivateUser(userId: string, at: number): Promise<GuardedResult>
  /** Under the same guard as `deactivateUser`. */
  changeRole(userId: string, role: Role): Promise<GuardedResult>
  reactivateUser(userId: string): Promise<void>
  endSessions(userIds: readonly string[], at: number): Promise<void>
  /** Throws `DuplicateIdentityError` when another account has the address. */
  updateUser(userId: string, patch: { readonly name?: string; readonly email?: string }): Promise<void>
  listActiveAdminIds(): Promise<string[]>
  /** Ends the public links that this person made. */
  revokeSharesBy(userId: string, at: number): Promise<void>

  listClaims(filter: ClaimFilter): Promise<MembershipClaimRecord[]>
  /** Leaves a claim that is there already as it is. */
  insertClaim(claim: MembershipClaimRecord): Promise<void>
  setClaimManaged(source: string, userId: string, groupKey: string, managed: number): Promise<void>
  /** An administrator added the membership, so no source may take it away. */
  releaseClaims(userId: string, groupKey: string): Promise<void>
  deleteClaim(source: string, userId: string, groupKey: string): Promise<void>

  listScimUsers(): Promise<ScimUserWithAccount[]>
  findScimUser(userId: string): Promise<ScimUserWithAccount | undefined>
  /** All or nothing. Throws `DuplicateIdentityError`, so a repeated request makes nothing twice. */
  createScimUser(input: NewScimUser): Promise<void>
  /** With `account`, the link to that provider is replaced by it. */
  updateScimUser(record: ScimUserRecord, account?: AuthAccountRecord): Promise<void>

  listScimGroups(): Promise<ScimGroupRecord[]>
  findScimGroup(id: string): Promise<ScimGroupRecord | undefined>
  /** With `group`, the wiki group is made in the same step. Throws `DuplicateIdentityError`. */
  insertScimGroup(record: ScimGroupRecord, group?: AuthzGroupRecord): Promise<void>
  updateScimGroup(record: ScimGroupRecord): Promise<void>

  listLinkRequests(): Promise<LinkRequestRecord[]>
  findLinkRequest(id: string): Promise<LinkRequestRecord | undefined>
  /** One request for each provider and subject. A later one replaces the details. */
  saveLinkRequest(record: LinkRequestRecord): Promise<void>
  deleteLinkRequest(id: string): Promise<void>
}
