/**
 * Authorization — a single pure function and a small role→action matrix.
 *
 * Wiki.js scatters `WIKI.auth.checkAccess(...)` calls across resolvers and
 * models. Here every decision flows through `can()`, so the policy is one
 * readable, testable table.
 */
import { forbidden, notFound, type AppError } from './errors.ts'
import { lowestSpaceRole, restrictionsAt, type RestrictionMap, type RestrictionScope } from './restrictions.ts'
import { err, ok, type Result } from './result.ts'
import {
  UNCONFIGURED_SPACE,
  UNKNOWN_PERSONAL_SPACE,
  highestSpaceRole,
  isPersonalSpaceKey,
  spaceKeyOf,
  type SpaceMember,
  type SpaceRole,
  type SpaceRules,
} from './spaces.ts'

export type Role = 'admin' | 'editor' | 'viewer'

export type Action =
  | 'page:read'
  | 'page:create'
  | 'page:update'
  | 'page:write'
  | 'page:delete'
  | 'page:move'
  | 'page:review'
  | 'asset:read'
  | 'asset:write'
  | 'asset:delete'
  | 'comment:read'
  | 'comment:write'
  | 'search:read'
  | 'space:manage'
  | 'git:sync'
  | 'automation:manage'
  | 'admin:access'

export type PermissionEffect = 'allow' | 'deny'
export type PermissionSubjectType = 'user' | 'group' | 'anonymous'
export type PageRuleMatcher = 'exact' | 'prefix' | 'suffix' | 'regex'

export interface PermissionGrant {
  readonly subjectType: PermissionSubjectType
  readonly subjectId: string | null
  readonly action: Action
  readonly effect: PermissionEffect
}

export interface PageRule {
  readonly subjectType: PermissionSubjectType
  readonly subjectId: string | null
  readonly action: Action
  readonly effect: PermissionEffect
  readonly matcher: PageRuleMatcher
  readonly pattern: string
}

export interface PermissionPolicy {
  readonly grants?: readonly PermissionGrant[]
  readonly pageRules?: readonly PageRule[]
  /** The configured spaces by key. */
  readonly spaces?: ReadonlyMap<string, SpaceRules>
  /** The restrictions on pages and trees of pages. */
  readonly restrictions?: RestrictionMap
}

export interface PermissionResource {
  readonly path?: string
  /**
   * Decide as if the space were not archived. An archived space keeps its
   * drafts and its trash, and those who could work on them still see them.
   */
  readonly asActive?: boolean
}

/** `null` principal = anonymous/unauthenticated request. */
export interface Principal {
  readonly id: string
  readonly role: Role
  readonly groups?: readonly string[]
  readonly policy?: PermissionPolicy
  /** When set, the only actions possible, whatever the role, grants and rules allow. */
  readonly limitedTo?: readonly Action[]
}

const MATRIX: Record<Role, ReadonlySet<Action>> = {
  viewer: new Set<Action>(['page:read', 'asset:read', 'comment:read', 'comment:write', 'search:read']),
  editor: new Set<Action>([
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
  ]),
  admin: new Set<Action>([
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
    'space:manage',
    'git:sync',
    'automation:manage',
    'admin:access',
  ]),
}

const SPACE_MATRIX: Record<SpaceRole, ReadonlySet<Action>> = {
  viewer: MATRIX.viewer,
  editor: MATRIX.editor,
  full: new Set<Action>([...MATRIX.editor, 'space:manage']),
}

/** What remains possible in a space that is not active, whatever the role. */
const STATE_MATRIX: Record<Exclude<SpaceRules['state'], 'active'>, ReadonlySet<Action>> = {
  archived: new Set<Action>(['page:read', 'asset:read', 'comment:read', 'search:read', 'space:manage']),
  deleted: new Set<Action>(['space:manage']),
}

