/**
 * Accounts that an identity provider, a directory or SCIM knows about: how a
 * sign-in finds its account, what group memberships and roles a source gives,
 * and what switching an account off does.
 */
import { randomBytes } from 'node:crypto'
import {
  type AppError,
  type Result,
  type Role,
  canOnSite,
  conflict,
  err,
  forbidden,
  normalizePath,
  notFound,
  ok,
  unauthorized,
} from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AuthAccountRecord, AuthAccountRepository } from '../../repositories/auth-accounts.ts'
import { DuplicateAuthzGroupError, type AuthzRepository } from '../../repositories/authz.ts'
import type { GuardedResult, IdentityRepository, LinkRequestRecord } from '../../repositories/identity.ts'
import { DuplicateUserEmailError, type UserRecord, type UserRepository } from '../../repositories/users.ts'
import { hashPassword } from '../auth.ts'
import type { AuthzService } from '../authz.ts'
import type { SpaceService } from '../spaces.ts'
import { isUserActive } from '../users.ts'
import { type DirectoryPolicy, SCIM_SOURCE, hashToken } from './config.ts'

/** Who a sign-in or a directory entry says somebody is. */
export interface ExternalAccount {
  /** The `auth_accounts` provider, such as `saml:okta`. */
  readonly source: string
  /** What names the person at that source for good. */
  readonly subject: string
  readonly email: string
  readonly name: string
}

export interface DirectorySignIn {
  readonly user: UserRecord
  readonly isNewUser: boolean
}

export interface LinkRequestView extends LinkRequestRecord {
  readonly userName: string | null
  readonly userEmail: string | null
}

export interface AccountService {
  /** `groups` are the names of the person's groups, written as the maps of `policy` write them. */
  signIn(account: ExternalAccount, policy: DirectoryPolicy, groups: readonly string[]): Promise<Result<DirectorySignIn, AppError>>
  /** Memberships of the mapped groups, and the role for an account that the source made. */
  applyDirectory(source: string, userId: string, policy: DirectoryPolicy, groups: readonly string[]): Promise<void>
  claimMembership(source: string, userId: string, groupKey: string): Promise<void>
  releaseMembership(source: string, userId: string, groupKey: string): Promise<void>
  /** Gives the role to an account that `source` made. The last administrator keeps theirs. */
  applyRole(source: string, userId: string, role: Role): Promise<void>
  /** An administrator added the membership by hand, so no source may take it away. */
  keepMembership(userId: string, groupKey: string): Promise<void>
  /** Whether the account administers the site, by its role, a group or a grant. */
  administers(user: UserRecord): Promise<boolean>
  /** `by` is the source that asks, or null for an administrator. Ends sessions, keys and public links. */
  deactivate(userId: string, by: string | null): Promise<GuardedResult>
  /** Switches on an account that `by` switched off. False when somebody else did. */
  reactivate(userId: string, by: string): Promise<boolean>
  /** The identity source behind each account that one switched off, by user id. */
  deactivationSources(): Promise<ReadonlyMap<string, string>>
  changeRole(userId: string, role: Role): Promise<GuardedResult>
  /** The record of a new account, not stored yet. */
  createAccount(input: NewAccount): Promise<UserRecord>
  listLinkRequests(): Promise<LinkRequestView[]>
  approveLinkRequest(id: string): Promise<Result<LinkRequestView, AppError>>
  dismissLinkRequest(id: string): Promise<Result<{ id: string }, AppError>>
  /** Ends the sessions of everybody who has signed in through this provider. */
  endSessions(provider: string): Promise<number>
}

export interface NewAccount {
  readonly email: string
  readonly name: string
  readonly role: Role
  readonly disabledAt?: number | null
}

export interface AccountServiceDeps {
  readonly identity: IdentityRepository
  readonly users: UserRepository
  readonly authAccounts: AuthAccountRepository
  readonly groups: AuthzRepository
  readonly authz: AuthzService
  readonly spaces: Pick<SpaceService, 'replaceMissingAdmins'>
  readonly registration: () => 'open' | 'off'
  readonly requireEmailVerification: () => boolean
  readonly logger?: StructuredLogger
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g

/**
 * The address in lower case, or null when it is not one. Characters that only
 * look like others, such as the Kelvin sign for K, would turn into them in lower
 * case and match somebody else's account.
 */
export const externalEmail = (value: string): string | null => {
  const email = value.trim()
  if (email.length > 254 || email !== email.normalize('NFKC')) return null
  if (!/^[^\s@\u0000-\u001f\u007f]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(email)) return null
  return email.toLowerCase()
}

export const emailDomainAllowed = (email: string, domains: readonly string[]): boolean =>
  domains.includes(email.slice(email.lastIndexOf('@') + 1))

export const externalName = (value: string, fallback: string): string =>
  value.replace(CONTROL_CHARACTERS, '').trim().slice(0, 200) || fallback

/**
 * The account with exactly this address. A database may answer with one that
 * only resembles it: the usual collation of MySQL takes é for e.
 */
export const findByExactEmail = async (users: Pick<UserRepository, 'findByEmail'>, email: string): Promise<UserRecord | undefined> => {
  const user = await users.findByEmail(email)
  return user && user.email.toLowerCase() === email ? user : undefined
}

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 }

