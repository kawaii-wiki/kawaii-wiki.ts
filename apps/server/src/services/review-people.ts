/**
 * Who may review a page. This is always asked of the accounts, groups and
 * rules as they are now, so someone who left, was deactivated or lost access
 * stops counting without anyone having to tell the reviews.
 */
import { can, isSameReviewer, type Principal, type ReviewerRef } from '@kawaii-wiki/core'
import type { AdminRepository } from '../repositories/admin.ts'
import type { AuthzRepository } from '../repositories/authz.ts'
import type { PageListingRecord } from '../repositories/pages.ts'
import type { AuthzService } from './authz.ts'
import type { PageAccessService } from './page-access.ts'
import { isUserActive } from './users.ts'

export interface ReviewPersonView {
  readonly id: string
  /** Null for an account that no longer exists, and for changes that no person made. */
  readonly name: string | null
}

export interface ReviewerView extends ReviewerRef {
  readonly name: string | null
}

export interface ReviewDirectory {
  /** Active accounts only. API keys are not people, so they are not here either. */
  principal(id: string | null | undefined): Principal | undefined
  person(id: string): ReviewPersonView
  reviewer(ref: ReviewerRef): ReviewerView
  /** Active people who may review the page, and are among `named` if anyone is. */
  reviewersOf(page: PageListingRecord, named: readonly ReviewerRef[]): Promise<Set<string>>
  /** The same people, and the groups that have at least one of them. */
  candidatesFor(page: PageListingRecord): Promise<ReviewerView[]>
}

export interface ReviewPeopleOptions {
  readonly users: Pick<AdminRepository, 'listUsers' | 'listGroupMemberships'>
  readonly groups: Pick<AuthzRepository, 'listGroups'>
  readonly authz: Pick<AuthzService, 'principalsForUsers'>
  readonly access: Pick<PageAccessService, 'canSee'>
}

const isNamed = (principal: Principal, named: readonly ReviewerRef[]): boolean =>
  !named.length || named.some(({ type, id }) => (type === 'user' ? id === principal.id : principal.groups?.includes(id)))

export const loadReviewDirectory = async ({ users, groups, authz, access }: ReviewPeopleOptions): Promise<ReviewDirectory> => {
  const [accounts, memberships, groupRows] = await Promise.all([users.listUsers(), users.listGroupMemberships(), groups.listGroups()])
  const names = new Map(accounts.map(({ id, name }) => [id, name]))
  const groupNames = new Map(groupRows.map(({ key, name }) => [key, name]))
  const active = await authz.principalsForUsers(accounts.filter(isUserActive), memberships)
  const principals = new Map(active.map((principal) => [principal.id, principal]))

  const mayReview = async (principal: Principal, page: PageListingRecord): Promise<boolean> =>
    can(principal, 'page:review', { path: page.path }) && await access.canSee(principal, page)

  const reviewersOf: ReviewDirectory['reviewersOf'] = async (page, named) => {
    const asked = active.filter((principal) => isNamed(principal, named))
    const allowed = await Promise.all(asked.map((principal) => mayReview(principal, page)))
    return new Set(asked.filter((_, index) => allowed[index]).map(({ id }) => id))
  }

  const reviewer = (ref: ReviewerRef): ReviewerView =>
    ({ ...ref, name: (ref.type === 'user' ? names : groupNames).get(ref.id) ?? null })

  return {
    principal: (id) => (id ? principals.get(id) : undefined),
    person: (id) => ({ id, name: names.get(id) ?? null }),
    reviewer,
    reviewersOf,
    async candidatesFor(page) {
      const people = await reviewersOf(page, [])
      const found: ReviewerRef[] = active.filter(({ id }) => people.has(id)).map(({ id }) => ({ type: 'user', id }))
      for (const key of groupNames.keys()) {
        if (active.some(({ id, groups: own }) => people.has(id) && own?.includes(key))) found.push({ type: 'group', id: key })
      }
      return found.map(reviewer).sort((a, b) => (a.name ?? a.id).localeCompare(b.name ?? b.id))
    },
  }
}

export const uniqueReviewers = (refs: readonly ReviewerRef[]): ReviewerRef[] =>
  refs.filter((ref, index) => refs.findIndex((other) => isSameReviewer(ref, other)) === index)
