/**
 * Spaces: who is in them, how they are set up, and what state they are in.
 *
 * This service changes what `can()` in core decides from. It takes no decision
 * about a page itself.
 */
import {
  type AppError,
  DEFAULT_SPACE_SETTINGS,
  type Principal,
  PERSONAL_SPACE_SETTINGS,
  type Result,
  type SpaceAccess,
  type SpaceAiPolicy,
  type SpaceRole,
  type SpaceSettings,
  type SpaceState,
  type SpaceSubjectType,
  can,
  cleanSpaceSettings,
  conflict,
  err,
  forbidden,
  isPersonalSpaceKey,
  isSpaceAccess,
  isSpaceAiPolicy,
  isSpaceRole,
  isSpaceSubjectType,
  normalizePath,
  notFound,
  ok,
  personalSpaceKey,
  requirePermission,
  slugifySegment,
  spaceKeyOf,
  spaceRoleAt,
  validationError,
} from '@kawaii-wiki/core'
import type { AdminRepository, AdminUserRecord } from '../repositories/admin.ts'
import type { AuthzRepository } from '../repositories/authz.ts'
import type { SpaceChanges, SpaceMemberRecord, SpaceRecord, SpaceRepository } from '../repositories/spaces.ts'
import type { AuthzService } from './authz.ts'
import type { PageAccessService, PageVisibility } from './page-access.ts'
import { isUserActive } from './users.ts'

export interface SpaceView {
  readonly key: string
  readonly name: string
  readonly description: string
  readonly icon: string
  /** The default space is the one with the home page. */
  readonly type: 'default' | 'team' | 'personal'
  readonly access: SpaceAccess
  readonly state: SpaceState
  readonly owner: { readonly id: string; readonly name: string | null } | null
  /** What the reader may do here, null when only single pages are open to them. */
  readonly role: SpaceRole | null
  readonly publicSharing: boolean
  readonly aiPolicy: SpaceAiPolicy
  /** Place in the order that administrators gave the spaces, 0 without one. */
  readonly position: number
  /** Pages that the reader can see. */
  readonly pages: number
  readonly createdAt: number | null
  readonly updatedAt: number
}

export interface SpaceMemberView {
  readonly subjectType: SpaceSubjectType
  readonly subjectId: string | null
  /** Null for a person or group that no longer exists, and for everyone. */
  readonly name: string | null
  readonly role: SpaceRole
  /** False for a person whose account is deactivated. */
  readonly active: boolean
}

export interface SpaceSubjectView {
  readonly subjectType: SpaceSubjectType
  readonly subjectId: string | null
  readonly name: string
}

export interface CreateSpaceInput {
  readonly key?: string
  readonly name: string
  readonly description?: string
  readonly icon?: string
  readonly access?: string
  readonly publicSharing?: boolean
  readonly aiPolicy?: string
}

export interface UpdateSpaceInput {
  readonly name?: string
  readonly description?: string
  readonly icon?: string
  readonly access?: string
  readonly ownerId?: string | null
  readonly publicSharing?: boolean
  readonly aiPolicy?: string
}

export interface SpaceMemberInput {
  readonly subjectType: string
  readonly subjectId?: string | null
}

/** A personal space whose owner can no longer sign in. */
export interface AbandonedSpace {
  readonly key: string
  readonly owner: { readonly id: string; readonly name: string | null }
  readonly pages: number
  readonly updatedAt: number
}

/** A space, its members and settings, as a site backup holds them. */
export interface SpaceBackup {
  readonly key: string
  readonly name: string
  readonly description: string
  readonly icon: string
  readonly type: SpaceRecord['type']
  readonly access: SpaceAccess
  readonly state: SpaceState
  readonly ownerId: string | null
  readonly settings: SpaceSettings
  readonly position: number
  readonly members: ReadonlyArray<Pick<SpaceMemberRecord, 'subjectType' | 'subjectId' | 'role'>>
}

/** A space as an import that sets its members finds it. */
export interface FoundSpace {
  readonly version: number
  readonly createdAt: number
  /** Only its members read it, and no public link opens it. */
  readonly isClosed: boolean
  readonly members: ReadonlyArray<Pick<SpaceMemberRecord, 'subjectType' | 'subjectId' | 'role'>>
}

/**
 * For imports, which say whom a space lets in. Nothing here asks for permission: an import is
 * started by an administrator, and it only ever closes a space or changes one that it closed.
 */
export interface SpaceImports {
  /** What there is at this key, and whether it can be for members only at all. */
  look(key: string): Promise<{ readonly closable: boolean; readonly space?: FoundSpace }>
  /** A space for members only with exactly these members, called `name` or after its key. False when the key is taken. */
  create(key: string, createdAt: number, createdBy: string, members: FoundSpace['members'], name?: string): Promise<boolean>
  /** False when the space no longer has this version. */
  setMembers(key: string, version: number, members: FoundSpace['members'], by: string): Promise<boolean>
  /** Forget a space that holds nothing. False when it no longer has this version. */
  remove(key: string, version: number): Promise<boolean>
}

