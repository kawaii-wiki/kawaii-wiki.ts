import {
  type Action,
  type AppError,
  type PageRuleMatcher,
  type PermissionEffect,
  type PermissionGrant,
  type PermissionPolicy,
  type PermissionSubjectType,
  type Principal,
  type Result,
  type Role,
  type SpaceRules,
  can,
  denies,
  conflict,
  err,
  isHidden,
  isHiddenBySpace,
  normalizePath,
  ok,
  parseRestrictionMembers,
  requirePermission,
  restrictionMapOf,
  validationError,
} from '@kawaii-wiki/core'
import {
  DuplicateAuthzGroupError,
  type AuthzGroupRecord,
  type AuthzRepository,
  type PageRuleRecord,
  type PermissionGrantRecord,
} from '../repositories/authz.ts'
import type { PageRestrictionRepository } from '../repositories/page-restrictions.ts'
import type { SpaceMemberRecord, SpaceRecord, SpaceRepository } from '../repositories/spaces.ts'
import type { UserRecord } from '../repositories/users.ts'

export interface AuthzGroupView {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly description: string
  readonly members: number
  readonly createdAt: number
}

export interface CreateGroupInput {
  readonly key: string
  readonly name: string
  readonly description?: string
}

export interface UpsertPageRuleInput {
  readonly subjectType: PermissionSubjectType
  readonly subjectId?: string | null
  readonly action: Action
  readonly effect: PermissionEffect
  readonly matcher: PageRuleMatcher
  readonly pattern: string
}

export interface AuthzService {
  ensureDefaults(): Promise<void>
  principalForUser(user: UserRecord): Promise<Principal>
  /** The same for many users at once, with their group memberships at hand. */
  principalsForUsers(
    users: ReadonlyArray<Pick<UserRecord, 'id' | 'role'>>,
    memberships: ReadonlyArray<{ readonly userId: string; readonly key: string }>,
  ): Promise<Principal[]>
  principalForApiKey(apiKeyId: string, role: Role): Promise<Principal>
  /** For work that the server does itself. It obeys the state of the spaces, but no page rules. */
  systemPrincipal(id: string): Promise<Principal>
  /** The same person or key with the rules, groups and spaces as they are now. */
  renewed(principal: Principal, user: UserRecord | null): Promise<Principal>
  /** The rules as they are now, for a decision about anonymous readers. */
  policy(): Promise<PermissionPolicy>
  canAnonymous(action: Action, path?: string): Promise<boolean>
  /** Whether the reader must not learn about anything at this path, see `isHidden` in core. */
  hides(principal: Principal | null, path: string): Promise<boolean>
  /** The same for questions about a space or a folder in it, where restrictions on pages say nothing. */
  hidesSpace(principal: Principal | null, path: string): Promise<boolean>
  /**
   * Call after a change to somebody's access that this service did not make
   * itself. A quiet one is not announced to anybody.
   */
  accessChanged(quiet?: boolean): Promise<void>
  /** Told about every change that this process makes to somebody's access. */
  onAccessChange(listener: () => void): void
  /** Quiet, because most often the account is new. */
  /** Whether a rule or grant for visitors takes this away, whatever visitors may do otherwise. */
  deniesAnonymous(action: Action, path?: string): Promise<boolean>
  syncRoleGroup(userId: string, role: Role): Promise<void>
  listGroups(principal: Principal | null): Promise<Result<AuthzGroupView[], AppError>>
  createGroup(principal: Principal | null, input: CreateGroupInput): Promise<Result<AuthzGroupView, AppError>>
  addUserToGroup(principal: Principal | null, userId: string, groupKey: string): Promise<Result<{ userId: string; groupKey: string }, AppError>>
  removeUserFromGroup(principal: Principal | null, userId: string, groupKey: string): Promise<Result<{ userId: string; groupKey: string }, AppError>>
  listPageRules(principal: Principal | null): Promise<Result<PageRuleRecord[], AppError>>
  createPageRule(principal: Principal | null, input: UpsertPageRuleInput): Promise<Result<PageRuleRecord, AppError>>
  deletePageRule(principal: Principal | null, id: string): Promise<Result<{ id: string }, AppError>>
}

