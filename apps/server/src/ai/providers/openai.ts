/** OpenAI's Chat Completions and Embeddings, which many other servers also speak. */
import { DEFAULT_AI_BASE_URLS, type AiEndpoint } from '../env.ts'
import { AiError } from '../transport.ts'
import type { AiProtocol } from './index.ts'
import { count, list, record, textOf, vectorsOf } from './shapes.ts'

const authorization = ({ apiKey }: AiEndpoint): Record<string, string> =>
  apiKey ? { authorization: `Bearer ${apiKey}` } : {}

export const openai: AiProtocol = {
  async generate(send, endpoint, { system, messages, maxOutputTokens }) {
    const isOpenAi = endpoint.baseUrl === DEFAULT_AI_BASE_URLS.openai
    const answer = record(await send('/chat/completions', authorization(endpoint), {
      model: endpoint.model,
      messages: [{ role: 'system', content: system }, ...messages],
      // OpenAI names the limit differently from the servers that copy its older interface.
      ...(isOpenAi ? { max_completion_tokens: maxOutputTokens, store: false } : { max_tokens: maxOutputTokens }),
    }))
    const choice = record(list(answer.choices)[0])
    if (choice.finish_reason === 'content_filter') throw new AiError('blocked')
    const usage = record(answer.usage)
    return {
      text: textOf(record(choice.message).content ?? (choice.finish_reason === 'length' ? '' : null)),
      truncated: choice.finish_reason === 'length',
      inputTokens: count(usage.prompt_tokens),
      outputTokens: count(usage.completion_tokens),
    }
  },

  async embed(send, endpoint, texts) {
    const answer = record(await send('/embeddings', authorization(endpoint), { model: endpoint.model, input: texts }))
    const ordered = [...list(answer.data)].map(record).sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
    return {
      vectors: vectorsOf(ordered.map(({ embedding }) => embedding), texts.length),
      inputTokens: count(record(answer.usage).prompt_tokens),
    }
  },
}
