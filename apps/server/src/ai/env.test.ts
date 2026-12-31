import { describe, expect, test } from 'bun:test'
import { loadEnv } from '../env.ts'
import { loadAiEnv } from './env.ts'

const source = (values: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [`TS_WIKI_AI_${name}`, value]))

describe('AI configuration', () => {
  test('is off unless a provider is named', () => {
    expect(loadAiEnv({})).toBeNull()
    expect(loadAiEnv(source({ API_KEY: 'sk', MODEL: 'm' }))).toBeNull()
    expect(loadEnv({ JWT_SECRET: 'x'.repeat(32) }).ai).toBeNull()
  })

  test('reads the public prefix', () => {
    const env = loadEnv({ JWT_SECRET: 'x'.repeat(32), KAWAII_WIKI_AI_PROVIDER: 'ollama', KAWAII_WIKI_AI_MODEL: 'llama' })
    expect(env.ai).toMatchObject({ chat: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'llama' }, embedding: null, retentionDays: 30 })
  })

  test('refuses what would not work or not be safe', () => {
    const refused: Array<Record<string, string>> = [
      { PROVIDER: 'other', MODEL: 'm' },
      { PROVIDER: 'openai', API_KEY: 'sk' },
      { PROVIDER: 'openai', MODEL: 'm' },
      { PROVIDER: 'gemini', MODEL: 'm' },
      { PROVIDER: 'openai', MODEL: 'm', BASE_URL: 'ftp://x' },
      { PROVIDER: 'openai', MODEL: 'm', BASE_URL: 'https://user:pass@x' },
      { PROVIDER: 'openai', MODEL: 'm', BASE_URL: 'https://x/v1?key=sk' },
      { PROVIDER: 'ollama', MODEL: 'm', LOCAL_ONLY: 'true', FORWARDS_TO_CLOUD: 'true' },
      { PROVIDER: 'ollama', MODEL: 'big:120b-cloud', LOCAL_ONLY: 'true' },
      { PROVIDER: 'ollama', MODEL: 'm', EMBEDDING_MODEL: 'e:cloud', LOCAL_ONLY: 'true' },
      { PROVIDER: 'ollama', MODEL: 'm', TIMEOUT_SECONDS: '-1' },
    ]
    for (const values of refused) {
      expect(() => loadAiEnv(source(values))).toThrow()
    }
  })

  test('never hands the key of one server to another', () => {
    const chat = { PROVIDER: 'openai', MODEL: 'm', API_KEY: 'sk-chat', EMBEDDING_MODEL: 'e' }
    expect(loadAiEnv(source(chat))!.embedding).toMatchObject({ apiKey: 'sk-chat', baseUrl: 'https://api.openai.com/v1' })
    expect(loadAiEnv(source({ ...chat, EMBEDDING_PROVIDER: 'ollama' }))!.embedding).toMatchObject({ kind: 'ollama', apiKey: null })
    expect(loadAiEnv(source({ ...chat, EMBEDDING_BASE_URL: 'http://embed.internal/v1' }))!.embedding!.apiKey).toBeNull()
    expect(() => loadAiEnv(source({ ...chat, EMBEDDING_PROVIDER: 'gemini' }))).toThrow(/EMBEDDING_API_KEY/)
  })
})
