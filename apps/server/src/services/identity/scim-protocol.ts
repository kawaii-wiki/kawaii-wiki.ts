/**
 * The protocol side of SCIM 2.0 (RFC 7643 and 7644): errors, reading what
 * identity providers send, and lists. Filters are parsed by `scim2-parse-filter`.
 */
import { Tester, parse, type Filter } from 'scim2-parse-filter'

export const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User'
export const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group'
export const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse'
export const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp'
export const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error'

export type ScimType = 'invalidFilter' | 'uniqueness' | 'mutability' | 'invalidSyntax' | 'invalidPath' | 'invalidValue' | 'noTarget'

export class ScimError extends Error {
  constructor(readonly status: number, detail: string, readonly scimType?: ScimType) {
    super(detail)
    this.name = 'ScimError'
  }

  toJSON(): Record<string, unknown> {
    return { schemas: [ERROR_SCHEMA], status: String(this.status), ...(this.scimType ? { scimType: this.scimType } : {}), detail: this.message }
  }
}

export const invalidValue = (detail: string): ScimError => new ScimError(400, detail, 'invalidValue')
export const uniqueness = (detail: string): ScimError => new ScimError(409, detail, 'uniqueness')
export const scimNotFound = (): ScimError => new ScimError(404, 'Resource not found')

/** An object with its attribute names in lower case: SCIM takes no notice of their case. */
export const attributesOf = (value: unknown, what = 'The body'): Map<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ScimError(400, `${what} must be an object`, 'invalidSyntax')
  return new Map(Object.entries(value).map(([name, content]) => [name.toLowerCase(), content]))
}

/** A string, or null when there is none. Control characters and long values are refused. */
export const optionalString = (value: unknown, name: string, maxLength = 255): string | null => {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw invalidValue(`${name} must be a string of at most ${maxLength} characters`)
  }
  return value.trim() || null
}

export const requiredString = (value: unknown, name: string, maxLength = 255): string => {
  const text = optionalString(value, name, maxLength)
  if (!text) throw invalidValue(`${name} is required`)
  return text
}

/** Some providers send "True" and "False" as text. */
export const booleanValue = (value: unknown, name: string): boolean => {
  const text = typeof value === 'string' ? value.toLowerCase() : value
  if (text === true || text === 'true') return true
  if (text === false || text === 'false') return false
  throw invalidValue(`${name} must be true or false`)
}

export interface PatchOperation {
  readonly op: 'add' | 'replace' | 'remove'
  readonly path: string | null
  readonly value: unknown
}

const MAX_OPERATIONS = 1000

export const patchOperations = (body: unknown): PatchOperation[] => {
  const operations = attributesOf(body).get('operations')
  if (!Array.isArray(operations) || !operations.length || operations.length > MAX_OPERATIONS) {
    throw new ScimError(400, 'Operations must be a list', 'invalidSyntax')
  }
  return operations.map((operation) => {
    const fields = attributesOf(operation, 'An operation')
    const op = String(fields.get('op')).toLowerCase()
    if (op !== 'add' && op !== 'replace' && op !== 'remove') throw new ScimError(400, 'Unknown operation', 'invalidSyntax')
    const path = optionalString(fields.get('path'), 'path', 500)
    if (op === 'remove' && !path) throw new ScimError(400, 'remove needs a path', 'noTarget')
    return { op, path, value: fields.get('value') }
  })
}

const MAX_FILTER_LENGTH = 2000

export const parseFilter = (text: string): Filter => {
  if (text.length > MAX_FILTER_LENGTH) throw new ScimError(400, 'The filter is too long', 'invalidFilter')
  try {
    return parse(text)
  } catch {
    throw new ScimError(400, 'The filter could not be read', 'invalidFilter')
  }
}

/** Identifiers are compared exactly, names and addresses without case. */
const EXACT = new Set(['id', 'externalid', 'members.value', 'groups.value', 'value'])

export const matches = (resource: object, filter: Filter): boolean =>
  new Tester({ caseExact: (path) => EXACT.has(path.toLowerCase()) }).test(resource, filter)

export interface PathParts {
  /** In lower case. */
  readonly attribute: string
  readonly filter: Filter | null
  readonly sub: string | null
}

