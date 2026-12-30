/**
 * Spaces — the parts of a wiki that lie below one first path segment.
 *
 * The key of a space is that segment, so the path of a page already says which
 * space it is in. A key that nobody has configured is a space too: everyone has
 * the access there that their site role gives them.
 */
export const SPACE_ROLES = ['viewer', 'editor', 'full'] as const
/** `full` is an editor who also manages the space and its members. */
export type SpaceRole = (typeof SPACE_ROLES)[number]

export const SPACE_TYPES = ['team', 'personal'] as const
export type SpaceType = (typeof SPACE_TYPES)[number]

/** `site`: site roles apply, members get more. `members`: only for members. */
export const SPACE_ACCESS_MODES = ['site', 'members'] as const
export type SpaceAccess = (typeof SPACE_ACCESS_MODES)[number]

/** `archived` can only be read, `deleted` waits to be restored or purged. */
export const SPACE_STATES = ['active', 'archived', 'deleted'] as const
export type SpaceState = (typeof SPACE_STATES)[number]

/** `everyone` is every signed-in person, not anonymous readers. */
export const SPACE_SUBJECT_TYPES = ['everyone', 'group', 'user'] as const
export type SpaceSubjectType = (typeof SPACE_SUBJECT_TYPES)[number]

/** Which AI providers may get the text of a space: none, those on the own network, or any. */
export const SPACE_AI_POLICIES = ['off', 'local', 'any'] as const
export type SpaceAiPolicy = (typeof SPACE_AI_POLICIES)[number]

export interface SpaceMember {
  readonly subjectType: SpaceSubjectType
  /** The id of a user, the key of a group, or null for everyone. */
  readonly subjectId: string | null
  readonly role: SpaceRole
}

/** What a decision about access needs to know about a space. */
export interface SpaceRules {
  readonly type: SpaceType
  readonly access: SpaceAccess
  readonly state: SpaceState
  readonly ownerId: string | null
  readonly members: readonly SpaceMember[]
}

export interface SpaceSettings {
  /** Whether pages can be shared with a public link. */
  readonly publicSharing: boolean
  readonly aiPolicy: SpaceAiPolicy
}

export const DEFAULT_SPACE_SETTINGS: SpaceSettings = { publicSharing: true, aiPolicy: 'off' }
/** What a personal space always uses: nothing in it leaves it. */
export const PERSONAL_SPACE_SETTINGS: SpaceSettings = { publicSharing: false, aiPolicy: 'off' }

/** A space that nobody has configured. */
export const UNCONFIGURED_SPACE: SpaceRules = { type: 'team', access: 'site', state: 'active', ownerId: null, members: [] }
/** A personal key without a space. Nobody gets in. */
export const UNKNOWN_PERSONAL_SPACE: SpaceRules = { type: 'personal', access: 'members', state: 'active', ownerId: null, members: [] }

const PERSONAL_KEY = /^~[0-9a-f]{16}$/

/** Other keys are slugs, which never contain `~`. */
export const isPersonalSpaceKey = (key: string): boolean => PERSONAL_KEY.test(key)

export const personalSpaceKey = (random: Uint8Array): string =>
  `~${Array.from(random.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')}`

/** The space that a normalised path belongs to. */
export const spaceKeyOf = (path: string): string => path.split('/', 1)[0] ?? ''

export const isPersonalPath = (path: string): boolean => isPersonalSpaceKey(spaceKeyOf(path))

export const highestSpaceRole = (roles: readonly SpaceRole[]): SpaceRole | null =>
  roles.reduce<SpaceRole | null>(
    (highest, role) => highest === null || SPACE_ROLES.indexOf(role) > SPACE_ROLES.indexOf(highest) ? role : highest,
    null,
  )

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => values.includes(value as T)

export const isSpaceRole = (value: unknown): value is SpaceRole => isOneOf(SPACE_ROLES, value)
export const isSpaceAccess = (value: unknown): value is SpaceAccess => isOneOf(SPACE_ACCESS_MODES, value)
export const isSpaceState = (value: unknown): value is SpaceState => isOneOf(SPACE_STATES, value)
export const isSpaceSubjectType = (value: unknown): value is SpaceSubjectType => isOneOf(SPACE_SUBJECT_TYPES, value)
export const isSpaceAiPolicy = (value: unknown): value is SpaceAiPolicy => isOneOf(SPACE_AI_POLICIES, value)

/** Read stored or submitted settings. Whatever is missing or unknown gets its value from `base`. */
export const cleanSpaceSettings = (value: unknown, base: SpaceSettings = DEFAULT_SPACE_SETTINGS): SpaceSettings => {
  const source = value && typeof value === 'object' ? value as Partial<Record<keyof SpaceSettings, unknown>> : {}
  return {
    publicSharing: typeof source.publicSharing === 'boolean' ? source.publicSharing : base.publicSharing,
    aiPolicy: isSpaceAiPolicy(source.aiPolicy) ? source.aiPolicy : base.aiPolicy,
  }
}
