/**
 * Puts SAML, LDAP, SCIM and the accounts they share together, and answers what
 * an administrator asks about them.
 */
import {
  type AppError,
  type Principal,
  type Result,
  err,
  notFound,
  ok,
  requirePermission,
} from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AdminRepository } from '../../repositories/admin.ts'
import type { AuthAccountRepository } from '../../repositories/auth-accounts.ts'
import type { AuthzRepository } from '../../repositories/authz.ts'
import type { IdentityRepository } from '../../repositories/identity.ts'
import type { UserRepository } from '../../repositories/users.ts'
import type { AuthProvider } from '../auth-providers.ts'
import type { AuthzService } from '../authz.ts'
import type { SpaceService } from '../spaces.ts'
import { type AccountService, type LinkRequestView, createAccountService, externalEmail } from './accounts.ts'
import { type IdentityEnv, type IdentityWarning, ldapSource, samlSource } from './config.ts'
import { createExchangeStore } from './exchanges.ts'
import { type GroupRules, createGroupReferences } from './group-references.ts'
import { type LdapConnector, connectLdap } from './ldap-client.ts'
import { type LdapDirectory, type LdapSyncReport, createLdapDirectory } from './ldap.ts'
import { type SamlServiceProvider, createSamlServiceProvider } from './saml.ts'
import { type ScimService, createScimService } from './scim.ts'

export interface IdentityProviderView {
  readonly id: string
  readonly kind: 'oidc' | 'saml' | 'ldap'
  readonly label: string
  readonly warnings: readonly IdentityWarning[]
  readonly acsUrl: string | null
  readonly metadataUrl: string | null
}

export type IdentityLinkRequestView = Omit<LinkRequestView, 'requestKey' | 'providerSubject'>

export interface IdentityOverview {
  readonly providers: readonly IdentityProviderView[]
  readonly scim: { readonly baseUrl: string; readonly warnings: readonly IdentityWarning[] } | null
  /** Whether some administrator can sign in while no identity provider answers. */
  readonly hasLocalAdmin: boolean
  readonly linkRequests: readonly IdentityLinkRequestView[]
}

