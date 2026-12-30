/**
 * What is known about who wrote imported pages, their versions and comments,
 * in another system. Names and ids come from the source; an account of this
 * wiki is connected to one only by an administrator.
 */
import type { ATTRIBUTION_KINDS } from '../db/schema-enums.ts'
import type { PageRevisionRecord } from './pages.ts'

export type AttributionKind = (typeof ATTRIBUTION_KINDS)[number]

export interface ExternalIdentityRecord {
  readonly id: string
  /** Where the id means this person, such as the address of a site. */
  readonly site: string
  readonly externalId: string
  /** As the source shows it, or an empty string. */
  readonly name: string
  readonly deactivated: boolean
  /** The account that an administrator said this person is. */
  readonly userId: string | null
  readonly mappedBy: string | null
  readonly mappedAt: number | null
  readonly createdAt: number
}

export interface ExternalIdentityListing extends ExternalIdentityRecord {
  readonly userName: string | null
  /** Pages, versions and comments that are attributed to this person. */
  readonly contributions: number
}

/** A group of another system. A restriction there counts here only for the group that an administrator connected. */
export interface ExternalGroupRecord {
  readonly id: string
  readonly site: string
  readonly externalId: string
  /** As the source shows it, or an empty string. */
  readonly name: string
  /** The group of this wiki that an administrator said this group is. */
  readonly groupKey: string | null
  readonly mappedBy: string | null
  readonly mappedAt: number | null
  readonly createdAt: number
}

export interface ExternalGroupListing extends ExternalGroupRecord {
  /** Null when nothing is connected, or the group is gone. */
  readonly groupName: string | null
}

export interface ContentAttributionRecord {
  readonly id: string
  readonly kind: AttributionKind
  /** The page for `author` and `owner`, else the version or the comment. */
  readonly refId: string
  readonly pageId: string
  /** Null when the source does not say who, such as for anonymous visitors. */
  readonly identityId: string | null
  readonly authorName: string | null
  readonly sourceCreatedAt: number | null
  /** A comment as it was imported, to tell whether a person has changed it since. */
  readonly stateHash: string | null
  readonly jobId: string | null
  readonly createdAt: number
}

export interface ImportedContentRepository {
  /** Adds people who are not known yet and brings names up to date. A mapping stays. */
  saveIdentities(identities: readonly ExternalIdentityRecord[]): Promise<void>
  findIdentities(ids: readonly string[]): Promise<ExternalIdentityRecord[]>
  /** By name. */
  listIdentities(limit: number, offset: number): Promise<ExternalIdentityListing[]>
  countIdentities(): Promise<number>
  /**
   * Connects a person to an account, or takes that back with null. Pages, versions and
   * comments that are attributed to them follow, unless something else has changed their
   * author or owner since.
   */
  mapIdentity(id: string, userId: string | null, mappedBy: string, now: number): Promise<void>

  /** Adds groups that are not known yet and brings names up to date. A connection stays. */
  saveGroups(groups: readonly ExternalGroupRecord[]): Promise<void>
  findGroups(ids: readonly string[]): Promise<ExternalGroupRecord[]>
  /** By name. */
  listGroups(limit: number, offset: number): Promise<ExternalGroupListing[]>
  countGroups(): Promise<number>
  /** Connects a group of the source to a group of this wiki, or takes that back with null. Restrictions that are set stay as they are. */
  mapGroup(id: string, groupKey: string | null, mappedBy: string, now: number): Promise<void>

  listByPage(pageId: string): Promise<ContentAttributionRecord[]>
  /** Those that are there already are left alone. */
  saveAttributions(attributions: readonly ContentAttributionRecord[]): Promise<void>
  removeAttributions(ids: readonly string[]): Promise<void>
  /** Adds versions of pages that are not there yet. */
  addRevisions(revisions: readonly PageRevisionRecord[]): Promise<void>
  /** Removes versions, except those that a review is about. Returns the ids that are gone. */
  removeRevisions(ids: readonly string[]): Promise<string[]>
}