const equivalentActions = (action: Action): readonly Action[] =>
  action === 'page:write'
    ? ['page:write', 'page:create', 'page:update', 'page:move']
    : action === 'page:create' || action === 'page:update' || action === 'page:move'
      ? [action, 'page:write']
      : [action]

const subjectMatches = (
  principal: Principal | null,
  subjectType: PermissionSubjectType,
  subjectId: string | null,
): boolean => {
  if (principal === null) return subjectType === 'anonymous'
  if (subjectType === 'user') return subjectId === principal.id
  if (subjectType === 'group') return Boolean(subjectId && principal.groups?.includes(subjectId))
  return false
}

const grantDecision = (
  principal: Principal | null,
  action: Action,
  policy: PermissionPolicy | undefined,
): PermissionEffect | null => {
  const actions = equivalentActions(action)
  let allowed = false
  for (const grant of policy?.grants ?? []) {
    if (!actions.includes(grant.action)) continue
    if (!subjectMatches(principal, grant.subjectType, grant.subjectId)) continue
    if (grant.effect === 'deny') return 'deny'
    allowed = true
  }
  return allowed ? 'allow' : null
}

const regexMatches = (pattern: string, path: string): boolean => {
  try {
    return new RegExp(pattern).test(path)
  } catch {
    return false
  }
}

const ruleSpecificity = (rule: PageRule, path: string): number | null => {
  switch (rule.matcher) {
    case 'exact':
      return rule.pattern === path ? 10_000 + rule.pattern.length : null
    case 'prefix':
      return path === rule.pattern || path.startsWith(`${rule.pattern.replace(/\/+$/, '')}/`)
        ? 5_000 + rule.pattern.length
        : null
    case 'suffix':
      return path.endsWith(rule.pattern) ? 2_500 + rule.pattern.length : null
    case 'regex':
      return regexMatches(rule.pattern, path) ? 1_000 + rule.pattern.length : null
  }
}

const pageRuleDecision = (
  principal: Principal | null,
  action: Action,
  path: string | undefined,
  policy: PermissionPolicy | undefined,
): PermissionEffect | null => {
  if (!path) return null
  const actions = equivalentActions(action)
  let specificity = -1
  let effect: PermissionEffect | null = null

  for (const rule of policy?.pageRules ?? []) {
    if (!actions.includes(rule.action)) continue
    if (!subjectMatches(principal, rule.subjectType, rule.subjectId)) continue
    const nextSpecificity = ruleSpecificity(rule, path)
    if (nextSpecificity === null || nextSpecificity < specificity) continue
    if (nextSpecificity > specificity) {
      specificity = nextSpecificity
      effect = rule.effect
      continue
    }
    if (rule.effect === 'deny') effect = 'deny'
  }

  return effect
}

const includesAction = (actions: ReadonlySet<Action>, action: Action): boolean =>
  equivalentActions(action).some((candidate) => actions.has(candidate))

const roleAllows = (principal: Principal | null, action: Action): boolean => {
  if (principal === null) return action === 'page:read' || action === 'asset:read' || action === 'search:read'
  return includesAction(MATRIX[principal.role], action)
}

const withinLimit = (principal: Principal | null, action: Action): boolean =>
  !principal?.limitedTo || equivalentActions(action).some((candidate) => principal.limitedTo!.includes(candidate))

const isSiteAdmin = (principal: Principal | null, policy: PermissionPolicy | undefined): boolean =>
  principal !== null && (grantDecision(principal, 'admin:access', policy) ?? (principal.role === 'admin' ? 'allow' : 'deny')) === 'allow'

const isMember = (principal: Principal, { subjectType, subjectId }: SpaceMember): boolean =>
  subjectType === 'everyone' || subjectMatches(principal, subjectType, subjectId)

