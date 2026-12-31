/**
 * Which AI providers the operator set up. Keys stay in the environment: they are
 * never written to the database, sent to a browser or logged.
 */
import { AI_PROVIDER_KINDS, type AiLocality, type AiProviderKind } from '@kawaii-wiki/core'
import { optionalTrimmed, parseBoolean, parsePositiveInteger } from '../env.ts'

export interface AiEndpoint {
  readonly kind: AiProviderKind
  /** Without a slash at the end. */
  readonly baseUrl: string
  readonly apiKey: string | null
  readonly model: string
}

export interface AiEnv {
  readonly chat: AiEndpoint
  /** Null leaves search by meaning off; answers then find pages by their words. */
  readonly embedding: AiEndpoint | null
  /** Refuse every provider that is not on this network. */
  readonly localOnly: boolean
  /** The address is on this network but passes text on to a service outside it. */
  readonly forwardsToCloud: boolean
  readonly timeoutMs: number
  readonly maxOutputTokens: number
  /** The most characters of pages, drafts and earlier turns that one request carries. */
  readonly maxInputChars: number
  readonly userDailyRequests: number
  readonly dailyRequests: number
  /** The most embedding requests that indexing makes in a day. */
  readonly dailyIndexRequests: number
  readonly requestsPerMinute: number
  readonly concurrency: number
  /** How long a chat is kept. Zero keeps none. */
  readonly retentionDays: number
  readonly indexIntervalMs: number
  /** A page is indexed once it was left alone this long, so that typing costs nothing. */
  readonly indexQuietMs: number
}

type EnvSource = Record<string, string | undefined>

export const DEFAULT_AI_BASE_URLS: Readonly<Record<AiProviderKind, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  ollama: 'http://127.0.0.1:11434',
}

/**
 * Ollama runs a model with such a name on its own servers, although the request goes to this
 * network. Its OpenAI-compatible address does the same, so the name alone counts.
 */
export const isCloudModel = ({ model }: AiEndpoint): boolean => /[-:]cloud$/i.test(model)

/** Whether text goes on from an address on this network to a service outside it. */
export const isForwarded = (env: Pick<AiEnv, 'forwardsToCloud'>, endpoint: AiEndpoint): boolean =>
  env.forwardsToCloud || isCloudModel(endpoint)

/** Where text sent to an endpoint ends up, given where its address is. */
export const endsUp = (env: Pick<AiEnv, 'forwardsToCloud'>, endpoint: AiEndpoint, address: AiLocality): AiLocality =>
  isForwarded(env, endpoint) ? 'cloud' : address

const kindOf = (value: string, name: string): AiProviderKind => {
  if ((AI_PROVIDER_KINDS as readonly string[]).includes(value)) return value as AiProviderKind
  throw new Error(`${name} must be one of ${AI_PROVIDER_KINDS.map((kind) => `"${kind}"`).join(', ')}.`)
}

const baseUrlOf = (value: string | null, kind: AiProviderKind, name: string): string => {
  if (!value) return DEFAULT_AI_BASE_URLS[kind]
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} is not a URL.`)
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be an http or https URL without a user, a query or a fragment.`)
  }
  return url.toString().replace(/\/+$/, '')
}

const endpointOf = (endpoint: AiEndpoint, keyName: string): AiEndpoint => {
  if (!endpoint.apiKey && endpoint.kind !== 'ollama' && endpoint.baseUrl === DEFAULT_AI_BASE_URLS[endpoint.kind]) {
    throw new Error(`${keyName} is required for ${endpoint.kind}.`)
  }
  return endpoint
}

const nonNegative = (value: string | undefined, fallback: number, name: string): number =>
  value?.trim() === '0' ? 0 : parsePositiveInteger(value, fallback, name)

export const loadAiEnv = (source: EnvSource): AiEnv | null => {
  const read = (name: string): string | null => optionalTrimmed(source[`TS_WIKI_AI_${name}`])
  const number = (name: string, fallback: number): number =>
    parsePositiveInteger(source[`TS_WIKI_AI_${name}`], fallback, `KAWAII_WIKI_AI_${name}`)

  const provider = read('PROVIDER')
  if (!provider || provider === 'none') return null
  const kind = kindOf(provider, 'KAWAII_WIKI_AI_PROVIDER')
  const model = read('MODEL')
  if (!model) throw new Error('KAWAII_WIKI_AI_MODEL is required when KAWAII_WIKI_AI_PROVIDER is set.')
  const chat = endpointOf({
    kind,
    baseUrl: baseUrlOf(read('BASE_URL'), kind, 'KAWAII_WIKI_AI_BASE_URL'),
    apiKey: read('API_KEY'),
    model,
  }, 'KAWAII_WIKI_AI_API_KEY')

  const embeddingModel = read('EMBEDDING_MODEL')
  let embedding: AiEndpoint | null = null
  if (embeddingModel) {
    const embeddingKind = kindOf(read('EMBEDDING_PROVIDER') ?? kind, 'KAWAII_WIKI_AI_EMBEDDING_PROVIDER')
    const givenUrl = read('EMBEDDING_BASE_URL')
    const baseUrl = givenUrl || embeddingKind !== kind
      ? baseUrlOf(givenUrl, embeddingKind, 'KAWAII_WIKI_AI_EMBEDDING_BASE_URL')
      : chat.baseUrl
    embedding = endpointOf({
      kind: embeddingKind,
      baseUrl,
      // The key of one server is never sent to another.
      apiKey: read('EMBEDDING_API_KEY') ?? (embeddingKind === kind && baseUrl === chat.baseUrl ? chat.apiKey : null),
      model: embeddingModel,
    }, 'KAWAII_WIKI_AI_EMBEDDING_API_KEY')
  }

  const localOnly = parseBoolean(source.TS_WIKI_AI_LOCAL_ONLY)
  const forwardsToCloud = parseBoolean(source.TS_WIKI_AI_FORWARDS_TO_CLOUD)
  if (localOnly && forwardsToCloud) {
    throw new Error('KAWAII_WIKI_AI_LOCAL_ONLY cannot be used with KAWAII_WIKI_AI_FORWARDS_TO_CLOUD.')
  }
  if (localOnly && [chat, embedding].some((endpoint) => endpoint && isCloudModel(endpoint))) {
    throw new Error('KAWAII_WIKI_AI_LOCAL_ONLY refuses models that run in a cloud (names ending in "cloud").')
  }

  return {
    chat,
    embedding,
    localOnly,
    forwardsToCloud,
    timeoutMs: number('TIMEOUT_SECONDS', 60) * 1000,
    maxOutputTokens: number('MAX_OUTPUT_TOKENS', 2048),
    maxInputChars: number('MAX_INPUT_CHARS', 24_000),
    userDailyRequests: number('DAILY_REQUESTS_PER_USER', 100),
    dailyRequests: number('DAILY_REQUESTS', 1_000),
    dailyIndexRequests: number('DAILY_INDEX_REQUESTS', 2_000),
    requestsPerMinute: number('REQUESTS_PER_MINUTE', 10),
    concurrency: number('CONCURRENCY', 4),
    retentionDays: nonNegative(source.TS_WIKI_AI_CHAT_RETENTION_DAYS, 30, 'KAWAII_WIKI_AI_CHAT_RETENTION_DAYS'),
    indexIntervalMs: number('INDEX_INTERVAL_SECONDS', 60) * 1000,
    indexQuietMs: nonNegative(source.TS_WIKI_AI_INDEX_QUIET_SECONDS, 20, 'KAWAII_WIKI_AI_INDEX_QUIET_SECONDS') * 1000,
  }
}
