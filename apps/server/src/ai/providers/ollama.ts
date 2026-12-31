/** A local Ollama server. */
import type { AiEndpoint } from '../env.ts'
import type { AiProtocol } from './index.ts'
import { count, list, record, textOf, vectorsOf } from './shapes.ts'

const authorization = ({ apiKey }: AiEndpoint): Record<string, string> =>
  apiKey ? { authorization: `Bearer ${apiKey}` } : {}

export const ollama: AiProtocol = {
  async generate(send, endpoint, { system, messages, maxOutputTokens }) {
    const answer = record(await send('/api/chat', authorization(endpoint), {
      model: endpoint.model,
      messages: [{ role: 'system', content: system }, ...messages],
      stream: false,
      options: { num_predict: maxOutputTokens },
    }))
    return {
      text: textOf(record(answer.message).content),
      truncated: answer.done_reason === 'length',
      inputTokens: count(answer.prompt_eval_count),
      outputTokens: count(answer.eval_count),
    }
  },

  async embed(send, endpoint, texts) {
    const answer = record(await send('/api/embed', authorization(endpoint), { model: endpoint.model, input: texts }))
    return {
      vectors: vectorsOf(list(answer.embeddings), texts.length),
      inputTokens: count(answer.prompt_eval_count),
    }
  },
}