export interface SpaceService {
  readonly imports: SpaceImports
  /** The spaces that the reader may know about. Deleted ones only for those who can restore them. */
  list(principal: Principal | null, states?: readonly SpaceState[]): Promise<SpaceView[]>
  get(principal: Principal | null, key: string): Promise<Result<SpaceView, AppError>>
  create(principal: Principal | null, input: CreateSpaceInput): Promise<Result<SpaceView, AppError>>
  /** The personal space of this person, made now if there is none. */
  openPersonal(principal: Principal | null, name?: string): Promise<Result<{ space: SpaceView; created: boolean }, AppError>>
  update(principal: Principal | null, key: string, input: UpdateSpaceInput): Promise<Result<SpaceView, AppError>>
  /** Archive, delete or bring back. The pages stay as they are. */
  setState(principal: Principal | null, key: string, state: SpaceState): Promise<Result<SpaceView, AppError>>
  /** Whether a deleted space may be removed for good, together with its pages. */
  requirePurge(principal: Principal | null, key: string): Promise<Result<SpaceRecord, AppError>>
  /** Forget a space whose pages are gone. */
  forget(key: string): Promise<void>
  /** Set-up spaces that are not named come after the others. */
  setOrder(principal: Principal | null, keys: readonly string[]): Promise<Result<SpaceView[], AppError>>
  members(principal: Principal | null, key: string): Promise<Result<SpaceMemberView[], AppError>>
  /** People and groups that can be added. */
  candidates(principal: Principal | null, key: string): Promise<Result<SpaceSubjectView[], AppError>>
  setMember(principal: Principal | null, key: string, member: SpaceMemberInput, role: string): Promise<Result<SpaceMemberView[], AppError>>
  removeMember(principal: Principal | null, key: string, member: SpaceMemberInput): Promise<Result<SpaceMemberView[], AppError>>
  /**
   * Give every space that lost its last administrator to the administrators of
   * the site. Call after an account or a group changed. Returns those spaces.
   */
  replaceMissingAdmins(): Promise<string[]>
  /** Whether pages at this path can have a public link. */
  allowsSharing(path: string): Promise<boolean>
  settingsAt(path: string): Promise<SpaceSettings>
  /** Whether only the people in a space can read its pages. */
  isClosed(key: string): Promise<boolean>
  /** Personal spaces of deactivated accounts, for administrators. */
  abandoned(principal: Principal | null): Promise<Result<AbandonedSpace[], AppError>>
  /**
   * Somebody who acts as the owner of one abandoned personal space, so that its
   * pages can be handed over or deleted. Refused while the owner can sign in.
   */
  asOwnerOf(principal: Principal | null, key: string): Promise<Result<Principal, AppError>>
  /** The person whose personal space this is. */
  ownerOf(key: string): Promise<string | null>
  backup(include: { readonly personal: boolean }, keys?: readonly string[]): Promise<SpaceBackup[]>
  /**
   * Create or replace a space from a backup, active, so that its pages can
   * follow. A personal space is only restored when its owner has none: nobody
   * else gets to write into one that is in use. Members that do not exist here
   * are left out and named in the answer.
   */
  restoreBackup(backup: SpaceBackup): Promise<{ readonly restored: boolean; readonly skippedMembers: string[] }>
  /** Somebody who can write into the personal spaces that `restoreBackup` just created. */
  asRestorer(principal: Principal, keys: readonly string[]): Promise<Principal>
  /** The last step of a restored space, after its pages. */
  restoreState(key: string, state: SpaceState): Promise<void>
}

export interface SpaceServiceOptions {
  readonly repository: SpaceRepository
  readonly users: Pick<AdminRepository, 'listUsers' | 'listGroupMemberships'>
  readonly groups: Pick<AuthzRepository, 'listGroups'>
  readonly authz: Pick<AuthzService, 'principalsForUsers' | 'accessChanged' | 'policy' | 'hidesSpace'>
  readonly listPages: () => Promise<Array<PageVisibility & { readonly updatedAt: number }>>
  readonly access: Pick<PageAccessService, 'visible'>
  readonly homePath: () => string
  readonly personalSpaces: () => boolean
}

const MAX_KEY_LENGTH = 80
const MAX_NAME_LENGTH = 80
const MAX_DESCRIPTION_LENGTH = 500
const MAX_ICON_LENGTH = 24
/** First path segments that the server answers itself. */
const RESERVED_KEYS: readonly string[] = ['api', 'assets', 'ui']
const ADMIN_GROUP = 'admins'
/** Anonymous readers. It has no members, so it cannot hold a role. */
const GUEST_GROUP = 'guests'
const ATTEMPTS = 5

