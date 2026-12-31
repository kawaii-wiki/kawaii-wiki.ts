/** Google's Gemini API. The key travels in a header, never in the address. */
import type { AiEndpoint } from '../env.ts'
import { AiError } from '../transport.ts'
import type { AiProtocol } from './index.ts'
import { count, list, record, textOf, vectorsOf } from './shapes.ts'

const authorization = ({ apiKey }: AiEndpoint): Record<string, string> =>
  apiKey ? { 'x-goog-api-key': apiKey } : {}

const modelName = (model: string): string => `models/${model.replace(/^models\//, '')}`

export const gemini: AiProtocol = {
  async generate(send, endpoint, { system, messages, maxOutputTokens }) {
    const answer = record(await send(`/${modelName(endpoint.model)}:generateContent`, authorization(endpoint), {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })),
      generationConfig: { maxOutputTokens },
    }))
    const candidate = record(list(answer.candidates)[0])
    const reason = candidate.finishReason
    // A blocked question has no candidate; a blocked answer says why it ended.
    if (record(answer.promptFeedback).blockReason || (reason && reason !== 'STOP' && reason !== 'MAX_TOKENS')) {
      throw new AiError('blocked')
    }
    const parts = list(record(candidate.content).parts).map(record).filter((part) => !part.thought && typeof part.text === 'string')
    const usage = record(answer.usageMetadata)
    return {
      // Thinking can use up the whole limit and leave no text.
      text: textOf(parts.length || reason === 'MAX_TOKENS' ? parts.map(({ text }) => text).join('') : null),
      truncated: reason === 'MAX_TOKENS',
      inputTokens: count(usage.promptTokenCount),
      outputTokens: count(usage.candidatesTokenCount),
    }
  },

  async embed(send, endpoint, texts) {
    const model = modelName(endpoint.model)
    const answer = record(await send(`/${model}:batchEmbedContents`, authorization(endpoint), {
      requests: texts.map((text) => ({ model, content: { parts: [{ text }] } })),
    }))
    return {
      vectors: vectorsOf(list(answer.embeddings).map((embedding) => record(embedding).values), texts.length),
      inputTokens: null,
    }
  },
}
