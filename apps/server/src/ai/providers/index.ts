/**
 * The contract of a provider: how to ask it for text and for embeddings. It gets
 * a function that posts JSON to the configured server, so a provider cannot
 * reach anything else and never sees where the server is.
 */
import type { AiProviderKind } from '@kawaii-wiki/core'
import type { AiEndpoint } from '../env.ts'
import { gemini } from './gemini.ts'
import { ollama } from './ollama.ts'
import { openai } from './openai.ts'

export interface AiMessage {
  readonly role: 'user' | 'assistant'
  readonly content: string
}

export interface GenerateRequest {
  readonly system: string
  readonly messages: readonly AiMessage[]
  readonly maxOutputTokens: number
}

export interface GenerateResult {
  readonly text: string
  /** The provider stopped at the output limit. */
  readonly truncated: boolean
  readonly inputTokens: number | null
  readonly outputTokens: number | null
}

export interface EmbedResult {
  readonly vectors: readonly (readonly number[])[]
  readonly inputTokens: number | null
}

export type AiSend = (path: string, headers: Readonly<Record<string, string>>, body: unknown) => Promise<unknown>

/**
 * A request offers the model no tools and only the text of an answer is read, so
 * nothing a model writes makes the server do anything.
 */
export interface AiProtocol {
  generate(send: AiSend, endpoint: AiEndpoint, request: GenerateRequest): Promise<GenerateResult>
  embed(send: AiSend, endpoint: AiEndpoint, texts: readonly string[]): Promise<EmbedResult>
}

export const AI_PROTOCOLS: Readonly<Record<AiProviderKind, AiProtocol>> = { openai, gemini, ollama }