/** The highest role that any of the groups gives. */
export const roleOfGroups = (roleMap: ReadonlyMap<string, Role>, groups: readonly string[], fallback: Role): Role =>
  groups.flatMap((name) => roleMap.get(name) ?? []).sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0] ?? fallback

export const createAccountService = ({
  identity, users, authAccounts, groups, authz, spaces, registration, requireEmailVerification, logger,
}: AccountServiceDeps): AccountService => {
  const record = (action: string, fields: Record<string, unknown>): void => {
    if (logger) audit(logger, action, fields)
  }

  const accountRecord = (userId: string, account: Pick<ExternalAccount, 'source' | 'subject' | 'email'>): AuthAccountRecord => {
    const now = Date.now()
    return {
      id: crypto.randomUUID(),
      userId,
      provider: account.source,
      providerSubject: account.subject,
      email: account.email,
      createdAt: now,
      updatedAt: now,
    }
  }

  const createAccount = async ({ email, name, role, disabledAt = null }: NewAccount): Promise<UserRecord> => {
    const now = Date.now()
    return {
      id: crypto.randomUUID(),
      email,
      name,
      // Nobody knows it: the account signs in through its provider.
      passwordHash: await hashPassword(randomBytes(48).toString('base64url')),
      role,
      totpSecret: null,
      totpEnabled: 0,
      disabledAt,
      tokenInvalidBefore: 0,
      emailVerifiedAt: now,
      profileBio: '',
      profileCoverUrl: '',
      profileLinks: '[]',
      profileFavoritePages: '[]',
      createdAt: now,
    }
  }

  const ensureGroup = async (key: string): Promise<void> => {
    await authz.ensureDefaults()
    if (await groups.findGroup(key)) return
    try {
      await groups.insertGroup({ id: crypto.randomUUID(), key, name: key, description: '', createdAt: Date.now() })
    } catch (error) {
      if (!(error instanceof DuplicateAuthzGroupError)) throw error
    }
  }

  const claim = async (source: string, userId: string, groupKey: string): Promise<boolean> => {
    await ensureGroup(groupKey)
    const claims = await identity.listClaims({ userId, groupKey })
    const member = (await groups.groupsForUser(userId)).includes(groupKey)
    if (!member) await groups.addUserToGroup(userId, groupKey, Date.now())
    if (claims.some((one) => one.source === source)) {
      if (!member) await identity.setClaimManaged(source, userId, groupKey, 1)
    } else {
      // A membership that is there already stays somebody else's: by hand, or another source's.
      await identity.insertClaim({ source, userId, groupKey, managed: member ? 0 : 1, createdAt: Date.now() })
    }
    return !member
  }

  const release = async (source: string, userId: string, groupKey: string): Promise<boolean> => {
    const claims = await identity.listClaims({ userId, groupKey })
    const mine = claims.find((one) => one.source === source)
    if (!mine) return false
    await identity.deleteClaim(source, userId, groupKey)
    if (!mine.managed) return false
    const other = claims.find((one) => one.source !== source)
    if (other) {
      await identity.setClaimManaged(other.source, userId, groupKey, 1)
      return false
    }
    await groups.removeUserFromGroup(userId, groupKey)
    return true
  }

  /** A space may be left without anybody to run it when somebody loses a role or a group. */
  const replaceSpaceAdmins = async (): Promise<void> => {
    for (const key of await spaces.replaceMissingAdmins()) record('space.admin.replace', { userId: null, path: key, group: 'admins' })
  }

  const changed = async (value: boolean): Promise<void> => {
    if (!value) return
    await authz.accessChanged()
    await replaceSpaceAdmins()
  }

  const changeRole = async (userId: string, role: Role): Promise<GuardedResult> => {
    await authz.ensureDefaults()
    const result = await identity.changeRole(userId, role)
    if (result === 'done') {
      await authz.syncRoleGroup(userId, role)
      await authz.accessChanged()
    }
    return result
  }

  const applyRole = async (source: string, userId: string, role: Role): Promise<void> => {
    if ((await identity.findProvisioned(userId))?.createdBy !== source) return
    const result = await changeRole(userId, role)
    if (result === 'done') {
      record('account.role', { userId: null, targetId: userId, role, source })
      await replaceSpaceAdmins()
    }
    if (result === 'last-admin') record('account.role.refused', { userId: null, targetId: userId, role, source, reason: 'last-admin' })
  }

  const applyDirectory = async (source: string, userId: string, policy: DirectoryPolicy, names: readonly string[]): Promise<void> => {
    const wanted = new Set(names.flatMap((name) => policy.groupMap.get(name) ?? []))
    const held = await identity.listClaims({ source, userId })
    let touched = false
    for (const groupKey of wanted) touched = await claim(source, userId, groupKey) || touched
    for (const { groupKey } of held) {
      if (!wanted.has(groupKey)) touched = await release(source, userId, groupKey) || touched
    }
    await changed(touched)
    if (policy.roleMap.size) await applyRole(source, userId, roleOfGroups(policy.roleMap, names, policy.defaultRole))
  }

  const reactivate = async (userId: string, by: string): Promise<boolean> => {
    const user = await users.findById(userId)
    if (!user) return false
    if (isUserActive(user)) return true
    const provisioned = await identity.findProvisioned(userId)
    if (provisioned?.deactivatedBy !== by) return false
    await identity.reactivateUser(userId)
    await identity.saveProvisioned({ ...provisioned, deactivatedBy: null, updatedAt: Date.now() })
    await authz.accessChanged()
    record('account.reactivate', { userId: null, targetId: userId, source: by })
    return true
  }

  const administers = async (user: UserRecord): Promise<boolean> =>
    canOnSite(await authz.principalForUser(user), 'admin:access')

  /** Why a sign-in may not take over the account that has its address. Null when it may. */
  const linkRefusal = async (user: UserRecord, source: string, policy: DirectoryPolicy): Promise<string | null> => {
    if (!policy.linkByEmail) return 'linking-off'
    if (await administers(user)) return 'administrator'
    if ((await identity.accountsForUser(user.id)).some(({ provider }) => provider === source)) return 'other-subject'
    // SCIM took the address from the identity provider. Otherwise somebody may have
    // registered with an address that is not theirs and be waiting for its owner.
    if ((await identity.findProvisioned(user.id))?.createdBy === SCIM_SOURCE) return null
    // An account has a verification time from the start when the site did not ask for
    // one. Only following a link sent to the address makes it later than the account.
    const proven = user.emailVerifiedAt !== null && user.emailVerifiedAt > user.createdAt
    return proven && requireEmailVerification() ? null : 'unverified'
  }

  const askForLink = async (account: ExternalAccount, userId: string, reason: string): Promise<void> => {
    const now = Date.now()
    await identity.saveLinkRequest({
      id: crypto.randomUUID(),
      // One request for each account, so that what an administrator approves is what was shown.
      requestKey: hashToken(JSON.stringify([account.source, account.subject, userId])),
      provider: account.source,
      providerSubject: account.subject,
      email: account.email,
      name: account.name,
      userId,
      reason,
      createdAt: now,
      updatedAt: now,
    })
    record('auth.link.request', { userId: null, targetId: userId, provider: account.source, reason })
  }

  const deactivated = (): AppError => unauthorized('Account is deactivated')

  const requestView = async (request: LinkRequestRecord): Promise<LinkRequestView> => {
    const user = await users.findById(request.userId)
    return { ...request, userName: user?.name ?? null, userEmail: user?.email ?? null }
  }

  return {
    async signIn(input, policy, names) {
      const email = externalEmail(input.email)
      if (!email) return err(unauthorized('External email missing'))
      if (!emailDomainAllowed(email, policy.emailDomains)) {
        return err(forbidden('Your email domain is not allowed for this sign-in method'))
      }
      const subject = input.subject
      if (!subject.trim() || subject.length > 255) return err(unauthorized('External subject missing'))
      const account: ExternalAccount = { source: input.source, subject, email, name: externalName(input.name, email) }

      let userId: string
      let isNewUser = false
      const linked = await authAccounts.findLinkedUser(account.source, subject)
      if (linked) {
        if (!await reactivate(linked.id, account.source)) return err(deactivated())
        userId = linked.id
      } else {
        const existing = await findByExactEmail(users, email)
        if (existing) {
          if (existing.disabledAt !== null && (await identity.findProvisioned(existing.id))?.deactivatedBy !== account.source) {
            return err(deactivated())
          }
          const reason = await linkRefusal(existing, account.source, policy)
          if (reason) {
            await askForLink(account, existing.id, reason)
            return err(forbidden('An administrator has to link this sign-in to your existing account'))
          }
          await authAccounts.link(accountRecord(existing.id, account))
          if (!await reactivate(existing.id, account.source)) return err(deactivated())
          record('auth.link', { userId: existing.id, provider: account.source, by: 'email' })
          userId = existing.id
        } else {
          if (!policy.allowRegistration || registration() === 'off') {
            return err(forbidden('External self-registration is disabled'))
          }
          const user = await createAccount({
            email,
            name: account.name,
            role: roleOfGroups(policy.roleMap, names, policy.defaultRole),
          })
          try {
            await authAccounts.createUserWithAccount(user, accountRecord(user.id, account))
          } catch (error) {
            if (error instanceof DuplicateUserEmailError) return err(conflict('External account registration conflicted'))
            throw error
          }
          await identity.saveProvisioned({ userId: user.id, createdBy: account.source, deactivatedBy: null, updatedAt: Date.now() })
          await authz.syncRoleGroup(user.id, user.role)
          userId = user.id
          isNewUser = true
        }
      }
      await applyDirectory(account.source, userId, policy, names)
      const user = await users.findById(userId)
      return isUserActive(user) ? ok({ user, isNewUser }) : err(deactivated())
    },

    applyDirectory,
    async claimMembership(source, userId, groupKey) {
      await changed(await claim(source, userId, groupKey))
    },
    async releaseMembership(source, userId, groupKey) {
      await changed(await release(source, userId, groupKey))
    },
    applyRole,
    administers,
    async keepMembership(userId, groupKey) {
      await identity.releaseClaims(userId, normalizePath(groupKey).replace(/\//g, '-').slice(0, 80))
    },

    async deactivationSources() {
      return new Map((await identity.listProvisioned()).flatMap(({ userId, deactivatedBy }) => deactivatedBy ? [[userId, deactivatedBy]] : []))
    },

    async deactivate(userId, by) {
      const now = Date.now()
      const result = await identity.deactivateUser(userId, now)
      if (result === 'last-admin') record('account.deactivate.refused', { userId: null, targetId: userId, source: by, reason: 'last-admin' })
      if (result === 'last-admin' || result === 'missing') return result
      const previous = await identity.findProvisioned(userId)
      // SCIM is the provider's own word: it takes over from a directory that had
      // switched the account off already, and could otherwise switch it on again.
      const overrules = by === SCIM_SOURCE && Boolean(previous?.deactivatedBy)
      if (by === null) {
        // What an administrator switched off stays off, whatever a source says later.
        if (previous?.deactivatedBy) await identity.saveProvisioned({ ...previous, deactivatedBy: null, updatedAt: now })
      } else if (result === 'done' || overrules) {
        await identity.saveProvisioned({ userId, createdBy: previous?.createdBy ?? null, deactivatedBy: by, updatedAt: now })
      }
      // A public link somebody made still opens its page after an administrator switches them off,
      // as before. When the provider or directory removes them, their links end as well.
      if (by !== null) await identity.revokeSharesBy(userId, now)
      if (result === 'done') {
        await authz.accessChanged()
        // What an administrator does is logged, and its spaces seen to, by the request that did it.
        if (by !== null) {
          record('account.deactivate', { userId: null, targetId: userId, source: by })
          await replaceSpaceAdmins()
        }
      }
      return result
    },
    reactivate,
    changeRole,
    createAccount,

    async listLinkRequests() {
      return Promise.all((await identity.listLinkRequests()).map(requestView))
    },
    async approveLinkRequest(id) {
      const request = await identity.findLinkRequest(id)
      if (!request) return err(notFound('Link request not found'))
      const user = await users.findById(request.userId)
      if (!isUserActive(user)) return err(conflict('Account is deactivated'))
      const holder = await authAccounts.findLinkedUser(request.provider, request.providerSubject)
      if (holder && holder.id !== user.id) return err(conflict('This sign-in is already linked to another account'))
      // Somebody who was made anew at the source comes with a new subject; the old one goes.
      await identity.unlinkAccounts(user.id, request.provider)
      await authAccounts.link(accountRecord(user.id, {
        source: request.provider, subject: request.providerSubject, email: request.email,
      }))
      await identity.deleteLinkRequest(id)
      return ok(await requestView(request))
    },
    async dismissLinkRequest(id) {
      if (!await identity.findLinkRequest(id)) return err(notFound('Link request not found'))
      await identity.deleteLinkRequest(id)
      return ok({ id })
    },
    async endSessions(provider) {
      const userIds = [...new Set((await identity.listAccounts(provider)).map(({ userId }) => userId))]
      await identity.endSessions(userIds, Date.now())
      await authz.accessChanged()
      return userIds.length
    },
  }
}