const ROLE_GROUPS: Record<Role, string> = {
  admin: 'admins',
  editor: 'editors',
  viewer: 'viewers',
}

const DEFAULT_GROUPS: Array<{ key: string; name: string; description: string }> = [
  { key: 'admins', name: 'Admins', description: 'Full site administration and content access.' },
  { key: 'editors', name: 'Editors', description: 'Create, update, move, and delete wiki content.' },
  { key: 'viewers', name: 'Viewers', description: 'Read wiki content.' },
  { key: 'guests', name: 'Guests', description: 'Anonymous public access.' },
]

const DEFAULT_ACTIONS: Record<'viewers' | 'editors' | 'admins' | 'guests', readonly Action[]> = {
  guests: ['page:read', 'asset:read', 'search:read'],
  viewers: ['page:read', 'asset:read', 'comment:read', 'comment:write', 'search:read'],
  editors: [
    'page:read',
    'page:create',
    'page:update',
    'page:write',
    'page:delete',
    'page:move',
    'page:review',
    'asset:read',
    'asset:write',
    'asset:delete',
    'comment:read',
    'comment:write',
    'search:read',
  ],
  admins: [
    'page:read',
    'page:create',
    'page:update',
    'page:write',
    'page:delete',
    'page:move',
    'page:review',
    'asset:read',
    'asset:write',
    'asset:delete',
    'comment:read',
    'comment:write',
    'search:read',
    'git:sync',
    'automation:manage',
    'admin:access',
  ],
}

const ACTIONS = new Set<Action>(Object.values(DEFAULT_ACTIONS).flat())
const EFFECTS = new Set<PermissionEffect>(['allow', 'deny'])
const SUBJECT_TYPES = new Set<PermissionSubjectType>(['user', 'group', 'anonymous'])
const MATCHERS = new Set<PageRuleMatcher>(['exact', 'prefix', 'suffix', 'regex'])