const isSameSubject = (
  a: Pick<SpaceMemberRecord, 'subjectType' | 'subjectId'>,
  b: Pick<SpaceMemberRecord, 'subjectType' | 'subjectId'>,
): boolean => a.subjectType === b.subjectType && a.subjectId === b.subjectId

const unconfigured = (key: string, now: number): SpaceRecord => ({
  key,
  name: key,
  description: '',
  icon: '',
  type: 'team',
  access: 'site',
  state: 'active',
  ownerId: null,
  personalOf: null,
  settings: JSON.stringify(DEFAULT_SPACE_SETTINGS),
  position: 0,
  version: 1,
  createdBy: null,
  createdAt: now,
  updatedAt: now,
})

const settingsOf = (space: SpaceRecord | undefined): SpaceSettings => {
  if (!space) return DEFAULT_SPACE_SETTINGS
  if (space.type === 'personal') return PERSONAL_SPACE_SETTINGS
  try {
    return cleanSpaceSettings(JSON.parse(space.settings))
  } catch {
    return DEFAULT_SPACE_SETTINGS
  }
}

/** One's own space comes first, and what has no place in the order comes last. */
const rank = ({ type, position }: Pick<SpaceView, 'type' | 'position'>): number =>
  type === 'personal' ? 0 : position || Number.MAX_SAFE_INTEGER

const missingSpace = (key: string): AppError => notFound(`No space "${key}"`)
const changedMeanwhile = conflict('This space was changed at the same time; try again')

