/**
 * SCIM 2.0 Users and Groups. Only what SCIM manages is visible to it: accounts
 * it created or was allowed to take over, and groups it created or was mapped to.
 * Unique columns make a repeated request fail instead of making a second one.
 */
import { timingSafeEqual } from 'node:crypto'
import { normalizePath } from '@kawaii-wiki/core'
import { audit, type StructuredLogger } from '../../observability/logging.ts'
import type { AuthAccountRecord } from '../../repositories/auth-accounts.ts'
import type { AuthzRepository } from '../../repositories/authz.ts'
import {
  DuplicateIdentityError,
  type IdentityRepository,
  type ScimGroupRecord,
  type ScimUserRecord,
  type ScimUserWithAccount,
} from '../../repositories/identity.ts'
import type { UserRepository } from '../../repositories/users.ts'
import type { AuthzService } from '../authz.ts'
import {
  type AccountService,
  emailDomainAllowed,
  externalEmail,
  externalName,
  findByExactEmail,
  roleOfGroups,
} from './accounts.ts'
import { type ScimEnv, SCIM_SOURCE, caselessName, hashToken, isBuiltInGroup } from './config.ts'
import {
  GROUP_SCHEMA,
  USER_SCHEMA,
  ScimError,
  type ListQuery,
  type PatchOperation,
  attributesOf,
  booleanValue,
  invalidValue,
  listResponse,
  matches,
  optionalString,
  patchOperations,
  pathParts,
  requiredString,
  scimDiscovery,
  scimNotFound,
  uniqueness,
} from './scim-protocol.ts'

/** What a user resource says about a person, apart from its id. */
interface UserState {
  userName: string
  externalId: string | null
  email: string | null
  active: boolean
  displayName: string | null
  givenName: string | null
  familyName: string | null
  formatted: string | null
}

export interface ScimUserResource {
  readonly id: string
  readonly [name: string]: unknown
}

export interface ScimGroupResource {
  readonly id: string
  readonly [name: string]: unknown
}

export interface ScimService {
  readonly baseUrl: string
  readonly discovery: ReturnType<typeof scimDiscovery>
  /** Whether the Authorization header carries the current or the previous token. */
  authorized(authorization: string | null | undefined): boolean
  listUsers(query: ListQuery): Promise<object>
  getUser(id: string): Promise<ScimUserResource>
  createUser(body: unknown): Promise<ScimUserResource>
  replaceUser(id: string, body: unknown): Promise<ScimUserResource>
  patchUser(id: string, body: unknown): Promise<ScimUserResource>
  deleteUser(id: string): Promise<void>
  listGroups(query: ListQuery, withMembers: boolean): Promise<object>
  getGroup(id: string, withMembers: boolean): Promise<ScimGroupResource>
  createGroup(body: unknown): Promise<ScimGroupResource>
  replaceGroup(id: string, body: unknown): Promise<ScimGroupResource>
  patchGroup(id: string, body: unknown): Promise<ScimGroupResource>
  deleteGroup(id: string): Promise<void>
}

export interface ScimDeps {
  readonly identity: IdentityRepository
  readonly users: Pick<UserRepository, 'findById' | 'findByEmail'>
  readonly groups: Pick<AuthzRepository, 'findGroup'>
  /** Whether access rules name a group key, whether or not a group has it. */
  readonly groupKeyInUse: (key: string) => Promise<boolean>
  readonly authz: Pick<AuthzService, 'ensureDefaults' | 'syncRoleGroup' | 'accessChanged'>
  readonly accounts: AccountService
  readonly logger?: StructuredLogger
}

const MAX_MEMBERS = 10_000

interface StoredData extends Partial<UserState> {
  /** The provider deleted the user. The record stays, to tell whether the same one comes back. */
  readonly deleted?: boolean
  readonly deletedExternalId?: string | null
}

const storedOf = (record: Pick<ScimUserRecord, 'data'>): StoredData => JSON.parse(record.data) as StoredData

const isDeleted = (record: Pick<ScimUserRecord, 'data'>): boolean => storedOf(record).deleted === true

