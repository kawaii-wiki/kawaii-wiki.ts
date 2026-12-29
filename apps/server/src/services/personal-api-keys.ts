/**
 * API keys that people make for themselves, for programs that act on their
 * behalf. A key is its owner's permissions, limited to the scopes it was given.
 * It is checked again on every use, so a revoked, replaced or expired key, and
 * one whose owner was deactivated or changed the password, stops at once.
 */
import {
  type ApiKeyScope,
  type AppError,
  type Principal,
  type Result,
  actionsOfScopes,
  conflict,
  err,
  isApiKeyScope,
  notFound,
  ok,
  parseJsonStringArray,
  requirePermission,
  unauthorized,
  validationError,
} from '@kawaii-wiki/core'
import type { PersonalApiKeyRecord, PersonalApiKeyRepository } from '../repositories/personal-api-keys.ts'
import type { UserRecord } from '../repositories/users.ts'
import { cleanApiKeyName, cleanExpiration, generateApiKeySecret, hashApiKey } from './api-keys.ts'
import type { AuthzService } from './authz.ts'
import { isUserActive, type UserService } from './users.ts'

/** Not the prefix of role keys, which the REST API accepts. */
export const PERSONAL_API_KEY_PREFIX = 'tswp_'

export type PersonalApiKeyStatus = 'active' | 'expired' | 'revoked'

export interface PersonalApiKeyView {
  readonly id: string
  readonly name: string
  readonly scopes: ApiKeyScope[]
  readonly status: PersonalApiKeyStatus
  readonly expiresAt: number | null
  readonly lastUsedAt: number | null
  readonly revokedAt: number | null
  readonly issuedAt: number
  readonly createdAt: number
}

export interface OwnedPersonalApiKeyView extends PersonalApiKeyView {
  readonly userId: string
  /** Null when the account no longer exists. */
  readonly userName: string | null
}

export interface IssuedPersonalApiKey {
  readonly apiKey: PersonalApiKeyView
  /** Shown once; only its hash is stored. */
  readonly secret: string
}

export interface CreatePersonalApiKeyInput {
  readonly name: string
  readonly scopes: readonly string[]
  readonly expiresAt?: number | null
}

export interface ResolvedPersonalApiKey {
  readonly keyId: string
  readonly name: string
  readonly expiresAt: number | null
  readonly scopes: readonly ApiKeyScope[]
  readonly principal: Principal
}

export interface PersonalApiKeyService {
  list(principal: Principal | null): Promise<Result<PersonalApiKeyView[], AppError>>
  create(principal: Principal | null, input: CreatePersonalApiKeyInput): Promise<Result<IssuedPersonalApiKey, AppError>>
  /** A new secret for the same key. The old one stops working at once. */
  rotate(principal: Principal | null, id: string): Promise<Result<IssuedPersonalApiKey, AppError>>
  revoke(principal: Principal | null, id: string): Promise<Result<PersonalApiKeyView, AppError>>
  /** Everyone's keys, for administrators. */
  listAll(principal: Principal | null): Promise<Result<OwnedPersonalApiKeyView[], AppError>>
  revokeAny(principal: Principal | null, id: string): Promise<Result<OwnedPersonalApiKeyView, AppError>>
  resolve(secret: string | null | undefined): Promise<ResolvedPersonalApiKey | null>
}

const scopesOf = (row: PersonalApiKeyRecord): ApiKeyScope[] => parseJsonStringArray(row.scopes).filter(isApiKeyScope)

const statusOf = (row: PersonalApiKeyRecord, owner: UserRecord | undefined, now: number): PersonalApiKeyStatus => {
  if (row.revokedAt !== null || !isUserActive(owner) || owner.tokenInvalidBefore > row.issuedAt) return 'revoked'
  return row.expiresAt !== null && row.expiresAt <= now ? 'expired' : 'active'
}

const toView = (row: PersonalApiKeyRecord, owner: UserRecord | undefined): PersonalApiKeyView => ({
  id: row.id,
  name: row.name,
  scopes: scopesOf(row),
  status: statusOf(row, owner, Date.now()),
  expiresAt: row.expiresAt,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
  issuedAt: row.issuedAt,
  createdAt: row.createdAt,
})

const toOwnedView = (row: PersonalApiKeyRecord, owner: UserRecord | undefined): OwnedPersonalApiKeyView =>
  ({ ...toView(row, owner), userId: row.userId, userName: owner?.name ?? null })