export const createSpaceService = ({
  repository, users, groups, authz, listPages, access, homePath, personalSpaces,
}: SpaceServiceOptions): SpaceService => {
  const isDefault = (key: string): boolean => spaceKeyOf(homePath()) === key

  const stored = async (): Promise<Map<string, SpaceRecord>> =>
    new Map((await repository.list()).map((space) => [space.key, space]))

  const membersOf = async (key: string): Promise<SpaceMemberRecord[]> =>
    (await repository.listMembers()).filter(({ spaceKey }) => spaceKey === key)

  /** The principal with the rules of right now, which a change in the same request may have made. */
  const current = async (principal: Principal | null): Promise<Principal | null> => {
    if (!principal) return null
    const { spaces, restrictions } = await authz.policy()
    return { ...principal, policy: { ...principal.policy, spaces, restrictions } }
  }

  const roleIn = async (principal: Principal | null, key: string): Promise<SpaceRole | null> =>
    spaceRoleAt(principal, key, principal ? principal.policy : await authz.policy())

  const viewsOf = async (
    principal: Principal | null,
    includes: (space: SpaceRecord, role: SpaceRole | null, pages: number) => boolean,
  ): Promise<SpaceView[]> => {
    const now = await current(principal)
    const [spaces, accounts, pages] = await Promise.all([stored(), users.listUsers(), listPages().then((all) => access.visible(now, all))])
    const names = new Map(accounts.map(({ id, name }) => [id, name]))
    const pagesByKey = Map.groupBy(pages, ({ path }) => spaceKeyOf(path))
    const keys = new Set([...spaces.keys(), ...pagesByKey.keys()])

    const views = await Promise.all([...keys].map(async (key) => {
      const inSpace = pagesByKey.get(key) ?? []
      const space = spaces.get(key) ?? unconfigured(key, 0)
      const role = await roleIn(now, key)
      if (!includes(space, role, inSpace.length)) return null
      const { publicSharing, aiPolicy } = settingsOf(space)
      return {
        key,
        name: space.name,
        description: space.description,
        icon: space.icon,
        type: space.type === 'team' && isDefault(key) ? 'default' as const : space.type,
        access: space.type === 'personal' ? 'members' as const : space.access,
        state: space.state,
        owner: now && space.ownerId ? { id: space.ownerId, name: names.get(space.ownerId) ?? null } : null,
        role,
        publicSharing,
        aiPolicy,
        position: space.position,
        pages: inSpace.length,
        createdAt: spaces.has(key) ? space.createdAt : null,
        updatedAt: inSpace.reduce((latest, { updatedAt }) => Math.max(latest, updatedAt), space.updatedAt),
      }
    }))
    return views.flatMap((view) => view ?? []).sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key))
  }

  const viewOf = async (principal: Principal | null, key: string): Promise<SpaceView | undefined> =>
    (await viewsOf(principal, (space, role, pages) => space.key === key && (role !== null || pages > 0)))[0]

  const get = async (principal: Principal | null, key: string): Promise<Result<SpaceView, AppError>> => {
    const view = await viewOf(principal, key)
    return view ? ok(view) : err(missingSpace(key))
  }

  const exists = async (principal: Principal | null, key: string): Promise<boolean> =>
    (await stored()).has(key)
    || (await access.visible(principal, (await listPages()).filter(({ path }) => spaceKeyOf(path) === key))).length > 0

  const requireManage = async (principal: Principal | null, key: string): Promise<Result<Principal, AppError>> => {
    const now = await current(principal)
    if (!await exists(now, key)) return err(missingSpace(key))
    if (now && spaceRoleAt(now, key) === 'full') return ok(now)
    return err(await authz.hidesSpace(now, key) ? missingSpace(key) : forbidden())
  }

  /** People who can manage a space because its member list says so. */
  const loadAdmins = async (): Promise<(members: readonly SpaceMemberRecord[]) => Set<string>> => {
    const [accounts, memberships] = await Promise.all([users.listUsers(), users.listGroupMemberships()])
    const active = await authz.principalsForUsers(accounts.filter(isUserActive), memberships)
    return (members) => {
      const full = members.filter(({ role }) => role === 'full')
      return new Set(active
        .filter(({ id, groups: own }) => full.some(({ subjectType, subjectId }) =>
          subjectType === 'user' ? subjectId === id : Boolean(subjectId && own?.includes(subjectId))))
        .map(({ id }) => id))
    }
  }

  const configured = async (key: string): Promise<SpaceRecord> => {
    const existing = (await stored()).get(key)
    if (existing) return existing
    const space = unconfigured(key, Date.now())
    await repository.insert(space, [])
    return (await stored()).get(key) ?? space
  }

  interface Change {
    readonly changes?: SpaceChanges
    readonly members?: readonly SpaceMemberRecord[]
  }

  /** Change a space from its state of now, and start again when somebody else was faster. */
  const change = async (
    key: string,
    next: (space: SpaceRecord, members: readonly SpaceMemberRecord[]) => Promise<Result<Change, AppError>>,
  ): Promise<Result<true, AppError>> => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const space = await configured(key)
      const wanted = await next(space, await membersOf(key))
      if (!wanted.ok) return wanted
      const { changes = {}, members } = wanted.value
      if (!await repository.update(key, space.version, { ...changes, updatedAt: Date.now() }, members)) continue
      await authz.accessChanged(space.type === 'personal')
      return ok(true)
    }
    return err(changedMeanwhile)
  }

  const cleanName = (value: string): Result<string, AppError> => {
    const name = value.trim().slice(0, MAX_NAME_LENGTH)
    return name ? ok(name) : err(validationError('A space needs a name', 'name'))
  }

  const cleanAccess = (value: string): Result<SpaceAccess, AppError> =>
    isSpaceAccess(value) ? ok(value) : err(validationError('Unknown access mode', 'access'))

  const cleanAiPolicy = (value: string): Result<SpaceAiPolicy, AppError> =>
    isSpaceAiPolicy(value) ? ok(value) : err(validationError('Unknown AI policy', 'aiPolicy'))

  const accountOf = async (id: string): Promise<AdminUserRecord | undefined> =>
    (await users.listUsers()).find((user) => user.id === id)

  const memberRecord = (key: string, subjectType: SpaceSubjectType, subjectId: string | null, role: SpaceRole, addedBy: string | null): SpaceMemberRecord =>
    ({ spaceKey: key, subjectType, subjectId, role, addedBy, createdAt: Date.now() })

  const withFullMember = (members: readonly SpaceMemberRecord[], key: string, userId: string, addedBy: string | null): SpaceMemberRecord[] => {
    const added = memberRecord(key, 'user', userId, 'full', addedBy)
    return [...members.filter((member) => !isSameSubject(member, added)), added]
  }

  const cleanSubject = async ({ subjectType, subjectId }: SpaceMemberInput): Promise<Result<Pick<SpaceMemberRecord, 'subjectType' | 'subjectId'>, AppError>> => {
    if (!isSpaceSubjectType(subjectType)) return err(validationError('Unknown member type', 'subjectType'))
    if (subjectType === 'everyone') return ok({ subjectType, subjectId: null })
    return subjectId ? ok({ subjectType, subjectId }) : err(validationError('A member is required', 'subjectId'))
  }

  const membersView = async (key: string): Promise<SpaceMemberView[]> => {
    const [members, accounts, groupRows] = await Promise.all([membersOf(key), users.listUsers(), groups.listGroups()])
    return members.map(({ subjectType, subjectId, role }) => {
      const account = subjectType === 'user' ? accounts.find(({ id }) => id === subjectId) : undefined
      const group = subjectType === 'group' ? groupRows.find(({ key: groupKey }) => groupKey === subjectId) : undefined
      return {
        subjectType,
        subjectId,
        name: account?.name ?? group?.name ?? null,
        role,
        active: subjectType === 'everyone' || Boolean(group) || isUserActive(account),
      }
    })
  }

  /** Replace the members, unless that takes away the last person who can manage the space. */
  const changeMembers = async (
    principal: Principal | null,
    key: string,
    next: (members: readonly SpaceMemberRecord[], actor: Principal) => Result<SpaceMemberRecord[], AppError>,
  ): Promise<Result<SpaceMemberView[], AppError>> => {
    if (isPersonalSpaceKey(key) && (await get(principal, key)).ok) {
      return err(conflict('A personal space has no other members'))
    }
    const allowed = await requireManage(principal, key)
    if (!allowed.ok) return allowed
    const changed = await change(key, async (space, members) => {
      const wanted = next(members, allowed.value)
      if (!wanted.ok) return wanted
      const adminsOf = await loadAdmins()
      if (adminsOf(members).size > 0 && adminsOf(wanted.value).size === 0) {
        return err(conflict('A space needs at least one person with full access; give it to somebody else first'))
      }
      const ownerStays = wanted.value.some(({ subjectType, subjectId, role }) => subjectType === 'user' && subjectId === space.ownerId && role === 'full')
      return ok({ members: wanted.value, changes: ownerStays ? {} : { ownerId: null } })
    })
    return changed.ok ? ok(await membersView(key)) : changed
  }

  const isAbandoned = (space: SpaceRecord, accounts: readonly AdminUserRecord[]): boolean =>
    space.type === 'personal' && !isUserActive(accounts.find(({ id }) => id === space.personalOf))

  const actingForOwners = async (principal: Principal, keys: readonly string[]): Promise<Principal> => {
    const rules = new Map((await authz.policy()).spaces)
    for (const key of keys) rules.set(key, { type: 'personal', access: 'members', state: 'active', ownerId: principal.id, members: [] })
    return { ...principal, policy: { ...principal.policy, spaces: rules } }
  }

  const found = async (key: string): Promise<{ space: SpaceRecord; view: FoundSpace } | undefined> => {
    const space = (await stored()).get(key)
    if (!space) return undefined
    const members = (await membersOf(key)).map(({ subjectType, subjectId, role }) => ({ subjectType, subjectId, role }))
    const isClosed = space.type === 'team' && space.access === 'members' && space.state === 'active' && !settingsOf(space).publicSharing
    return { space, view: { version: space.version, createdAt: space.createdAt, isClosed, members } }
  }

  const imports: SpaceImports = {
    async look(key) {
      const closable = key !== '' && !RESERVED_KEYS.includes(key) && !isPersonalSpaceKey(key) && !isDefault(key)
      const existing = await found(key)
      return { closable, ...(existing ? { space: existing.view } : {}) }
    },
    async create(key, createdAt, createdBy, members, name) {
      const space: SpaceRecord = {
        ...unconfigured(key, createdAt),
        name: name?.trim().slice(0, MAX_NAME_LENGTH) || key,
        access: 'members',
        settings: JSON.stringify({ ...DEFAULT_SPACE_SETTINGS, publicSharing: false }),
        createdBy,
      }
      const records = members.map(({ subjectType, subjectId, role }) => memberRecord(key, subjectType, subjectId, role, createdBy))
      if (!await repository.insert(space, records)) return false
      await authz.accessChanged()
      return true
    },
    async setMembers(key, version, members, by) {
      const records = members.map(({ subjectType, subjectId, role }) => memberRecord(key, subjectType, subjectId, role, by))
      if (!await repository.update(key, version, { updatedAt: Date.now() }, records)) return false
      await authz.accessChanged()
      return true
    },
    async remove(key, version) {
      if ((await stored()).get(key)?.version !== version) return false
      await repository.remove(key)
      await authz.accessChanged()
      return true
    },
  }

  return {
    imports,

    async list(principal, states = ['active', 'archived']) {
      return viewsOf(principal, (space, role, pages) =>
        states.includes(space.state) && (role !== null || pages > 0) && (space.state !== 'deleted' || role === 'full'))
    },

    get,

    async create(principal, input) {
      const name = cleanName(input.name)
      if (!name.ok) return name
      const key = slugifySegment(input.key?.trim() || name.value).slice(0, MAX_KEY_LENGTH)
      if (!key) return err(validationError('A space needs a key of letters or numbers', 'key'))
      const reader = await current(principal)
      // The question is about a space, so the answer is not the one for a restricted page.
      if (!principal || !can(reader, 'page:create', { path: key })) return err(forbidden())
      if (RESERVED_KEYS.includes(key)) return err(validationError('This key is reserved', 'key'))
      const wantedAccess = cleanAccess(input.access ?? 'site')
      if (!wantedAccess.ok) return wantedAccess
      const aiPolicy = cleanAiPolicy(input.aiPolicy ?? DEFAULT_SPACE_SETTINGS.aiPolicy)
      if (!aiPolicy.ok) return aiPolicy
      const taken = conflict(`The key "${key}" is already in use`)
      const spaces = await stored()
      if (spaces.has(key) || (await listPages()).some(({ path }) => spaceKeyOf(path) === key)) return err(taken)

      const now = Date.now()
      const creator = isUserActive(await accountOf(principal.id)) ? principal.id : null
      const lastPosition = Math.max(0, ...[...spaces.values()].map(({ position }) => position))
      const space: SpaceRecord = {
        ...unconfigured(key, now),
        name: name.value,
        description: input.description?.trim().slice(0, MAX_DESCRIPTION_LENGTH) ?? '',
        icon: input.icon?.trim().slice(0, MAX_ICON_LENGTH) ?? '',
        access: wantedAccess.value,
        ownerId: creator,
        settings: JSON.stringify({ publicSharing: input.publicSharing ?? wantedAccess.value === 'site', aiPolicy: aiPolicy.value }),
        position: lastPosition && lastPosition + 1,
        createdBy: principal.id,
      }
      const members = creator ? withFullMember([], key, creator, creator) : []
      if (!await repository.insert(space, members)) return err(taken)
      await authz.accessChanged()
      return get(principal, key)
    },

    async openPersonal(principal, name) {
      const account = principal ? await accountOf(principal.id) : undefined
      if (!principal || !isUserActive(account)) return err(forbidden())
      const own = async () => (await repository.list()).find(({ personalOf }) => personalOf === principal.id)
      const existing = await own()
      if (!existing) {
        if (!personalSpaces()) return err(forbidden('Personal spaces are turned off on this site'))
        const allowed = requirePermission(principal, 'page:create')
        if (!allowed.ok) return allowed
        const now = Date.now()
        const key = personalSpaceKey(crypto.getRandomValues(new Uint8Array(8)))
        await repository.insert({
          ...unconfigured(key, now),
          name: name?.trim().slice(0, MAX_NAME_LENGTH) || 'Personal space',
          type: 'personal',
          access: 'members',
          ownerId: principal.id,
          personalOf: principal.id,
          settings: JSON.stringify(PERSONAL_SPACE_SETTINGS),
          createdBy: principal.id,
        }, [])
        await authz.accessChanged(true)
      }
      const space = existing ?? await own()
      if (!space) return err(changedMeanwhile)
      const view = await get(principal, space.key)
      return view.ok ? ok({ space: view.value, created: !existing }) : view
    },

    async update(principal, key, input) {
      const allowed = await requireManage(principal, key)
      if (!allowed.ok) return allowed
      const name = input.name === undefined ? null : cleanName(input.name)
      if (name && !name.ok) return name
      const wantedAccess = input.access === undefined ? null : cleanAccess(input.access)
      if (wantedAccess && !wantedAccess.ok) return wantedAccess
      const aiPolicy = input.aiPolicy === undefined ? null : cleanAiPolicy(input.aiPolicy)
      if (aiPolicy && !aiPolicy.ok) return aiPolicy
      if (isPersonalSpaceKey(key) && (wantedAccess || aiPolicy || input.ownerId !== undefined || input.publicSharing !== undefined)) {
        return err(conflict('A personal space always stays private to its owner'))
      }
      if (wantedAccess?.value === 'members' && isDefault(key)) {
        return err(conflict('The space of the home page has to stay open to the site'))
      }
      if (input.ownerId && !isUserActive(await accountOf(input.ownerId))) return err(validationError('User not found', 'ownerId'))

      const changed = await change(key, async (space, members) => {
        // Whoever closes a space does not expect public links to stay open, so that takes a decision of its own.
        const closes = wantedAccess?.value === 'members' && space.access !== 'members'
        const publicSharing = input.publicSharing ?? (closes ? false : undefined)
        const settings = {
          ...settingsOf(space),
          ...(aiPolicy ? { aiPolicy: aiPolicy.value } : {}),
          ...(publicSharing === undefined ? {} : { publicSharing }),
        }
        const withOwner = input.ownerId ? withFullMember(members, key, input.ownerId, allowed.value.id) : members
        // Whoever closes a space stays in it, unless somebody else can already manage it.
        const needsAdmin = wantedAccess?.value === 'members' && (await loadAdmins())(withOwner).size === 0
        const everyone = needsAdmin && isUserActive(await accountOf(allowed.value.id))
          ? withFullMember(withOwner, key, allowed.value.id, allowed.value.id)
          : withOwner
        return ok({
          changes: {
            ...(name ? { name: name.value } : {}),
            ...(input.description === undefined ? {} : { description: input.description.trim().slice(0, MAX_DESCRIPTION_LENGTH) }),
            ...(input.icon === undefined ? {} : { icon: input.icon.trim().slice(0, MAX_ICON_LENGTH) }),
            ...(wantedAccess ? { access: wantedAccess.value } : {}),
            ...(input.ownerId === undefined ? {} : { ownerId: input.ownerId }),
            settings: JSON.stringify(space.type === 'personal' ? PERSONAL_SPACE_SETTINGS : settings),
          },
          ...(everyone === members ? {} : { members: everyone }),
        })
      })
      return changed.ok ? get(principal, key) : changed
    },

    async setState(principal, key, state) {
      const allowed = await requireManage(principal, key)
      if (!allowed.ok) return allowed
      if (state !== 'active' && isDefault(key)) {
        return err(conflict('The space of the home page cannot be archived or deleted'))
      }
      const changed = await change(key, async () => ok({ changes: { state } }))
      return changed.ok ? get(principal, key) : changed
    },

    async requirePurge(principal, key) {
      const allowed = await requireManage(principal, key)
      if (!allowed.ok) return allowed
      if (!isPersonalSpaceKey(key) && !can(allowed.value, 'admin:access')) return err(forbidden())
      const space = (await stored()).get(key)
      return space?.state === 'deleted' ? ok(space) : err(conflict('Delete the space before you remove it for good'))
    },

    async forget(key) {
      await repository.remove(key)
      await authz.accessChanged(isPersonalSpaceKey(key))
    },

    async setOrder(principal, keys) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const known = (await this.list(principal)).filter(({ type }) => type !== 'personal')
      const wanted = [...new Set(keys)]
      const unknown = wanted.find((key) => !known.some((space) => space.key === key))
      if (unknown !== undefined) return err(missingSpace(unknown))
      const others = known.filter(({ key, createdAt }) => createdAt !== null && !wanted.includes(key)).map(({ key }) => key)
      const ordered = [...wanted, ...others]
      for (const [index, key] of ordered.entries()) {
        const changed = await change(key, async () => ok({ changes: { position: index + 1 } }))
        if (!changed.ok) return changed
      }
      return ok(await this.list(principal))
    },

    async members(principal, key) {
      const allowed = await requireManage(principal, key)
      return allowed.ok ? ok(await membersView(key)) : allowed
    },

    async candidates(principal, key) {
      const allowed = await requireManage(principal, key)
      if (!allowed.ok) return allowed
      const [members, accounts, groupRows] = await Promise.all([membersOf(key), users.listUsers(), groups.listGroups()])
      const subjects: SpaceSubjectView[] = [
        ...groupRows.filter((group) => group.key !== GUEST_GROUP)
          .map((group) => ({ subjectType: 'group' as const, subjectId: group.key, name: group.name })),
        ...accounts.filter(isUserActive).map(({ id, name }) => ({ subjectType: 'user' as const, subjectId: id, name })),
      ]
      return ok(isPersonalSpaceKey(key) ? [] : subjects.filter((subject) => !members.some((member) => isSameSubject(member, subject))))
    },

    async setMember(principal, key, member, role) {
      if (!isSpaceRole(role)) return err(validationError('Unknown role', 'role'))
      const subject = await cleanSubject(member)
      if (!subject.ok) return subject
      const { subjectType, subjectId } = subject.value
      if (subjectType === 'everyone' && role === 'full') {
        return err(validationError('Everyone can edit at most, not manage the space', 'role'))
      }
      if (subjectType === 'user' && !isUserActive(await accountOf(subjectId ?? ''))) return err(validationError('User not found', 'subjectId'))
      if (subjectType === 'group' && (subjectId === GUEST_GROUP || !(await groups.listGroups()).some((group) => group.key === subjectId))) {
        return err(validationError('Group not found', 'subjectId'))
      }
      return changeMembers(principal, key, (members, actor) => {
        const existing = members.find((entry) => isSameSubject(entry, subject.value))
        return ok(existing
          ? members.map((entry) => entry === existing ? { ...entry, role } : entry)
          : [...members, memberRecord(key, subjectType, subjectId, role, actor.id)])
      })
    },

    async removeMember(principal, key, member) {
      const subject = await cleanSubject(member)
      if (!subject.ok) return subject
      return changeMembers(principal, key, (members) => {
        const left = members.filter((entry) => !isSameSubject(entry, subject.value))
        return left.length < members.length ? ok(left) : err(notFound('Not a member of this space'))
      })
    },

    async replaceMissingAdmins() {
      const adminsOf = await loadAdmins()
      const replaced: string[] = []
      const members = Map.groupBy(await repository.listMembers(), ({ spaceKey }) => spaceKey)
      for (const { key, type, access: mode } of await repository.list()) {
        const own = members.get(key) ?? []
        const needsAdmin = type === 'team' && (mode === 'members' || own.some(({ role }) => role === 'full'))
        if (!needsAdmin || adminsOf(own).size > 0) continue
        const changed = await change(key, async (_space, now) => ok({
          members: [
            ...now.filter(({ subjectType, subjectId }) => !(subjectType === 'group' && subjectId === ADMIN_GROUP)),
            memberRecord(key, 'group', ADMIN_GROUP, 'full', null),
          ],
        }))
        if (changed.ok) replaced.push(key)
      }
      return replaced
    },

    async settingsAt(path) {
      const key = spaceKeyOf(normalizePath(path))
      return isPersonalSpaceKey(key) ? PERSONAL_SPACE_SETTINGS : settingsOf((await stored()).get(key))
    },

    async isClosed(key) {
      return isPersonalSpaceKey(key) || (await stored()).get(key)?.access === 'members'
    },

    async allowsSharing(path) {
      const key = spaceKeyOf(normalizePath(path))
      const space = (await stored()).get(key)
      return !isPersonalSpaceKey(key) && space?.state !== 'deleted' && settingsOf(space).publicSharing
    },

    async abandoned(principal) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const [spaces, accounts, pages] = await Promise.all([repository.list(), users.listUsers(), listPages()])
      return ok(spaces.filter((space) => isAbandoned(space, accounts)).map((space) => {
        const ownerId = space.personalOf ?? ''
        const inSpace = pages.filter(({ path }) => spaceKeyOf(path) === space.key)
        return {
          key: space.key,
          owner: { id: ownerId, name: accounts.find(({ id }) => id === ownerId)?.name ?? null },
          pages: inSpace.length,
          updatedAt: inSpace.reduce((latest, { updatedAt }) => Math.max(latest, updatedAt), space.updatedAt),
        }
      }))
    },

    async asOwnerOf(principal, key) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const [space, accounts] = [(await stored()).get(key), await users.listUsers()]
      if (!principal || !space || !isAbandoned(space, accounts)) return err(missingSpace(key))
      return ok(await actingForOwners(principal, [key]))
    },

    asRestorer: actingForOwners,

    async restoreState(key, state) {
      await change(key, async () => ok({ changes: { state } }))
    },

    async ownerOf(key) {
      return (await stored()).get(key)?.personalOf ?? null
    },

    async backup({ personal }, keys) {
      const members = Map.groupBy(await repository.listMembers(), ({ spaceKey }) => spaceKey)
      return (await repository.list())
        .filter((space) => (personal || space.type !== 'personal') && (!keys || keys.includes(space.key)))
        .map((space) => ({
          key: space.key,
          name: space.name,
          description: space.description,
          icon: space.icon,
          type: space.type,
          access: space.access,
          state: space.state,
          ownerId: space.ownerId,
          settings: settingsOf(space),
          position: space.position,
          members: (members.get(space.key) ?? []).map(({ subjectType, subjectId, role }) => ({ subjectType, subjectId, role })),
        }))
    },

    async restoreBackup(backup) {
      const isPersonal = backup.type === 'personal'
      const [accounts, groupRows, spaces] = await Promise.all([users.listUsers(), groups.listGroups(), repository.list()])
      const isKnown = ({ subjectType, subjectId }: Pick<SpaceMemberRecord, 'subjectType' | 'subjectId'>): boolean =>
        subjectType === 'everyone'
        || (subjectType === 'user' ? accounts.some(({ id }) => id === subjectId) : groupRows.some(({ key }) => key === subjectId))
      const ownerId = accounts.some(({ id }) => id === backup.ownerId) ? backup.ownerId : null
      const isInUse = isPersonal && spaces.some(({ personalOf, key }) => personalOf === ownerId || key === backup.key)
      if (isPersonal !== isPersonalSpaceKey(backup.key) || (isPersonal && (!ownerId || isInUse))) return { restored: false, skippedMembers: [] }

      const members = backup.members.filter(isKnown)
        .map(({ subjectType, subjectId, role }) => memberRecord(backup.key, subjectType, subjectId, role, null))
      const { name, description, icon, access: storedAccess, position } = backup
      const changes = { name, description, icon, access: storedAccess, state: 'active' as const, position, ownerId, settings: JSON.stringify(backup.settings) }
      const isNew = await repository.insert({
        ...unconfigured(backup.key, Date.now()), ...changes, type: backup.type, personalOf: isPersonal ? ownerId : null,
      }, members)
      if (isNew) await authz.accessChanged(isPersonal)
      else await change(backup.key, async () => ok({ changes, members }))
      return { restored: true, skippedMembers: backup.members.filter((member) => !isKnown(member)).map(({ subjectId }) => subjectId ?? '') }
    },
  }
}