const storedName = (record: Pick<ScimUserRecord, 'data'>): Pick<UserState, 'displayName' | 'givenName' | 'familyName' | 'formatted'> => {
  const data = storedOf(record)
  return {
    displayName: data.displayName ?? null,
    givenName: data.givenName ?? null,
    familyName: data.familyName ?? null,
    formatted: data.formatted ?? null,
  }
}

const storedData = ({ displayName, givenName, familyName, formatted }: UserState): string =>
  JSON.stringify({ displayName, givenName, familyName, formatted })

/** The name the resource gives the person, or `fallback` when it gives none. */
const accountName = (state: UserState, fallback: string): string => externalName(
  state.displayName || state.formatted || [state.givenName, state.familyName].filter(Boolean).join(' '),
  fallback,
)

/** The primary address, else the one for work, else the first. */
const pickEmail = (value: unknown): string | null => {
  if (value === undefined || value === null) return null
  if (!Array.isArray(value)) throw invalidValue('emails must be a list')
  const entries = value.map((entry) => attributesOf(entry, 'An email'))
  const primary = entries.find((entry) => entry.has('primary') && booleanValue(entry.get('primary'), 'primary'))
  const work = entries.find((entry) => String(entry.get('type')).toLowerCase() === 'work')
  return optionalString((primary ?? work ?? entries[0])?.get('value'), 'emails.value', 254)
}

const NAME_PARTS = { givenname: 'givenName', familyname: 'familyName', formatted: 'formatted' } as const

const setName = (state: UserState, value: unknown): void => {
  const parts = attributesOf(value, 'name')
  for (const [lower, field] of Object.entries(NAME_PARTS)) {
    if (parts.has(lower)) state[field] = optionalString(parts.get(lower), `name.${field}`, 200)
  }
}

/** One attribute of a patch. Attributes that are not kept are passed over. */
const patchAttribute = (state: UserState, op: PatchOperation['op'], path: string, value: unknown): void => {
  const parts = pathParts(path, USER_SCHEMA)
  if (!parts) return
  const removing = op === 'remove'
  const { attribute, sub, filter } = parts
  switch (attribute) {
    case 'active':
      if (removing) throw new ScimError(400, 'active cannot be removed', 'mutability')
      state.active = booleanValue(value, 'active')
      return
    case 'username':
      if (removing) throw new ScimError(400, 'userName cannot be removed', 'mutability')
      state.userName = requiredString(value, 'userName', 200)
      return
    case 'externalid':
      state.externalId = removing ? null : optionalString(value, 'externalId')
      return
    case 'displayname':
      state.displayName = removing ? null : optionalString(value, 'displayName', 200)
      return
    case 'name':
      if (sub) {
        const field = NAME_PARTS[sub as keyof typeof NAME_PARTS]
        if (field) state[field] = removing ? null : optionalString(value, `name.${field}`, 200)
      } else if (removing) {
        state.givenName = state.familyName = state.formatted = null
      } else {
        setName(state, value)
      }
      return
    case 'emails': {
      // There is one address here, the primary one for work; other entries are not kept.
      const kept = { type: 'work', primary: true, value: state.email }
      if (filter && !matches(kept, filter)) return
      if (removing) throw new ScimError(400, 'The address cannot be removed', 'mutability')
      const email = sub === 'value' ? optionalString(value, 'emails.value', 254) : sub ? null : pickEmail(Array.isArray(value) ? value : [value])
      if (email) state.email = email
      return
    }
    default:
  }
}

const patchedState = (current: UserState, body: unknown): UserState => {
  const state = { ...current }
  for (const { op, path, value } of patchOperations(body)) {
    if (path) {
      patchAttribute(state, op, path, value)
      continue
    }
    for (const [name, content] of attributesOf(value, 'value')) patchAttribute(state, op, name, content)
  }
  return state
}

/** A whole resource. `active`, the address and `externalId` stay as they were when it leaves them out. */
const resourceState = (body: unknown, current: UserState | null): UserState => {
  const resource = attributesOf(body)
  const userName = requiredString(resource.get('username'), 'userName', 200)
  const state: UserState = {
    userName,
    externalId: resource.has('externalid') ? optionalString(resource.get('externalid'), 'externalId') : current?.externalId ?? null,
    email: pickEmail(resource.get('emails')) ?? current?.email ?? (userName.includes('@') ? userName : null),
    active: resource.has('active') ? booleanValue(resource.get('active'), 'active') : current?.active ?? true,
    displayName: optionalString(resource.get('displayname'), 'displayName', 200),
    givenName: null,
    familyName: null,
    formatted: null,
  }
  if (resource.get('name') !== undefined && resource.get('name') !== null) setName(state, resource.get('name'))
  return state
}