const isAction = (value: string): value is Action => ACTIONS.has(value as Action)
const isEffect = (value: string): value is PermissionEffect => EFFECTS.has(value as PermissionEffect)
const isSubjectType = (value: string): value is PermissionSubjectType => SUBJECT_TYPES.has(value as PermissionSubjectType)
const isMatcher = (value: string): value is PageRuleMatcher => MATCHERS.has(value as PageRuleMatcher)
const cleanKey = (value: string): string => normalizePath(value).replace(/\//g, '-').slice(0, 80)

const toGrant = (row: PermissionGrantRecord): PermissionGrant | null =>
  isSubjectType(row.subjectType) && isAction(row.action) && isEffect(row.effect)
    ? {
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        action: row.action,
        effect: row.effect,
      }
    : null

const toPolicyRule = (row: PageRuleRecord) =>
  isSubjectType(row.subjectType) && isAction(row.action) && isEffect(row.effect) && isMatcher(row.matcher)
    ? {
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        action: row.action,
        effect: row.effect,
        matcher: row.matcher,
        pattern: row.pattern,
      }
    : null

/** What decisions about access need of the stored spaces. */
export const spaceRulesOf = (
  spaces: readonly SpaceRecord[],
  members: readonly SpaceMemberRecord[],
): ReadonlyMap<string, SpaceRules> => {
  const membersByKey = Map.groupBy(members, ({ spaceKey }) => spaceKey)
  return new Map(spaces.map(({ key, type, access, state, ownerId, personalOf }) => [
    key,
    { type, access, state, ownerId: type === 'personal' ? personalOf : ownerId, members: membersByKey.get(key) ?? [] },
  ]))
}

export type AccessSpaces = Pick<SpaceRepository, 'list' | 'listMembers' | 'accessRevision' | 'touchAccess'>

export const createAuthzService = (
  repository: AuthzRepository,
  spaces: AccessSpaces,
  restrictions: Pick<PageRestrictionRepository, 'list'>,
): AuthzService => {
  let defaultsReady: Promise<void> | null = null
  let loaded: { readonly revision: string | null; readonly policy: Promise<PermissionPolicy> } | null = null
  let revisionLoading: Promise<string | null> | null = null
  const listeners: Array<() => void> = []

  const ensureDefaults = (): Promise<void> => {
    if (defaultsReady) return defaultsReady
    const now = Date.now()
    const defaultGroups: AuthzGroupRecord[] = DEFAULT_GROUPS.map((group) => ({
      id: crypto.randomUUID(),
      ...group,
      createdAt: now,
    }))
    const defaultGrants: PermissionGrantRecord[] = []
    for (const [groupKey, actions] of Object.entries(DEFAULT_ACTIONS) as Array<[keyof typeof DEFAULT_ACTIONS, readonly Action[]]>) {
      for (const action of actions) {
        defaultGrants.push({
          id: crypto.randomUUID(),
          subjectType: groupKey === 'guests' ? 'anonymous' : 'group',
          subjectId: groupKey === 'guests' ? null : groupKey,
          action,
          effect: 'allow',
          createdAt: now,
        })
      }
    }
    defaultsReady = repository.ensureDefaults(defaultGroups, defaultGrants).catch((error) => {
      defaultsReady = null
      throw error
    })
    return defaultsReady
  }

  const loadPolicy = async (): Promise<PermissionPolicy> => {
    const [grantRows, ruleRows, spaceRows, memberRows, restrictionRows] = await Promise.all([
      repository.listPermissionGrants(),
      repository.listPageRules(),
      spaces.list(),
      spaces.listMembers(),
      restrictions.list(),
    ])
    return {
      grants: grantRows.flatMap((row) => toGrant(row) ?? []),
      pageRules: ruleRows.flatMap((row) => toPolicyRule(row) ?? []),
      spaces: spaceRulesOf(spaceRows, memberRows),
      restrictions: restrictionMapOf(restrictionRows.map(({ path, scope, members }) =>
        ({ path, scope, members: parseRestrictionMembers(members) }))),
    }
  }

  /** Another process may have changed the rules, so ask each time, but only once for questions that come together. */
  const accessRevision = (): Promise<string | null> => {
    if (revisionLoading) return revisionLoading
    const loading = spaces.accessRevision().finally(() => { if (revisionLoading === loading) revisionLoading = null })
    revisionLoading = loading
    return loading
  }

  const policy = async (): Promise<PermissionPolicy> => {
    const revision = await accessRevision()
    if (loaded?.revision === revision) return loaded.policy
    const loading = { revision, policy: loadPolicy() }
    loaded = loading
    loading.policy.catch(() => { if (loaded === loading) loaded = null })
    return loading.policy
  }

  const accessChanged = async (quiet = false): Promise<void> => {
    await spaces.touchAccess()
    revisionLoading = null
    if (!quiet) for (const listener of listeners) listener()
  }

  const principalOf = (
    user: Pick<UserRecord, 'id' | 'role'>,
    groups: readonly string[],
    shared: PermissionPolicy,
  ): Principal => ({
    id: user.id,
    role: user.role,
    groups: [...new Set([ROLE_GROUPS[user.role], ...groups])],
    policy: shared,
  })

  return {
    ensureDefaults,

    async principalForUser(user) {
      await ensureDefaults()
      return principalOf(user, await repository.groupsForUser(user.id), await policy())
    },

    async principalsForUsers(users, memberships) {
      await ensureDefaults()
      const shared = await policy()
      const groups = Map.groupBy(memberships, ({ userId }) => userId)
      return users.map((user) => principalOf(user, (groups.get(user.id) ?? []).map(({ key }) => key), shared))
    },

    async principalForApiKey(apiKeyId, role) {
      await ensureDefaults()
      return {
        id: `api-key:${apiKeyId}`,
        role,
        groups: [ROLE_GROUPS[role]],
        policy: await policy(),
      }
    },

    async systemPrincipal(id) {
      const { spaces: rules, restrictions: held } = await policy()
      return { id, role: 'admin', policy: { spaces: rules, restrictions: held } }
    },

    async renewed(principal, user) {
      const fresh = user
        ? principalOf(user, await repository.groupsForUser(user.id), await policy())
        : { ...principal, policy: await policy() }
      return principal.limitedTo ? { ...fresh, limitedTo: principal.limitedTo } : fresh
    },

    async policy() {
      await ensureDefaults()
      return policy()
    },

    accessChanged,

    onAccessChange(listener) {
      listeners.push(listener)
    },

    async hides(principal, path) {
      return isHidden(principal, path, principal ? principal.policy : await policy())
    },

    async hidesSpace(principal, path) {
      return isHiddenBySpace(principal, path, principal ? principal.policy : await policy())
    },

    async canAnonymous(action, path) {
      await ensureDefaults()
      return can(null, action, { path }, await policy())
    },

    async deniesAnonymous(action, path) {
      await ensureDefaults()
      return denies(null, action, { path }, await policy())
    },

    async syncRoleGroup(userId, role) {
      await ensureDefaults()
      await repository.syncRoleGroup(userId, ROLE_GROUPS[role], Object.values(ROLE_GROUPS), Date.now())
      await accessChanged(true)
    },

    async listGroups(principal) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      await ensureDefaults()
      return ok(await repository.listGroups())
    },

    async createGroup(principal, input) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const key = cleanKey(input.key)
      if (!key) return err(validationError('Group key is required', 'key'))
      if (await repository.findGroup(key)) return err(conflict('Group already exists'))
      const group: AuthzGroupRecord = {
        id: crypto.randomUUID(),
        key,
        name: input.name.trim() || key,
        description: input.description?.trim() ?? '',
        createdAt: Date.now(),
      }
      try {
        await repository.insertGroup(group)
      } catch (error) {
        if (error instanceof DuplicateAuthzGroupError) return err(conflict('Group already exists'))
        throw error
      }
      return ok({ ...group, members: 0 })
    },

    async addUserToGroup(principal, userId, groupKey) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      await ensureDefaults()
      const key = await repository.addUserToGroup(userId, cleanKey(groupKey), Date.now())
      if (!key) return err(validationError('Group not found', 'groupKey'))
      await accessChanged()
      return ok({ userId, groupKey: key })
    },

    async removeUserFromGroup(principal, userId, groupKey) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      const key = await repository.removeUserFromGroup(userId, cleanKey(groupKey))
      if (!key) return err(validationError('Group not found', 'groupKey'))
      await accessChanged()
      return ok({ userId, groupKey: key })
    },

    async listPageRules(principal) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      return ok(await repository.listPageRules())
    },

    async createPageRule(principal, input) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      if (!ACTIONS.has(input.action)) return err(validationError('Unknown action', 'action'))
      if (!EFFECTS.has(input.effect)) return err(validationError('Unknown effect', 'effect'))
      if (!SUBJECT_TYPES.has(input.subjectType)) return err(validationError('Unknown subject type', 'subjectType'))
      if (!MATCHERS.has(input.matcher)) return err(validationError('Unknown matcher', 'matcher'))
      const pattern = input.matcher === 'regex' ? input.pattern.trim() : normalizePath(input.pattern)
      if (!pattern) return err(validationError('Rule pattern is required', 'pattern'))
      const rule: PageRuleRecord = {
        id: crypto.randomUUID(),
        subjectType: input.subjectType,
        subjectId: input.subjectType === 'anonymous' ? null : input.subjectId?.trim() || null,
        action: input.action,
        effect: input.effect,
        matcher: input.matcher,
        pattern,
        createdAt: Date.now(),
      }
      await repository.insertPageRule(rule)
      await accessChanged()
      return ok(rule)
    },

    async deletePageRule(principal, id) {
      const allowed = requirePermission(principal, 'admin:access')
      if (!allowed.ok) return allowed
      await repository.deletePageRule(id)
      await accessChanged()
      return ok({ id })
    },
  }
}
