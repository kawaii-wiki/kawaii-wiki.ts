/**
 * Sign-in against an LDAP directory and the sync that follows it: search for the
 * person with the service account, check the password with a bind of their own,
 * and read their groups. The sync updates and switches off accounts that have
 * signed in before; it makes none.
 */
import { type AppError, type Result, conflict, err, internal, ok, unauthorized, validationError } from '@kawaii-wiki/core'
import type { StructuredLogger } from '../../observability/logging.ts'
import type { IdentityRepository } from '../../repositories/identity.ts'
import { DuplicateIdentityError } from '../../repositories/identity.ts'
import type { UserRepository } from '../../repositories/users.ts'
import type { AuthProvider } from '../auth-providers.ts'
import { isUserActive } from '../users.ts'
import { type AccountService, emailDomainAllowed, externalEmail, externalName } from './accounts.ts'
import { type LdapProviderEnv, caselessName, ldapSource } from './config.ts'
import { type LdapConnection, type LdapConnector, type LdapEntry, escapeFilterValue } from './ldap-client.ts'

export interface LdapSyncReport {
  readonly checked: number
  readonly updated: number
  readonly deactivated: number
  readonly reactivated: number
  /** Accounts that are gone from the directory but are the last administrator. */
  readonly kept: number
}

export interface LdapDirectory extends AuthProvider {
  readonly syncIntervalMs: number
  /** Whether the directory can be reached and searched with the settings. */
  test(): Promise<Result<{ ok: true }, AppError>>
  sync(): Promise<Result<LdapSyncReport, AppError>>
}

export interface LdapDirectoryDeps {
  readonly connect: LdapConnector
  readonly accounts: AccountService
  readonly identity: Pick<IdentityRepository, 'listAccounts' | 'findProvisioned' | 'updateUser'>
  readonly users: Pick<UserRepository, 'findById'>
  readonly logger?: StructuredLogger
}

/** The "account disabled" bit of Active Directory. */
const AD_DISABLED = 0x2
const MAX_USERNAME = 256
const MAX_PASSWORD = 1024

const first = (entry: LdapEntry, attribute: string): string => entry.attributes.get(attribute.toLowerCase())?.[0] ?? ''

/** The value that names a person for good. Exactly one, or none. */
const subjectOf = (entry: LdapEntry, attribute: string): string | null => {
  const values = entry.attributes.get(attribute.toLowerCase()) ?? []
  return values.length === 1 && values[0]!.length <= 255 ? values[0]! : null
}

const isDisabled = (entry: LdapEntry): boolean => (Number(first(entry, 'userAccountControl')) & AD_DISABLED) !== 0