export interface IdentityService {
  readonly saml: ReadonlyMap<string, SamlServiceProvider>
  readonly ldap: ReadonlyMap<string, LdapDirectory>
  /** For the AuthProvider service. */
  readonly providers: readonly AuthProvider[]
  readonly scim: ScimService | null
  readonly accounts: AccountService
  /** Ids of the providers that take addresses of this domain. */
  discover(email: string): string[]
  overview(principal: Principal | null): Promise<Result<IdentityOverview, AppError>>
  testDirectory(principal: Principal | null, id: string): Promise<Result<{ ok: true }, AppError>>
  syncDirectory(principal: Principal | null, id: string): Promise<Result<LdapSyncReport, AppError>>
  /** The sync that runs on its own schedule. */
  runScheduledSync(id: string): Promise<void>
  approveLinkRequest(principal: Principal | null, id: string): Promise<Result<IdentityLinkRequestView, AppError>>
  dismissLinkRequest(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>
  /** Signs out everybody who has used this provider, after switching it off or changing its keys. */
  endSessions(principal: Principal | null, id: string): Promise<Result<{ users: number }, AppError>>
}

export interface IdentityDeps {
  readonly env: IdentityEnv
  readonly publicOrigin: string
  readonly oidcProviders: ReadonlyArray<{ readonly id: string; readonly label: string }>
  readonly identity: IdentityRepository
  readonly users: UserRepository
  readonly authAccounts: AuthAccountRepository
  readonly groups: AuthzRepository
  /** Where access rules name groups. */
  readonly rules: GroupRules
  readonly admin: Pick<AdminRepository, 'listUsers'>
  readonly authz: AuthzService
  readonly spaces: Pick<SpaceService, 'replaceMissingAdmins'>
  readonly registration: () => 'open' | 'off'
  readonly requireEmailVerification: () => boolean
  readonly logger?: StructuredLogger
  /** How directories are reached; tests give their own. */
  readonly connect?: LdapConnector
}

const linkView = ({ requestKey: _requestKey, providerSubject: _providerSubject, ...view }: LinkRequestView): IdentityLinkRequestView => view

export const createIdentityService = (deps: IdentityDeps): IdentityService => {
  const { env, publicOrigin, identity, users, admin, logger } = deps
  const accounts = createAccountService(deps)
  const exchanges = createExchangeStore(identity)
  const saml = new Map(env.saml.map((config) => [config.id, createSamlServiceProvider(config, { publicOrigin, exchanges })]))
  const ldap = new Map(env.ldap.map((config) => [
    config.id,
    createLdapDirectory(config, { connect: deps.connect ?? connectLdap, accounts, identity, users, logger }),
  ]))
  const scim = env.scim
    ? createScimService(env.scim, publicOrigin, {
      identity, users, groups: deps.groups, groupKeyInUse: createGroupReferences(deps.rules), authz: deps.authz, accounts, logger,
    })
    : null

  const asAdmin = async <T>(principal: Principal | null, work: () => Promise<Result<T, AppError>>): Promise<Result<T, AppError>> => {
    const allowed = requirePermission(principal, 'admin:access')
    return allowed.ok ? work() : allowed
  }

  const runSync = async (id: string): Promise<Result<LdapSyncReport, AppError>> => {
    const directory = ldap.get(id)
    if (!directory) return err(notFound('Unknown auth provider'))
    const result = await directory.sync()
    if (logger) {
      audit(logger, result.ok ? 'ldap.sync' : 'ldap.sync.failed', {
        userId: null,
        provider: id,
        ...(result.ok ? { ...result.value } : { reason: result.error.message }),
      })
    }
    return result
  }

  const hasLocalAdmin = async (): Promise<boolean> => {
    for (const user of await admin.listUsers()) {
      if (user.role !== 'admin' || user.disabledAt !== null) continue
      if ((await identity.findProvisioned(user.id))?.createdBy) continue
      if (!(await identity.accountsForUser(user.id)).length) return true
    }
    return false
  }

  /** What `auth_accounts` calls a provider. */
  const storageKey = (id: string): string | null => {
    if (saml.has(id)) return samlSource(id)
    if (ldap.has(id)) return ldapSource(id)
    return deps.oidcProviders.some((provider) => provider.id === id) ? id : null
  }

  return {
    saml,
    ldap,
    providers: [...saml.values(), ...ldap.values()],
    scim,
    accounts,

    discover(value) {
      const email = externalEmail(value)
      if (!email) return []
      const domain = email.slice(email.lastIndexOf('@') + 1)
      return [...env.saml, ...env.ldap].filter(({ emailDomains }) => emailDomains.includes(domain)).map(({ id }) => id)
    },

    overview: (principal) => asAdmin(principal, async () => ok({
      providers: [
        ...deps.oidcProviders.map(({ id, label }) => ({ id, label, kind: 'oidc' as const, warnings: [], acsUrl: null, metadataUrl: null })),
        ...env.saml.map(({ id, label, warnings }) => {
          const provider = saml.get(id)!
          return { id, label, kind: 'saml' as const, warnings, acsUrl: provider.acsUrl, metadataUrl: provider.metadataUrl }
        }),
        ...env.ldap.map(({ id, label, warnings }) => ({ id, label, kind: 'ldap' as const, warnings, acsUrl: null, metadataUrl: null })),
      ],
      scim: env.scim && scim ? { baseUrl: scim.baseUrl, warnings: env.scim.warnings } : null,
      hasLocalAdmin: await hasLocalAdmin(),
      linkRequests: (await accounts.listLinkRequests()).map(linkView),
    })),

    testDirectory: (principal, id) => asAdmin(principal, async () => {
      const directory = ldap.get(id)
      return directory ? directory.test() : err(notFound('Unknown auth provider'))
    }),
    syncDirectory: (principal, id) => asAdmin(principal, () => runSync(id)),
    async runScheduledSync(id) {
      await runSync(id)
    },
    approveLinkRequest: (principal, id) => asAdmin(principal, async () => {
      const result = await accounts.approveLinkRequest(id)
      return result.ok ? ok(linkView(result.value)) : result
    }),
    dismissLinkRequest: (principal, id) => asAdmin(principal, () => accounts.dismissLinkRequest(id)),
    endSessions: (principal, id) => asAdmin(principal, async () => {
      const provider = storageKey(id)
      return provider ? ok({ users: await accounts.endSessions(provider) }) : err(notFound('Unknown auth provider'))
    }),
  }
}
