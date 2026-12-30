/** A wiki with AI turned on against the stand-in provider. */
import { loadAiEnv, type AiEnv } from '../ai/env.ts'
import { startFakeProvider, type FakeProvider } from '../ai/test-support.ts'
import { createServices } from '../db/services.ts'
import { closeWikis, createWiki, type Account, type Json, type Wiki } from './mcp-test-support.ts'

export const API_KEY = 'sk-test-only-0123456789'

export const aiEnv = (provider: Pick<FakeProvider, 'url'>, settings: Record<string, string> = {}): AiEnv => loadAiEnv({
  TS_WIKI_AI_PROVIDER: 'openai',
  TS_WIKI_AI_BASE_URL: `${provider.url}/v1`,
  TS_WIKI_AI_API_KEY: API_KEY,
  TS_WIKI_AI_MODEL: 'chat-model',
  TS_WIKI_AI_EMBEDDING_MODEL: 'embedding-model',
  TS_WIKI_AI_REQUESTS_PER_MINUTE: '1000',
  // The app's own indexer waits this long, so that only a test decides when pages are indexed.
  TS_WIKI_AI_INDEX_QUIET_SECONDS: '3600',
  ...settings,
})!

const providers: FakeProvider[] = []
export const closeAi = (): void => {
  closeWikis()
  for (const provider of providers.splice(0)) provider.stop()
}

export interface AiWiki extends Wiki {
  readonly provider: FakeProvider
  readonly admin: Account
  /** Someone who may write, but has no rights of an administrator. */
  readonly author: Account
  page(path: string, content: string, by?: Account, extra?: Json): Promise<Json>
  allow(space: string, policy?: 'off' | 'local' | 'any'): Promise<void>
  ask(by: Account, question: string, extra?: Json): Promise<{ status: number; body: Json }>
  /** Indexes what is due, without waiting for pages to settle. */
  index(): Promise<void>
  sweep(): Promise<void>
}

export const createAiWiki = async (
  { settings = {}, enabled = true, env, app = {} }: {
    settings?: Record<string, string>
    enabled?: boolean
    env?: (provider: FakeProvider) => AiEnv | null
    app?: Parameters<typeof createWiki>[1]
  } = {},
): Promise<AiWiki> => {
  const provider = startFakeProvider()
  providers.push(provider)
  const ai = env ? env(provider) : aiEnv(provider, settings)
  const wiki = createWiki((base) => ({ ...base, ai }), app)
  const background = createServices(wiki.db, { ai: ai ? { ...ai, indexQuietMs: 0 } : null })
  const admin = await wiki.account('admin')
  const author = await wiki.editor(admin, 'editor')
  if (enabled && ai) await wiki.must('PUT', '/api/admin/ai', admin.token, { enabled: true })
  return {
    ...wiki,
    provider,
    admin,
    author,
    async page(path, content, by = admin, extra = {}) {
      const { page } = await wiki.must('POST', '/api/pages', by.token, { path, title: path.split('/').at(-1), content, status: 'verified', ...extra }) as { page?: Json }
      return page ?? {}
    },
    async allow(space, policy = 'local') {
      await wiki.must('PATCH', `/api/spaces/${space}`, admin.token, { aiPolicy: policy })
    },
    ask: (by, question, extra = {}) => wiki.request('POST', '/api/ai/ask', by.token, { question, ...extra }),
    index: () => background.ai.updateIndex(),
    sweep: () => background.ai.sweep(),
  }
}