const spaceRulesAt = (path: string, policy: PermissionPolicy | undefined): SpaceRules => {
  const key = spaceKeyOf(path)
  const rules = policy?.spaces?.get(key)
  if (!isPersonalSpaceKey(key)) return rules ?? UNCONFIGURED_SPACE
  return rules?.type === 'personal' ? rules : UNKNOWN_PERSONAL_SPACE
}

const isClosed = ({ access, type }: SpaceRules): boolean => access === 'members' || type === 'personal'

/** Whether only members, or the owner, can open the space at this path. */
export const isClosedSpace = (path: string, policy: PermissionPolicy | undefined): boolean =>
  isClosed(spaceRulesAt(path, policy))

/**
 * The role that somebody holds in a space itself: the highest one of all the
 * ways to be a member. A personal space has only its owner, and administrators
 * of the site have full access to all others.
 */
const heldSpaceRole = (
  principal: Principal | null,
  space: SpaceRules,
  policy: PermissionPolicy | undefined,
): SpaceRole | null => {
  if (principal === null) return null
  if (space.type === 'personal') return space.ownerId === principal.id ? 'full' : null
  if (isSiteAdmin(principal, policy)) return 'full'
  return highestSpaceRole(space.members.filter((member) => isMember(principal, member)).map(({ role }) => role))
}

/** The role that the members of one restriction give somebody, null when they are not one of them. */
const listedRole = (principal: Principal | null, members: readonly SpaceMember[]): SpaceRole | null =>
  principal === null
    ? null
    : highestSpaceRole(members.filter((member) => isMember(principal, member)).map(({ role }) => role))

/**
 * The most that restrictions leave somebody at a path: undefined when none holds
 * them, null when one leaves them out. Whoever manages the space is held by
 * none, so that nothing gets out of reach of the people who look after it.
 */
const restrictionRole = (
  principal: Principal | null,
  path: string,
  space: SpaceRules,
  policy: PermissionPolicy | undefined,
): SpaceRole | null | undefined => {
  const holding = restrictionsAt(path, policy?.restrictions)
  if (!holding.length || heldSpaceRole(principal, space, policy) === 'full') return undefined
  const roles = holding.map(({ members }) => listedRole(principal, members))
  return roles.every((role) => role !== null) ? lowestSpaceRole(roles) : null
}

const withinRestrictions = (
  principal: Principal | null,
  action: Action,
  path: string,
  policy: PermissionPolicy | undefined,
): boolean => {
  const role = restrictionRole(principal, path, spaceRulesAt(path, policy), policy)
  return role === undefined || (role !== null && includesAction(SPACE_MATRIX[role], action))
}

const holdsActionSomewhere = (
  principal: Principal | null,
  action: Action,
  policy: PermissionPolicy | undefined,
): boolean =>
  [...policy?.spaces?.values() ?? []].some((space) => {
    if (space.state !== 'active') return false
    const role = heldSpaceRole(principal, space, policy)
    return role !== null && includesAction(SPACE_MATRIX[role], action)
  })

/**
 * The one decision about access. In this order:
 *
 * 1. a limited key does nothing beyond its scopes
 * 2. an archived space can only be read, a deleted one not even that
 * 3. a page rule or grant that denies always wins
 * 4. a restriction on the page, or on a page above, takes away from everybody
 *    who does not manage the space what their role in it does not include
 * 5. the role held in the space allows what `SPACE_MATRIX` says
 * 6. in a space for members only, and in a personal space, that is all. A page
 *    rule can add something only for those who are in it.
 * 7. elsewhere page rules, grants and the site role decide
 *
 * Without a path the question is whether it is possible anywhere. What concerns
 * the whole site, or has no place, asks `canOnSite` instead.
 */