const readable = <T>(read: () => T): T | undefined => {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** What a request sets, as `[attribute, value]`, leaving out the parts that cannot be read. */
const assignments = (body: unknown, request: 'replace' | 'patch'): [string, unknown][] => {
  const fields = readable(() => attributesOf(body))
  if (!fields) return []
  if (request === 'replace') return [...fields]
  const operations = fields.get('operations')
  return (Array.isArray(operations) ? operations : []).flatMap((operation) => readable((): [string, unknown][] => {
    const one = attributesOf(operation)
    if (!['add', 'replace'].includes(String(one.get('op')).toLowerCase())) return []
    const path = one.get('path')
    return path ? [[String(path).trim(), one.get('value')]] : [...attributesOf(one.get('value'))]
  }) ?? [])
}

/**
 * Whether a request switches the account off, read before and apart from the rest:
 * a deactivation holds also when something else in the request is refused. The
 * last `active` that can be read counts, as it does for the whole request.
 */
const asksToSwitchOff = (body: unknown, request: 'replace' | 'patch'): boolean => {
  let active: boolean | undefined
  for (const [name, value] of assignments(body, request)) {
    active = readable(() => pathParts(name, USER_SCHEMA)?.attribute === 'active' ? booleanValue(value, 'active') : undefined) ?? active
  }
  return active === false
}

const memberIds = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  const entries = Array.isArray(value) ? value : [value]
  if (entries.length > MAX_MEMBERS) throw invalidValue('There are too many members')
  return entries.map((entry) => requiredString(attributesOf(entry, 'A member').get('value'), 'members.value'))
}

interface GroupState {
  displayName: string
  externalId: string | null
  members: Set<string>
  /** The members that the request itself lists. Only they are given the membership again. */
  named: Set<string>
}

const patchedGroup = (current: GroupState, body: unknown): GroupState => {
  const state = { ...current, members: new Set(current.members), named: new Set(current.named) }
  const add = (ids: readonly string[]): void => {
    for (const id of ids) {
      state.members.add(id)
      state.named.add(id)
    }
  }
  const remove = (ids: Iterable<string>): void => {
    for (const id of ids) {
      state.members.delete(id)
      state.named.delete(id)
    }
  }
  const apply = (op: PatchOperation['op'], path: string, value: unknown): void => {
    const parts = pathParts(path, GROUP_SCHEMA)
    if (!parts) return
    if (parts.attribute === 'displayname') {
      if (op === 'remove') throw new ScimError(400, 'displayName cannot be removed', 'mutability')
      state.displayName = requiredString(value, 'displayName', 200)
    } else if (parts.attribute === 'externalid') {
      state.externalId = op === 'remove' ? null : optionalString(value, 'externalId')
    } else if (parts.attribute === 'members') {
      if (op === 'add') {
        add(memberIds(value))
      } else if (op === 'replace') {
        if (parts.filter) throw new ScimError(400, 'A member is added or removed, not replaced', 'invalidPath')
        remove([...state.members])
        add(memberIds(value))
      } else if (parts.filter) {
        const filter = parts.filter
        remove([...state.members].filter((id) => matches({ value: id }, filter)))
      } else if (value === undefined) {
        remove([...state.members])
      } else {
        remove(memberIds(value))
      }
    }
  }
  for (const { op, path, value } of patchOperations(body)) {
    if (path) {
      apply(op, path, value)
      continue
    }
    for (const [name, content] of attributesOf(value, 'value')) apply(op, name, content)
  }
  return state
}