export const createLdapDirectory = (
  config: LdapProviderEnv,
  { connect, accounts, identity, users, logger }: LdapDirectoryDeps,
): LdapDirectory => {
  const source = ldapSource(config.id)
  /** The attribute that `{{username}}` is compared with, when the filter says so plainly. */
  const usernameAttribute = /\(([A-Za-z][A-Za-z0-9-]*)=\{\{username\}\}\)/.exec(config.userFilter)?.[1] ?? null
  const userAttributes = [...new Set([
    config.uniqueAttribute, config.emailAttribute, config.nameAttribute, 'cn', 'userAccountControl',
    ...(usernameAttribute ? [usernameAttribute] : []),
  ])]
  const userFilter = (value: string): string => config.userFilter.replaceAll('{{username}}', () => value)

  const report = (action: string, error: unknown): void => {
    logger?.warn({ type: 'ldap', action, provider: config.id, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) })
  }

  /** A connection that may search: bound with the service account when there is one. */
  const searching = async <T>(work: (connection: LdapConnection) => Promise<T>): Promise<T> => {
    const connection = await connect(config)
    try {
      if (config.bindDn && !await connection.bind(config.bindDn, config.bindPassword!)) {
        throw new Error('The directory refused the search account')
      }
      return await work(connection)
    } finally {
      await connection.close()
    }
  }

  const groupsOf = async (connection: LdapConnection, entry: LdapEntry, typed: string): Promise<string[]> => {
    if (!config.groupBaseDn) return []
    const username = (usernameAttribute && first(entry, usernameAttribute)) || typed
    if (!username && config.groupFilter.includes('{{username}}')) throw new Error('An entry has no username to search groups with')
    const found = await connection.search({
      base: config.groupBaseDn,
      filter: config.groupFilter
        .replaceAll('{{dn}}', () => escapeFilterValue(entry.dn))
        .replaceAll('{{username}}', () => escapeFilterValue(username)),
      attributes: [config.groupNameAttribute],
    })
    return [...new Set(found.flatMap((group) => group.attributes.get(config.groupNameAttribute.toLowerCase()) ?? []).map(caselessName))]
  }

  const nameOf = (entry: LdapEntry): string => first(entry, config.nameAttribute) || first(entry, 'cn')

  const invalid = (): AppError => unauthorized('Invalid username or password')
  const unreachable = (): AppError => internal('The directory could not be reached')

  let syncing = false

  const runSync = async (): Promise<Result<LdapSyncReport, AppError>> => searching(async (connection) => {
    // Paged to the end, or an error: a part of the directory would look like people leaving.
    const entries = await connection.search({ base: config.baseDn, filter: userFilter('*'), attributes: userAttributes })
    const bySubject = new Map<string, LdapEntry>()
    for (const entry of entries) {
      const subject = subjectOf(entry, config.uniqueAttribute)
      if (!subject) continue
      if (bySubject.has(subject)) return err(conflict('Two directory entries have the same unique attribute, so nothing was changed'))
      bySubject.set(subject, entry)
    }
    if (!bySubject.size) return err(conflict('The directory returned no users, so nothing was changed'))

    const gone: string[] = []
    const present: Array<{ userId: string; entry: LdapEntry }> = []
    const links = await identity.listAccounts(source)
    for (const { userId, providerSubject } of links) {
      const user = await users.findById(userId)
      if (!user) continue
      const entry = bySubject.get(providerSubject)
      if (entry && !isDisabled(entry)) present.push({ userId, entry })
      else if (isUserActive(user)) gone.push(userId)
    }
    if (gone.length > config.maxDeactivations) {
      return err(conflict(`The sync would deactivate ${gone.length} accounts, more than the limit of ${config.maxDeactivations}, so nothing was changed`))
    }

    let deactivated = 0
    let kept = 0
    for (const userId of gone) {
      const result = await accounts.deactivate(userId, source)
      if (result === 'done') deactivated += 1
      if (result === 'last-admin') kept += 1
    }

    let updated = 0
    let reactivated = 0
    for (const { userId, entry } of present) {
      const before = await users.findById(userId)
      if (!isUserActive(before)) {
        if (!await accounts.reactivate(userId, source)) continue
        reactivated += 1
      }
      // Names and addresses follow the directory for the accounts it made.
      if ((await identity.findProvisioned(userId))?.createdBy === source) {
        const email = externalEmail(first(entry, config.emailAttribute))
        const name = externalName(nameOf(entry), before!.name)
        const patch = {
          ...(name === before!.name ? {} : { name }),
          ...(email && email !== before!.email && emailDomainAllowed(email, config.emailDomains) ? { email } : {}),
        }
        try {
          await identity.updateUser(userId, patch)
        } catch (error) {
          if (!(error instanceof DuplicateIdentityError)) throw error
          report('sync_address_taken', error)
        }
      }
      await accounts.applyDirectory(source, userId, config, await groupsOf(connection, entry, ''))
      updated += 1
    }
    return ok({ checked: present.length + gone.length, updated, deactivated, reactivated, kept })
  })

  return {
    id: config.id,
    label: config.label,
    kind: 'ldap',
    syncIntervalMs: config.syncIntervalMs,

    async startLogin() {
      return err(validationError('Unknown auth provider', 'provider'))
    },

    async handleCallback({ username = '', password = '' }) {
      // An empty password would make the bind anonymous, and every name would pass.
      if (!username.trim() || !password || username.length > MAX_USERNAME || password.length > MAX_PASSWORD || username.includes('\u0000')) {
        return err(invalid())
      }
      try {
        return await searching(async (connection) => {
          const entries = await connection.search({
            base: config.baseDn,
            filter: userFilter(escapeFilterValue(username)),
            attributes: userAttributes,
            limit: 2,
          })
          const entry = entries.length === 1 ? entries[0]! : null
          const subject = entry && subjectOf(entry, config.uniqueAttribute)
          if (!entry || !subject || isDisabled(entry)) return err(invalid())

          // A connection of its own, so that the search account stays bound for the groups.
          const check = await connect(config)
          try {
            if (!await check.bind(entry.dn, password)) return err(invalid())
          } finally {
            await check.close()
          }
          return ok({
            providerId: config.id,
            providerKind: 'ldap' as const,
            subject,
            email: first(entry, config.emailAttribute),
            name: nameOf(entry),
            emailVerified: true,
            allowRegistration: config.allowRegistration,
            defaultRole: config.defaultRole,
            directory: { source, policy: config, groups: await groupsOf(connection, entry, username) },
          })
        })
      } catch (error) {
        report('login_failed', error)
        return err(unreachable())
      }
    },

    async test() {
      try {
        await searching((connection) => connection.search({
          base: config.baseDn, filter: userFilter('*'), attributes: [config.uniqueAttribute], limit: 1,
        }))
        return ok({ ok: true as const })
      } catch (error) {
        report('test_failed', error)
        return err(unreachable())
      }
    },

    async sync() {
      if (syncing) return err(conflict('A directory sync is already running'))
      syncing = true
      try {
        return await runSync()
      } catch (error) {
        report('sync_failed', error)
        return err(unreachable())
      } finally {
        syncing = false
      }
    },
  }
}
