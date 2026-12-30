/**
 * Whether the wiki gives anything to a group of this key. Rules name groups by
 * their key, so a new group that takes the key takes what they give.
 */
import { parseJsonStringArray, parseRestrictionMembers } from '@kawaii-wiki/core'
import type { AuthzRepository } from '../../repositories/authz.ts'
import type { PageRestrictionRepository } from '../../repositories/page-restrictions.ts'
import type { PageReadRepository } from '../../repositories/pages.ts'
import type { ReviewRepository } from '../../repositories/reviews.ts'
import type { SpaceRepository } from '../../repositories/spaces.ts'
import { commentGroupOf } from '../comment-policy.ts'

export interface GroupRules {
  readonly authz: Pick<AuthzRepository, 'listPermissionGrants' | 'listPageRules'>
  readonly spaces: Pick<SpaceRepository, 'listMembers'>
  readonly restrictions: Pick<PageRestrictionRepository, 'list'>
  readonly reviews: Pick<ReviewRepository, 'listPolicies' | 'listCurrent' | 'listPeople'>
  readonly pages: Pick<PageReadRepository, 'listActiveSummaries' | 'listInactive'>
}

export const createGroupReferences = ({ authz, spaces, restrictions, reviews, pages }: GroupRules) => async (key: string): Promise<boolean> => {
  const isGroup = ({ subjectType, subjectId }: { readonly subjectType: string; readonly subjectId: string | null }): boolean =>
    subjectType === 'group' && subjectId === key
  if ((await restrictions.list()).some(({ members }) => parseRestrictionMembers(members).some(isGroup))) return true
  if ((await spaces.listMembers()).some(isGroup)) return true
  if ((await authz.listPageRules()).some(isGroup)) return true
  if ((await authz.listPermissionGrants()).some(isGroup)) return true
  if ((await reviews.listPolicies()).some(({ reviewers }) => reviewers.some(({ type, id }) => type === 'group' && id === key))) return true
  // A page label may give the comments of the page to a group.
  const namesInLabel = ({ labels }: { readonly labels: string }): boolean => commentGroupOf(parseJsonStringArray(labels)) === key
  if ((await pages.listActiveSummaries()).some(namesInLabel)) return true
  if ((await pages.listInactive()).some(namesInLabel)) return true
  const current = await reviews.listCurrent()
  return (await reviews.listPeople(current.map(({ review }) => review.id))).some(isGroup)
}
