import type { ApiKeyScope, PageStatus, ReviewState, SpaceRole } from '@kawaii-wiki/core'
import type { SpaceView } from '@/lib/api'
import { t, type MessageKey } from '@/lib/i18n'

/**
 * Interface names for the fixed values the API returns. Each helper shows the raw
 * value when it is unknown, so a newer server never produces a blank label.
 */
const labeller = <Value extends string>(keys: Readonly<Record<Value, MessageKey>>) => (value: string): string => {
  const key = Object.hasOwn(keys, value) ? keys[value as Value] : undefined
  return key ? t(key) : value
}

export const pageStatuses = ['draft', 'in-review', 'verified', 'outdated'] as const satisfies readonly PageStatus[]

export const statusLabel = labeller<PageStatus>({
  draft: 'draft',
  'in-review': 'inReview',
  verified: 'verified',
  outdated: 'outdated',
})

export const lifecycleLabel = labeller({
  active: 'lifecycleActive',
  archived: 'lifecycleArchived',
  deleted: 'lifecycleDeleted',
})

export const revisionActionLabel = labeller({
  created: 'revisionCreated',
  updated: 'revisionUpdated',
  moved: 'revisionMoved',
  deleted: 'revisionDeleted',
  archived: 'revisionArchived',
  restored: 'revisionRestored',
  purged: 'revisionPurged',
  submitted: 'revisionSubmitted',
})

const reviewLabel = labeller<ReviewState>({
  draft: 'reviewStateDraft',
  'in-review': 'inReview',
  approved: 'reviewStateApproved',
  verified: 'verified',
  'changes-requested': 'reviewStateChangesRequested',
  expired: 'reviewStateExpired',
})

/** A page that was changed after its review says so, because that is what someone has to act on. */
export const reviewStateLabel = ({ state, outdated }: { readonly state: ReviewState; readonly outdated: boolean }): string =>
  state === 'draft' && outdated ? t('reviewStateChanged') : reviewLabel(state)

export const roleLabel = labeller({
  admin: 'roleAdmin',
  editor: 'roleEditor',
  viewer: 'roleViewer',
})

export const apiKeyStatusLabel = labeller({
  active: 'apiKeyActive',
  expired: 'apiKeyExpired',
  revoked: 'apiKeyRevoked',
})

export const apiKeyScopeLabel = labeller<ApiKeyScope>({
  'page:read': 'scopePageRead',
  'search:read': 'scopeSearchRead',
  'comment:read': 'scopeCommentRead',
  'asset:read': 'scopeAssetRead',
  'member:read': 'scopeMemberRead',
  'page:write': 'scopePageWrite',
  'page:delete': 'scopePageDelete',
  'comment:write': 'scopeCommentWrite',
})

export const positionLabel = labeller({
  center: 'positionCenter',
  top: 'positionTop',
  bottom: 'positionBottom',
  left: 'positionLeft',
  right: 'positionRight',
})

export const spaceRoleLabel = labeller<SpaceRole>({
  viewer: 'spaceRoleViewer',
  editor: 'spaceRoleEditor',
  full: 'spaceRoleFull',
})

export const spaceAccessLabel = ({ type, access }: Pick<SpaceView, 'type' | 'access'>): string =>
  t(type === 'personal' ? 'spaceOnlyYou' : access === 'members' ? 'spaceMembersOnly' : 'spaceOpenToSite')