const cleanScopes = (scopes: readonly string[]): Result<ApiKeyScope[], AppError> => {
  const unique = [...new Set(scopes)]
  if (!unique.every(isApiKeyScope)) return err(validationError('Unknown API key scope', 'scopes'))
  if (!unique.includes('page:read')) return err(validationError('An API key needs the page:read scope', 'scopes'))
  return ok(unique)
}

export const createPersonalApiKeyService = (
  repository: PersonalApiKeyRepository,
  users: Pick<UserService, 'findById'>,
  authz: Pick<AuthzService, 'principalForUser'>,
): PersonalApiKeyService => {
  /** The person behind a session. Role API keys are not people and have no keys of their own. */
  const ownerOf = async (principal: Principal | null): Promise<Result<UserRecord, AppError>> => {
    const user = principal ? await users.findById(principal.id) : undefined
    return isUserActive(user) ? ok(user) : err(unauthorized())
  }
  const ownKey = async (principal: Principal | null, id: string): Promise<Result<{ row: PersonalApiKeyRecord; owner: UserRecord }, AppError>> => {
    const owner = await ownerOf(principal)
    if (!owner.ok) return owner
    const row = await repository.findById(id)
    return row?.userId === owner.value.id ? ok({ row, owner: owner.value }) : err(notFound('API key not found'))
  }
  const revokeRow = async (row: PersonalApiKeyRecord): Promise<PersonalApiKeyRecord> => {
    await repository.revoke(row.id, Date.now())
    return await repository.findById(row.id) ?? row
  }

  return {
    async list(principal) {
      const owner = await ownerOf(principal)
      if (!owner.ok) return owner
      return ok((await repository.list(owner.value.id)).map((row) => toView(row, owner.value)))
    },

    async create(principal, input) {
      const owner = await ownerOf(principal)
      if (!owner.ok) return owner
      const name = cleanApiKeyName(input.name)
      if (!name.ok) return name
      const scopes = cleanScopes(input.scopes)
      if (!scopes.ok) return scopes
      const expiresAt = cleanExpiration(input.expiresAt)
      if (!expiresAt.ok) return expiresAt

      const secret = generateApiKeySecret(PERSONAL_API_KEY_PREFIX)
      const now = Date.now()
      const row: PersonalApiKeyRecord = {
        id: crypto.randomUUID(),
        userId: owner.value.id,
        name: name.value,
        keyHash: hashApiKey(secret),
        scopes: JSON.stringify(scopes.value),
        expiresAt: expiresAt.value,
        lastUsedAt: null,
        revokedAt: null,
        issuedAt: now,
        createdAt: now,
      }
      await repository.insert(row)
      return ok({ apiKey: toView(row, owner.value), secret })
    },

    async rotate(principal, id) {
      const own = await ownKey(principal, id)
      if (!own.ok) return own
      const secret = generateApiKeySecret(PERSONAL_API_KEY_PREFIX)
      const next = { ...own.value.row, keyHash: hashApiKey(secret), issuedAt: Date.now() }
      if (!await repository.replaceSecret(id, next.keyHash, next.issuedAt)) {
        return err(conflict('This API key was revoked or has expired; create a new one'))
      }
      return ok({ apiKey: toView(next, own.value.owner), secret })
    },

    async revoke(principal, id) {
      const own = await ownKey(principal, id)
      return own.ok ? ok(toView(await revokeRow(own.value.row), own.value.owner)) : own
    },

    async listAll(principal) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const rows = await repository.list()
      const owners = new Map(await Promise.all([...new Set(rows.map((row) => row.userId))]
        .map(async (id) => [id, await users.findById(id)] as const)))
      return ok(rows.map((row) => toOwnedView(row, owners.get(row.userId))))
    },

    async revokeAny(principal, id) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const row = await repository.findById(id)
      if (!row) return err(notFound('API key not found'))
      return ok(toOwnedView(await revokeRow(row), await users.findById(row.userId)))
    },

    async resolve(secret) {
      if (!secret?.startsWith(PERSONAL_API_KEY_PREFIX)) return null
      const row = await repository.findByHash(hashApiKey(secret))
      if (!row) return null
      const owner = await users.findById(row.userId)
      const now = Date.now()
      if (!isUserActive(owner) || statusOf(row, owner, now) !== 'active') return null
      // The write also notices a revocation that a replica of the database has not shown yet.
      if (!await repository.markUsedIfActive(row.id, row.keyHash, now)) return null
      const scopes = scopesOf(row)
      const principal = await authz.principalForUser(owner)
      return {
        keyId: row.id,
        name: row.name,
        expiresAt: row.expiresAt,
        scopes,
        principal: { ...principal, limitedTo: actionsOfScopes(scopes) },
      }
    },
  }
}
