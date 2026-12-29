/**
 * The Model Context Protocol as far as this server speaks it: one JSON-RPC
 * message per HTTP POST and one JSON answer. Nothing is remembered between
 * requests, so every one of them is authenticated and authorized anew.
 *
 * Revision 2026-07-28 describes itself in every request. The two revisions
 * before it open with an `initialize` handshake, which needs no session here.
 * https://modelcontextprotocol.io/specification/2026-07-28
 */
export const MODERN_VERSION = '2026-07-28'
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18'] as const
export const SUPPORTED_VERSIONS = [MODERN_VERSION, ...LEGACY_VERSIONS] as const

export const PROTOCOL_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CLIENT_CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
export const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo'

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603
const HEADER_MISMATCH = -32020
const UNSUPPORTED_VERSION = -32022

export type RpcId = string | number
export type JsonObject = Readonly<Record<string, unknown>>

export interface RpcMessage {
  /** Null for a notification, which gets no answer. */
  readonly id: RpcId | null
  readonly method: string
  readonly params: JsonObject
  readonly era: 'modern' | 'legacy'
}

/** A request that is refused before, or instead of, running anything. */
export class RpcError extends Error {
  constructor(
    readonly status: number,
    readonly code: number,
    message: string,
    readonly details: { readonly id?: RpcId | null; readonly data?: unknown; readonly headers?: Readonly<Record<string, string>> } = {},
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export const errorBody = (error: RpcError, id: RpcId | null = error.details.id ?? null): JsonObject => ({
  jsonrpc: '2.0',
  ...(id === null ? {} : { id }),
  error: { code: error.code, message: error.message, ...(error.details.data === undefined ? {} : { data: error.details.data }) },
})

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isId = (value: unknown): value is RpcId =>
  typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))

/** Header values outside plain ASCII arrive as `=?base64?…?=`. */
const headerText = (value: string | null): string | null => {
  const encoded = value?.match(/^=\?base64\?(.*)\?=$/)?.[1]
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8')
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new RpcError(400, PARSE_ERROR, 'The request body is not JSON')
  }
}

const requireModern = (message: Omit<RpcMessage, 'era'>, meta: JsonObject, headers: Headers): void => {
  const { id, method, params } = message
  const fail = (code: number, text: string, data?: unknown): never => {
    throw new RpcError(400, code, text, { id, data })
  }
  const version = headers.get('mcp-protocol-version')
  if (version === null) fail(HEADER_MISMATCH, 'The MCP-Protocol-Version header is missing')
  const declared = meta[PROTOCOL_VERSION_KEY]
  if (typeof declared !== 'string') return fail(INVALID_PARAMS, `params._meta must contain "${PROTOCOL_VERSION_KEY}"`)
  if (version !== declared) fail(HEADER_MISMATCH, 'The MCP-Protocol-Version header does not match the request body')
  if (declared !== MODERN_VERSION) {
    fail(UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: declared })
  }
  if (!isObject(meta[CLIENT_CAPABILITIES_KEY])) fail(INVALID_PARAMS, `params._meta must contain "${CLIENT_CAPABILITIES_KEY}"`)
  if (headerText(headers.get('mcp-method')) !== method) fail(HEADER_MISMATCH, 'The Mcp-Method header does not match the request body')
  if (method === 'tools/call' && headerText(headers.get('mcp-name')) !== params.name) {
    fail(HEADER_MISMATCH, 'The Mcp-Name header does not match the request body')
  }
}

/** Read one message, and check that its headers and its body say the same. */
export const parseMessage = (text: string, headers: Headers): RpcMessage => {
  const body = parseJson(text)
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    throw new RpcError(400, INVALID_REQUEST, 'The request body must be one JSON-RPC 2.0 request or notification')
  }
  if ('id' in body && !isId(body.id)) throw new RpcError(400, INVALID_REQUEST, 'The request id must be a string or an integer')
  const id = isId(body.id) ? body.id : null
  const params = body.params ?? {}
  if (!isObject(params)) throw new RpcError(400, INVALID_PARAMS, 'params must be an object', { id })

  const message = { id, method: body.method, params }
  const meta = isObject(params._meta) ? params._meta : {}
  const legacy = !(PROTOCOL_VERSION_KEY in meta)
    && (body.method === 'initialize' || LEGACY_VERSIONS.some((version) => version === headers.get('mcp-protocol-version')))
  if (!legacy) requireModern(message, meta, headers)
  return { ...message, era: legacy ? 'legacy' : 'modern' }
}

export const methodNotFound = (message: RpcMessage): RpcError =>
  new RpcError(message.era === 'modern' ? 404 : 200, METHOD_NOT_FOUND, 'Method not found', { id: message.id })