/** `attribute`, `attribute.sub` or `attribute[filter].sub`. Null for attributes of other schemas. */
export const pathParts = (path: string, schema: string): PathParts | null => {
  const plain = path.toLowerCase().startsWith(`${schema.toLowerCase()}:`) ? path.slice(schema.length + 1) : path
  if (/^urn:/i.test(plain)) return null
  const match = /^([A-Za-z$][\w$-]*)(?:\[(.*)\])?(?:\.([A-Za-z$][\w$-]*))?$/.exec(plain)
  if (!match) throw new ScimError(400, 'The path could not be read', 'invalidPath')
  return {
    attribute: match[1]!.toLowerCase(),
    filter: match[2] === undefined ? null : parseFilter(match[2]),
    sub: match[3]?.toLowerCase() ?? null,
  }
}

export interface ListQuery {
  readonly filter?: string
  readonly startIndex?: string
  readonly count?: string
}

const MAX_PAGE = 200

export const listResponse = <T extends object>(resources: readonly T[], { filter, startIndex, count }: ListQuery, schema: string) => {
  const parsed = filter ? parseFilter(filter.replaceAll(`${schema}:`, '')) : null
  const found = parsed ? resources.filter((resource) => matches(resource, parsed)) : resources
  const number = (text: string | undefined, fallback: number): number => {
    const value = text === undefined ? fallback : Number(text)
    if (!Number.isInteger(value)) throw invalidValue('startIndex and count must be whole numbers')
    return value
  }
  const first = Math.max(1, number(startIndex, 1))
  const size = Math.min(MAX_PAGE, Math.max(0, number(count, 100)))
  const page = found.slice(first - 1, first - 1 + size)
  return { schemas: [LIST_SCHEMA], totalResults: found.length, startIndex: first, itemsPerPage: page.length, Resources: page }
}

const attributeDefinition = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
  name, type, multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...extra,
})

const SCHEMAS = [
  {
    id: USER_SCHEMA,
    name: 'User',
    description: 'User Account',
    attributes: [
      attributeDefinition('userName', 'string', { required: true, uniqueness: 'server' }),
      attributeDefinition('externalId', 'string', { caseExact: true }),
      attributeDefinition('displayName', 'string'),
      attributeDefinition('name', 'complex', {
        subAttributes: ['formatted', 'givenName', 'familyName'].map((name) => attributeDefinition(name, 'string')),
      }),
      attributeDefinition('emails', 'complex', {
        multiValued: true,
        subAttributes: [attributeDefinition('value', 'string'), attributeDefinition('type', 'string'), attributeDefinition('primary', 'boolean')],
      }),
      attributeDefinition('active', 'boolean'),
      attributeDefinition('groups', 'complex', {
        multiValued: true,
        mutability: 'readOnly',
        subAttributes: [attributeDefinition('value', 'string'), attributeDefinition('display', 'string')],
      }),
    ],
  },
  {
    id: GROUP_SCHEMA,
    name: 'Group',
    description: 'Group',
    attributes: [
      attributeDefinition('displayName', 'string', { required: true, uniqueness: 'server' }),
      attributeDefinition('externalId', 'string', { caseExact: true }),
      attributeDefinition('members', 'complex', {
        multiValued: true,
        subAttributes: [attributeDefinition('value', 'string', { mutability: 'immutable' }), attributeDefinition('display', 'string')],
      }),
    ],
  },
]

/** The documents that tell a provider what this server supports. */
export const scimDiscovery = (base: string) => {
  const listOf = (resources: object[]) => ({
    schemas: [LIST_SCHEMA], totalResults: resources.length, startIndex: 1, itemsPerPage: resources.length, Resources: resources,
  })
  return {
    serviceProviderConfig: {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: MAX_PAGE },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The token that the server is configured with' }],
      meta: { resourceType: 'ServiceProviderConfig', location: `${base}/ServiceProviderConfig` },
    },
    resourceTypes: listOf([['User', 'Users', USER_SCHEMA], ['Group', 'Groups', GROUP_SCHEMA]].map(([name, endpoint, schema]) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
      id: name,
      name,
      endpoint: `/${endpoint}`,
      schema,
      meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/${name}` },
    }))),
    schemas: listOf(SCHEMAS.map((schema) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'],
      ...schema,
      meta: { resourceType: 'Schema', location: `${base}/Schemas/${schema.id}` },
    }))),
  }
}