export const createScimService = (
  config: ScimEnv,
  publicOrigin: string,
  { identity, users, groups, groupKeyInUse, authz, accounts, logger }: ScimDeps,
): ScimService => {
  const baseUrl = `${publicOrigin}/scim/v2`
  // A write reads, decides and then stores. Two at once could undo one another,
  // such as a change of name that switches a deactivated user on again.
  let queue: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(write: () => Promise<T>): Promise<T> => {
    const result = queue.then(write)
    queue = result.catch(() => undefined)
    return result
  }
  const record = (action: string, fields: Record<string, unknown>): void => {
    if (logger) audit(logger, action, { userId: null, ...fields })
  }
  const location = (kind: 'Users' | 'Groups', id: string): string => `${baseUrl}/${kind}/${encodeURIComponent(id)}`
  const meta = (resourceType: 'User' | 'Group', id: string, createdAt: number, updatedAt: number) => ({
    resourceType,
    created: new Date(createdAt).toISOString(),
    lastModified: new Date(updatedAt).toISOString(),
    location: location(`${resourceType}s`, id),
  })
  const liveGroups = async (): Promise<ScimGroupRecord[]> => (await identity.listScimGroups()).filter(({ deletedAt }) => deletedAt === null)
  const liveUsers = async (): Promise<ScimUserWithAccount[]> => (await identity.listScimUsers()).filter((row) => !isDeleted(row))

  const userResources = async (rows: readonly ScimUserWithAccount[]): Promise<ScimUserResource[]> => {
    const byKey = new Map((await liveGroups()).map((group) => [group.groupKey, group]))
    const claims = Map.groupBy(await identity.listClaims({ source: SCIM_SOURCE }), ({ userId }) => userId)
    return rows.map((row) => {
      const { displayName, givenName, familyName, formatted } = storedName(row)
      const name = Object.fromEntries(Object.entries({ formatted, givenName, familyName }).filter(([, value]) => value))
      return {
        schemas: [USER_SCHEMA],
        id: row.userId,
        ...(row.externalId ? { externalId: row.externalId } : {}),
        userName: row.userName,
        ...(displayName ? { displayName } : {}),
        ...(Object.keys(name).length ? { name } : {}),
        emails: [{ value: row.email, type: 'work', primary: true }],
        active: row.disabledAt === null,
        groups: (claims.get(row.userId) ?? []).flatMap(({ groupKey }) => {
          const group = byKey.get(groupKey)
          return group ? [{ value: group.id, display: group.displayName }] : []
        }),
        meta: meta('User', row.userId, row.createdAt, row.updatedAt),
      }
    })
  }

  const findUser = async (id: string): Promise<ScimUserWithAccount> => {
    const row = await identity.findScimUser(id)
    if (!row || isDeleted(row)) throw scimNotFound()
    return row
  }
  const userResource = async (id: string): Promise<ScimUserResource> => (await userResources([await findUser(id)]))[0]!

  const linkValue = (state: Pick<UserState, 'externalId' | 'userName'>): string | null =>
    config.linkAttribute === 'externalId' ? state.externalId : state.userName

  /** The link that lets the person sign in through the configured provider without asking anybody. */
  const signInLink = (userId: string, email: string, subject: string | null): AuthAccountRecord | undefined => {
    if (!config.linkProvider || !subject) return undefined
    const now = Date.now()
    return {
      id: crypto.randomUUID(), userId, provider: config.linkProvider, providerSubject: subject, email, createdAt: now, updatedAt: now,
    }
  }

  /**
   * The sign-in that an account deleted over SCIM still has goes to whoever is
   * given it next. Until then it stays, so that the deleted one is refused and
   * not registered anew.
   */
  const releaseSignIn = async (subject: string | null): Promise<void> => {
    if (!config.linkProvider || !subject) return
    const link = (await identity.listAccounts(config.linkProvider)).find(({ providerSubject }) => providerSubject === subject)
    const holder = link && await identity.findScimUser(link.userId)
    if (holder && isDeleted(holder)) await identity.unlinkAccounts(holder.userId, config.linkProvider)
  }

  const allowedEmail = (value: string | null): string => {
    const email = value ? externalEmail(value) : null
    if (!email) throw invalidValue('A valid email address is required')
    if (!emailDomainAllowed(email, config.emailDomains)) throw invalidValue('The domain of the email address is not allowed')
    return email
  }

  const refuseTaken = async (state: UserState, userId: string | null): Promise<void> => {
    const others = (await identity.listScimUsers()).filter((row) => row.userId !== userId)
    if (others.some((row) => row.userNameKey === caselessName(state.userName))) throw uniqueness('userName is taken')
    if (state.externalId && others.some((row) => row.externalId === state.externalId)) throw uniqueness('externalId is taken')
  }

  /** Also for an account that is off already: then only SCIM may switch it on again. */
  const switchOff = async (userId: string): Promise<void> => {
    if (await accounts.deactivate(userId, SCIM_SOURCE) === 'last-admin') {
      throw new ScimError(409, 'The last active administrator cannot be deactivated', 'mutability')
    }
  }
  const switchOn = async (userId: string): Promise<void> => {
    if (!await accounts.reactivate(userId, SCIM_SOURCE)) {
      throw new ScimError(409, 'The account was deactivated in the wiki and stays so', 'mutability')
    }
  }

  const update = async (id: string, body: unknown, request: 'replace' | 'patch'): Promise<ScimUserResource> => {
    const row = await findUser(id)
    // Before anything else is checked: whatever is wrong with the rest of the
    // request, somebody who is to be switched off is switched off.
    if (asksToSwitchOff(body, request)) await switchOff(id)
    const current: UserState = {
      ...storedName(row),
      userName: row.userName,
      externalId: row.externalId,
      email: row.email,
      active: row.disabledAt === null,
    }
    const state = request === 'replace' ? resourceState(body, current) : patchedState(current, body)
    const user = await users.findById(id)
    if (!user) throw scimNotFound()
    const email = state.email?.toLowerCase() === row.email ? row.email : allowedEmail(state.email)
    await refuseTaken(state, id)
    const provisioned = await identity.findProvisioned(id)
    const linkChanged = linkValue(state) !== linkValue(current)
    // Whoever holds the token could otherwise take over an administrator who was here before.
    if (provisioned?.createdBy !== SCIM_SOURCE && (email !== row.email || linkChanged) && await accounts.administers(user)) {
      throw new ScimError(409, 'The address and sign-in of this administrator are managed in the wiki', 'mutability')
    }
    const holder = email === row.email ? undefined : await findByExactEmail(users, email)
    if (holder && holder.id !== id) throw uniqueness('An account has this email address already')

    // Only when the request changes it: one about something else does not switch anybody on.
    // It may be refused, and then nothing else changes.
    if (state.active && !current.active) await switchOn(id)
    const name = accountName(state, user.name)
    if (linkChanged) await releaseSignIn(linkValue(state))
    try {
      await identity.updateUser(id, { ...(name === user.name ? {} : { name }), ...(email === user.email ? {} : { email }) })
      await identity.updateScimUser({
        userId: id,
        userNameKey: caselessName(state.userName),
        userName: state.userName,
        externalId: state.externalId,
        data: storedData(state),
        createdAt: row.createdAt,
        updatedAt: Date.now(),
      }, linkChanged ? signInLink(id, email, linkValue(state)) : undefined)
    } catch (error) {
      if (error instanceof DuplicateIdentityError) throw uniqueness('The account, userName or externalId is taken')
      throw error
    }
    if (linkChanged && config.linkProvider && !linkValue(state)) await identity.unlinkAccounts(id, config.linkProvider)
    record('scim.user.update', { targetId: id, active: state.active })
    return userResource(id)
  }

  const groupNames = async (userId: string): Promise<string[]> => {
    const byKey = new Map((await liveGroups()).map((group) => [group.groupKey, group.displayKey]))
    return (await identity.listClaims({ source: SCIM_SOURCE, userId })).flatMap(({ groupKey }) => byKey.get(groupKey) ?? [])
  }

  /** Roles of the accounts that SCIM made follow their groups. */
  const applyRoles = async (userIds: Iterable<string>): Promise<void> => {
    if (!config.roleMap.size) return
    for (const userId of userIds) {
      await accounts.applyRole(SCIM_SOURCE, userId, roleOfGroups(config.roleMap, await groupNames(userId), config.defaultRole))
    }
  }

  const membersOf = async (groupKey: string): Promise<string[]> =>
    (await identity.listClaims({ source: SCIM_SOURCE, groupKey })).map(({ userId }) => userId)

  const groupResources = async (records: readonly ScimGroupRecord[], withMembers: boolean): Promise<ScimGroupResource[]> => {
    const names = new Map((await identity.listScimUsers()).map((row) => [row.userId, row.userName]))
    const claims = Map.groupBy(await identity.listClaims({ source: SCIM_SOURCE }), ({ groupKey }) => groupKey)
    return records.map((group) => ({
      schemas: [GROUP_SCHEMA],
      id: group.id,
      ...(group.externalId ? { externalId: group.externalId } : {}),
      displayName: group.displayName,
      ...(withMembers ? {
        members: (claims.get(group.groupKey) ?? []).flatMap(({ userId }) => {
          const display = names.get(userId)
          return display === undefined ? [] : [{ value: userId, display }]
        }),
      } : {}),
      meta: meta('Group', group.id, group.createdAt, group.updatedAt),
    }))
  }

  const findGroup = async (id: string): Promise<ScimGroupRecord> => {
    const group = await identity.findScimGroup(id)
    if (!group || group.deletedAt !== null) throw scimNotFound()
    return group
  }

  const requireUsers = async (ids: Iterable<string>): Promise<void> => {
    const known = new Set((await liveUsers()).map(({ userId }) => userId))
    for (const id of ids) if (!known.has(id)) throw invalidValue('A member is not a user that SCIM manages')
  }

  const refuseTakenGroup = async (state: GroupState, id: string | null): Promise<void> => {
    const others = (await liveGroups()).filter((group) => group.id !== id)
    if (others.some((group) => group.displayKey === caselessName(state.displayName))) throw uniqueness('displayName is taken')
    if (state.externalId && others.some((group) => group.externalId === state.externalId)) throw uniqueness('externalId is taken')
  }

  /** A deleted group that had this externalId gives it up to a group of another name. */
  const freeExternalId = async (externalId: string | null, keep: string | undefined): Promise<void> => {
    if (externalId === null) return
    for (const group of await identity.listScimGroups()) {
      if (group.deletedAt !== null && group.id !== keep && group.externalId === externalId) {
        await identity.updateScimGroup({ ...group, externalId: null })
      }
    }
  }

  /**
   * `named` are given the membership, also again after it was taken away by hand.
   * Those the request does not name are left as they are, so that one request
   * cannot bring back a member that another one has just removed.
   */
  const setMembers = async (group: ScimGroupRecord, wanted: ReadonlySet<string>, named: ReadonlySet<string>): Promise<void> => {
    const current = await membersOf(group.groupKey)
    for (const userId of named) await accounts.claimMembership(SCIM_SOURCE, userId, group.groupKey)
    for (const userId of current) {
      if (!wanted.has(userId)) await accounts.releaseMembership(SCIM_SOURCE, userId, group.groupKey)
    }
    await applyRoles(new Set([...current, ...wanted]))
  }

  const updateGroup = async (id: string, next: (current: GroupState) => GroupState): Promise<ScimGroupResource> => {
    const group = await findGroup(id)
    const current: GroupState = {
      displayName: group.displayName,
      externalId: group.externalId,
      members: new Set(await membersOf(group.groupKey)),
      named: new Set(),
    }
    const state = next(current)
    await refuseTakenGroup(state, id)
    await freeExternalId(state.externalId, id)
    await requireUsers([...state.members].filter((userId) => !current.members.has(userId)))
    // A new name keeps the wiki group, so rules that name it go on working.
    const renamed = {
      ...group,
      displayName: state.displayName,
      displayKey: caselessName(state.displayName),
      externalId: state.externalId,
      updatedAt: Date.now(),
    }
    try {
      await identity.updateScimGroup(renamed)
    } catch (error) {
      if (error instanceof DuplicateIdentityError) throw uniqueness('displayName or externalId is taken')
      throw error
    }
    await setMembers(renamed, state.members, state.named)
    record('scim.group.update', { targetId: id, groupKey: group.groupKey, members: state.members.size })
    return (await groupResources([renamed], true))[0]!
  }

  return {
    baseUrl,
    discovery: scimDiscovery(baseUrl),

    authorized(authorization) {
      const token = /^Bearer[ ]+(\S+)$/i.exec(authorization ?? '')?.[1]
      if (!token) return false
      const hash = Buffer.from(hashToken(token))
      return config.tokenHashes.some((expected) => timingSafeEqual(hash, Buffer.from(expected)))
    },

    async listUsers(query) {
      return listResponse(await userResources(await liveUsers()), query, USER_SCHEMA)
    },
    getUser: userResource,

    createUser: (body) => inTurn(async () => {
      const state = resourceState(body, null)
      const email = allowedEmail(state.email)
      await refuseTaken(state, null)
      const existing = await findByExactEmail(users, email)
      const now = Date.now()
      const resource = (userId: string): ScimUserRecord => ({
        userId,
        userNameKey: caselessName(state.userName),
        userName: state.userName,
        externalId: state.externalId,
        data: storedData(state),
        createdAt: now,
        updatedAt: now,
      })
      try {
        if (existing) {
          const held = await identity.findScimUser(existing.id)
          if (held && !isDeleted(held)) throw uniqueness('An account has this email address already')
          // The same user, deleted before and named by the provider as then. The address alone does
          // not say so: whoever was given it later would get what the account has.
          const returning = held !== undefined && state.externalId !== null
            && storedOf(held).deletedExternalId === state.externalId
          if (!returning && !(config.adoptExisting && !await accounts.administers(existing))) {
            throw uniqueness('An account has this email address already, and SCIM may not take it over')
          }
          const provisioned = await identity.findProvisioned(existing.id)
          if (state.active && existing.disabledAt !== null && provisioned?.deactivatedBy !== SCIM_SOURCE) {
            throw new ScimError(409, 'The account was deactivated in the wiki and stays so', 'mutability')
          }
          // Switching off comes first: when it is refused, nothing has changed yet.
          if (!state.active) await switchOff(existing.id)
          await releaseSignIn(linkValue(state))
          const account = signInLink(existing.id, email, linkValue(state))
          if (held) await identity.updateScimUser(resource(existing.id), account)
          else await identity.createScimUser({ record: resource(existing.id), account })
          if (state.active) await switchOn(existing.id)
          const name = accountName(state, existing.name)
          if (name !== existing.name) await identity.updateUser(existing.id, { name })
          record('scim.user.adopt', { targetId: existing.id, active: state.active })
          return userResource(existing.id)
        }
        await authz.ensureDefaults()
        await releaseSignIn(linkValue(state))
        const user = await accounts.createAccount({
          email,
          name: accountName(state, state.userName),
          role: config.defaultRole,
          disabledAt: state.active ? null : now,
        })
        await identity.createScimUser({
          user,
          record: resource(user.id),
          provisioned: { userId: user.id, createdBy: SCIM_SOURCE, deactivatedBy: state.active ? null : SCIM_SOURCE, updatedAt: now },
          account: signInLink(user.id, email, linkValue(state)),
        })
        await authz.syncRoleGroup(user.id, user.role)
        record('scim.user.create', { targetId: user.id, active: state.active })
        return userResource(user.id)
      } catch (error) {
        if (error instanceof DuplicateIdentityError) throw uniqueness('The account, userName or externalId is taken')
        throw error
      }
    }),

    replaceUser: (id, body) => inTurn(() => update(id, body, 'replace')),
    patchUser: (id, body) => inTurn(() => update(id, body, 'patch')),

    deleteUser: (id) => inTurn(async () => {
      const row = await findUser(id)
      await switchOff(id)
      for (const { groupKey } of await identity.listClaims({ source: SCIM_SOURCE, userId: id })) {
        await accounts.releaseMembership(SCIM_SOURCE, id, groupKey)
      }
      // The role that the groups gave goes with them, should the account come back.
      await applyRoles([id])
      // The userName and externalId are free again.
      await identity.updateScimUser({
        userId: id,
        userNameKey: `\u0001${id}`,
        userName: row.userName,
        externalId: null,
        data: JSON.stringify({ ...storedName(row), deleted: true, deletedExternalId: row.externalId } satisfies StoredData),
        createdAt: row.createdAt,
        updatedAt: Date.now(),
      })
      record('scim.user.delete', { targetId: id })
    }),

    async listGroups(query, withMembers) {
      // Filtering may name members, so they are left out only afterwards.
      const all = await groupResources(await liveGroups(), true)
      const list = listResponse(all, query, GROUP_SCHEMA)
      return withMembers ? list : { ...list, Resources: list.Resources.map(({ members: _members, ...group }) => group) }
    },
    async getGroup(id, withMembers) {
      return (await groupResources([await findGroup(id)], withMembers))[0]!
    },

    createGroup: (body) => inTurn(async () => {
      const resource = attributesOf(body)
      const members = new Set(memberIds(resource.get('members')))
      const state: GroupState = {
        displayName: requiredString(resource.get('displayname'), 'displayName', 200),
        externalId: optionalString(resource.get('externalid'), 'externalId'),
        members,
        named: members,
      }
      await refuseTakenGroup(state, null)
      await requireUsers(state.members)
      const displayKey = caselessName(state.displayName)
      const mapped = config.groupMap.get(displayKey)
      const groupKey = mapped ?? normalizePath(state.displayName).replace(/\//g, '-').slice(0, 80)
      if (!groupKey) throw invalidValue('displayName must contain letters or digits')
      if (isBuiltInGroup(groupKey)) throw uniqueness('The wiki keeps this group name for itself')

      await authz.ensureDefaults()
      const records = await identity.listScimGroups()
      const before = records.find((group) => group.groupKey === groupKey)
      if (before && before.deletedAt === null) throw uniqueness('Another group is mapped to this wiki group')
      const wikiGroup = await groups.findGroup(groupKey)
      // Unless an administrator mapped the name, a new group takes nothing over: neither a group
      // made in the wiki nor what rules give to a key. The same group coming back keeps both.
      const returning = before !== undefined && state.externalId !== null && before.externalId === state.externalId
      if (!mapped && !returning) {
        if (!before && wikiGroup) throw uniqueness('A wiki group has this name already')
        if (await groupKeyInUse(groupKey)) {
          throw uniqueness('Access rules name a group of this name; map it with SCIM_GROUP_MAP if this group is the one they mean')
        }
      }
      await freeExternalId(state.externalId, before?.id)

      const now = Date.now()
      const group: ScimGroupRecord = {
        id: before?.id ?? crypto.randomUUID(),
        groupKey,
        displayName: state.displayName,
        displayKey,
        externalId: state.externalId,
        createdAt: before?.createdAt ?? now,
        updatedAt: now,
        deletedAt: null,
      }
      try {
        if (before) await identity.updateScimGroup(group)
        else {
          await identity.insertScimGroup(group, wikiGroup ? undefined : {
            id: crypto.randomUUID(), key: groupKey, name: state.displayName, description: '', createdAt: now,
          })
        }
      } catch (error) {
        if (error instanceof DuplicateIdentityError) throw uniqueness('displayName or externalId is taken')
        throw error
      }
      await setMembers(group, state.members, state.named)
      record('scim.group.create', { targetId: group.id, groupKey, members: state.members.size })
      return (await groupResources([group], true))[0]!
    }),

    replaceGroup: (id, body) => inTurn(() => updateGroup(id, (current) => {
      const resource = attributesOf(body)
      const listed = resource.has('members') ? new Set(memberIds(resource.get('members'))) : null
      return {
        displayName: requiredString(resource.get('displayname'), 'displayName', 200),
        externalId: optionalString(resource.get('externalid'), 'externalId'),
        members: listed ?? current.members,
        named: listed ?? current.named,
      }
    })),
    patchGroup: (id, body) => inTurn(() => updateGroup(id, (current) => patchedGroup(current, body))),

    deleteGroup: (id) => inTurn(async () => {
      const group = await findGroup(id)
      await setMembers(group, new Set(), new Set())
      // The wiki group and the rules that name it stay. The name is free again.
      // The externalId stays, to tell whether the same group comes back.
      await identity.updateScimGroup({ ...group, displayKey: `\u0001${group.id}`, updatedAt: Date.now(), deletedAt: Date.now() })
      record('scim.group.delete', { targetId: id, groupKey: group.groupKey })
    }),
  }
}