export const can = (
  principal: Principal | null,
  action: Action,
  { path, asActive = false }: PermissionResource = {},
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => {
  if (!withinLimit(principal, action)) return false

  const space = path ? spaceRulesAt(path, policy) : null
  const state = asActive && space?.state === 'archived' ? 'active' : space?.state ?? 'active'
  if (state !== 'active' && !STATE_MATRIX[state].has(action)) return false

  const rule = pageRuleDecision(principal, action, path, policy)
  const decision = rule ?? grantDecision(principal, action, policy)
  if (decision === 'deny') return false
  if (path && !withinRestrictions(principal, action, path, policy)) return false
  const siteAllows = decision === 'allow' || roleAllows(principal, action)
  if (!space) return siteAllows || holdsActionSomewhere(principal, action, policy)

  const role = heldSpaceRole(principal, space, policy)
  if (role && includesAction(SPACE_MATRIX[role], action)) return true
  if (isClosed(space)) return role !== null && rule === 'allow'
  return siteAllows
}

/** Whether somebody may do this on the site as a whole. A role in a single space is not enough. */
export const canOnSite = (principal: Principal | null, action: Action): boolean =>
  can(principal, action, {}, { ...principal?.policy, spaces: undefined })

/**
 * Whether a path lies in a space that this person must not learn about: one they
 * are not in, or a deleted one. Whatever is asked about it then answers as it
 * does for a path where nothing exists.
 */
export const isHiddenBySpace = (
  principal: Principal | null,
  path: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => {
  const space = spaceRulesAt(path, policy)
  if (space.state === 'deleted') return true
  return isClosed(space) && heldSpaceRole(principal, space, policy) === null
}

/** Whether a restriction on a page leaves this person out of this path. */
export const isHiddenByRestriction = (
  principal: Principal | null,
  path: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => restrictionRole(principal, path, spaceRulesAt(path, policy), policy) === null

/**
 * Whether somebody manages the space at this path: its members with full access, its owner if it is
 * personal, and otherwise the administrators of the site. They are above restrictions on pages and
 * above limits on the columns of Bases, so that nothing gets out of their reach.
 */
export const managesSpaceAt = (
  principal: Principal | null,
  path: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => heldSpaceRole(principal, spaceRulesAt(path, policy), policy) === 'full'

/**
 * Whom the space at this path names as managing it, besides the administrators of the site. To tell
 * people who that is: deciding is `managesSpaceAt`.
 */
export const namedManagersAt = (path: string, policy: PermissionPolicy | undefined): readonly Pick<SpaceMember, 'subjectType' | 'subjectId'>[] => {
  const space = spaceRulesAt(path, policy)
  if (space.type === 'personal') return space.ownerId ? [{ subjectType: 'user', subjectId: space.ownerId }] : []
  return space.members.filter(({ role }) => role === 'full')
}

/**
 * Whether somebody must not learn about anything at this path, because its space
 * or a restriction leaves them out. Questions about a page ask this; questions
 * about a space itself ask `isHiddenBySpace`.
 */
export const isHidden = (
  principal: Principal | null,
  path: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => isHiddenBySpace(principal, path, policy) || isHiddenByRestriction(principal, path, policy)

/**
 * Whether somebody may change who can open a path: they can edit it, and every
 * restriction that holds them there gives them full access. Personal spaces
 * have no restrictions, because nobody else gets into them.
 */
export const canRestrict = (
  principal: Principal | null,
  path: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => {
  if (!principal) return false
  const space = spaceRulesAt(path, policy)
  if (space.type === 'personal' || !can(principal, 'page:update', { path }, policy)) return false
  const role = restrictionRole(principal, path, space, policy)
  return role === undefined || role === 'full'
}

/** What a decision about somebody and a path rests on, for those who check access. */
export interface AccessBasis {
  readonly siteRole: Role
  readonly space: Pick<SpaceRules, 'type' | 'access' | 'state'>
  /** The role held in the space itself, from membership or as an administrator of the site. */
  readonly spaceRole: SpaceRole | null
  /** The page rules that speak about this person and path, and the grants that deny them something. */
  readonly pageRules: readonly PageRule[]
  readonly deniedByGrant: readonly Action[]
  /** Each restriction that holds at the path, with the role that it gives this person. */
  readonly restrictions: ReadonlyArray<{ readonly path: string; readonly scope: RestrictionScope; readonly role: SpaceRole | null }>
  /** Managing the space puts somebody above its restrictions. */
  readonly passesRestrictions: boolean
}

export const accessBasis = (
  principal: Principal,
  path: string,
  policy: PermissionPolicy | undefined = principal.policy,
): AccessBasis => {
  const rules = spaceRulesAt(path, policy)
  const spaceRole = heldSpaceRole(principal, rules, policy)
  return {
    siteRole: principal.role,
    space: { type: rules.type, access: rules.access, state: rules.state },
    spaceRole,
    pageRules: (policy?.pageRules ?? []).filter((rule) =>
      subjectMatches(principal, rule.subjectType, rule.subjectId) && ruleSpecificity(rule, path) !== null),
    deniedByGrant: [...new Set((policy?.grants ?? [])
      .filter((grant) => grant.effect === 'deny' && subjectMatches(principal, grant.subjectType, grant.subjectId))
      .map(({ action }) => action))],
    restrictions: restrictionsAt(path, policy?.restrictions)
      .map(({ path: at, scope, members }) => ({ path: at, scope, role: listedRole(principal, members) })),
    passesRestrictions: spaceRole === 'full',
  }
}

/** Whether nobody can change anything at this path now, because its space is archived or deleted. */
export const isReadOnlySpace = (path: string, policy: PermissionPolicy | undefined): boolean =>
  spaceRulesAt(path, policy).state !== 'active'

/**
 * The role somebody has in a space in effect, from membership or the site. Null
 * without access. A restriction on a page says nothing about the space.
 */
export const spaceRoleAt = (
  principal: Principal | null,
  key: string,
  policy: PermissionPolicy | undefined = principal?.policy,
): SpaceRole | null => {
  const ofSpace = policy && { ...policy, restrictions: undefined }
  if (can(principal, 'space:manage', { path: key }, ofSpace)) return 'full'
  if (can(principal, 'page:create', { path: key }, ofSpace)) return 'editor'
  return can(principal, 'page:read', { path: key }, ofSpace) ? 'viewer' : null
}

/**
 * Whether a restriction with this scope may come to stand at this path. One that takes in everything
 * below the first page of a set-up space closes the space, which only those who manage it may do.
 */
export const mayRestrictScope = (
  principal: Principal | null,
  path: string,
  scope: RestrictionScope,
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => {
  const key = spaceKeyOf(path)
  return scope !== 'subtree' || path !== key || !policy?.spaces?.has(key) || spaceRoleAt(principal, key, policy) === 'full'
}

/**
 * Whether a rule, a grant, a restriction, or the limits of a key take this action away. Where only
 * the role does not mention it, this is false. Visitors, for example, may see comments without a
 * grant for them.
 */
export const denies = (
  principal: Principal | null,
  action: Action,
  resource: PermissionResource = {},
  policy: PermissionPolicy | undefined = principal?.policy,
): boolean => {
  if (!withinLimit(principal, action)) return true
  if ((pageRuleDecision(principal, action, resource.path, policy) ?? grantDecision(principal, action, policy)) === 'deny') return true
  return resource.path !== undefined && !withinRestrictions(principal, action, resource.path, policy)
}

export const requirePermission = (
  principal: Principal | null,
  action: Action,
  resource: PermissionResource = {},
): Result<true, AppError> => {
  if (can(principal, action, resource)) return ok(true)
  // A restricted page answers like one that is not there: a refusal would say that it is.
  // `space:manage` asks about the space, which is not hidden with its pages.
  return action !== 'space:manage' && resource.path !== undefined && principal && isHiddenByRestriction(principal, resource.path)
    ? err(notFound(`No page at "${resource.path}"`))
    : err(forbidden())
}
