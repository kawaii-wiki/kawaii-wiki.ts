import type { SpaceAccess, SpaceRole, SpaceState, SpaceSubjectType, SpaceType } from '@kawaii-wiki/core'

export interface SpaceRecord {
  readonly key: string
  readonly name: string
  readonly description: string
  readonly icon: string
  readonly type: SpaceType
  readonly access: SpaceAccess
  readonly state: SpaceState
  readonly ownerId: string | null
  /** Set for a personal space only: its owner. */
  readonly personalOf: string | null
  /** JSON, read with `cleanSpaceSettings`. */
  readonly settings: string
  readonly position: number
  /** Goes up with every change of the space or its members. */
  readonly version: number
  readonly createdBy: string | null
  readonly createdAt: number
  readonly updatedAt: number
}

export interface SpaceMemberRecord {
  readonly spaceKey: string
  readonly subjectType: SpaceSubjectType
  /** Null for everyone. */
  readonly subjectId: string | null
  readonly role: SpaceRole
  readonly addedBy: string | null
  readonly createdAt: number
}

export type SpaceChanges = Partial<Omit<SpaceRecord, 'key' | 'type' | 'personalOf' | 'version' | 'createdBy' | 'createdAt'>>

/**
 * The spaces that somebody has configured. Every other first path segment is a
 * space without a record, see `UNCONFIGURED_SPACE` in core.
 */
export interface SpaceRepository {
  list(): Promise<SpaceRecord[]>
  /** The members of all spaces. */
  listMembers(): Promise<SpaceMemberRecord[]>
  /** Returns false when the key is taken, or the person already has a personal space. */
  insert(space: SpaceRecord, members: readonly SpaceMemberRecord[]): Promise<boolean>
  /**
   * Change a space, and replace its members when they are given. Returns false,
   * and changes nothing, when the space no longer has this version.
   */
  update(key: string, version: number, changes: SpaceChanges, members?: readonly SpaceMemberRecord[]): Promise<boolean>
  remove(key: string): Promise<void>
  /**
   * A value that is another one after every change to somebody's access. The
   * processes of an installation compare it to know when to read the rules again.
   */
  accessRevision(): Promise<string | null>
  /** For changes to access that this repository does not write itself. */
  touchAccess(): Promise<void>
}

/** Its place among the site settings, which every version of the server can store. */
export const ACCESS_REVISION_KEY = 'accessRevision'
