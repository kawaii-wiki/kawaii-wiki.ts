import type { Action } from './permissions.ts'

/**
 * What a personal API key may be allowed to do. A key never does more than its
 * owner: these limit the owner's permissions, they do not add any.
 */
export const API_KEY_SCOPES = [
  'page:read',
  'search:read',
  'comment:read',
  'asset:read',
  'member:read',
  'page:write',
  'page:delete',
  'comment:write',
] as const

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number]

export const isApiKeyScope = (value: unknown): value is ApiKeyScope =>
  API_KEY_SCOPES.includes(value as ApiKeyScope)

/** The actions a key with these scopes is limited to. `page:write` covers creating, updating and moving. */
export const actionsOfScopes = (scopes: readonly ApiKeyScope[]): Action[] =>
  scopes.filter((scope) => scope !== 'member:read')
