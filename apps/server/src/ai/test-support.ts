/**
 * A stand-in for the providers, speaking their three wire formats on this
 * machine. No test talks to a real provider.
 */
export interface SeenRequest {
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: Record<string, unknown>
}

/** Words that mean the same for the stand-in, so that it can "find by meaning". */
const CONCEPTS: ReadonlyArray<readonly string[]> = [
  ['car', 'automobile', 'vehicle'],
  ['cat', 'feline', 'kitten'],
  ['salary', 'payroll', 'wages'],
  ['holiday', 'vacation', 'leave'],
]

export const fakeVector = (text: string): number[] => {
  const words = text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const vector = CONCEPTS.map((concept) => words.filter((word) => concept.includes(word)).length * 10)
  // What no concept covers still differs from text to text.
  return [...vector, 1 + (words.length % 3)]
}

export interface FakeProvider {
  /** The address of the server, without a path. */
  readonly url: string
  readonly requests: SeenRequest[]
  /** The text that the next generations answer with. */
  reply: string
  /** Runs while a generation is being answered, to change the wiki meanwhile. */
  during: (request: SeenRequest) => void | Promise<void>
  /** Answers every request with this status and body instead. */
  failure: { status: number; body: string } | null
  generations(): SeenRequest[]
  /** Everything that was sent, for looking for text that must not have been. */
  sent(): string
  stop(): void
}

const isGeneration = ({ path }: SeenRequest): boolean => /chat\/completions|:generateContent|\/api\/chat/.test(path)

export const startFakeProvider = (): FakeProvider => {
  const requests: SeenRequest[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const seen: SeenRequest = {
        path: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
        body: await request.json() as Record<string, unknown>,
      }
      requests.push(seen)
      if (provider.failure) return new Response(provider.failure.body, { status: provider.failure.status })
      if (isGeneration(seen)) await provider.during(seen)
      const { path, body } = seen
      if (path.endsWith('/chat/completions')) {
        return Response.json({
          choices: [{ message: { role: 'assistant', content: provider.reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        })
      }
      if (path.endsWith('/embeddings')) {
        const input = body.input as string[]
        return Response.json({ data: input.map((text, index) => ({ index, embedding: fakeVector(text) })), usage: { prompt_tokens: 3 } })
      }
      if (path.endsWith(':generateContent')) {
        return Response.json({
          candidates: [{ content: { role: 'model', parts: [{ text: provider.reply }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 },
        })
      }
      if (path.endsWith(':batchEmbedContents')) {
        const items = body.requests as Array<{ content: { parts: Array<{ text: string }> } }>
        return Response.json({ embeddings: items.map(({ content }) => ({ values: fakeVector(content.parts[0]!.text) })) })
      }
      if (path === '/api/chat') {
        return Response.json({ message: { role: 'assistant', content: provider.reply }, done_reason: 'stop', prompt_eval_count: 11, eval_count: 7 })
      }
      if (path === '/api/embed') return Response.json({ embeddings: (body.input as string[]).map(fakeVector), prompt_eval_count: 3 })
      return new Response('not found', { status: 404 })
    },
  })
  const provider: FakeProvider = {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    reply: 'An answer [1].',
    during: () => {},
    failure: null,
    generations: () => requests.filter(isGeneration),
    sent: () => JSON.stringify(requests.map(({ body }) => body)),
    stop: () => { server.stop(true) },
  }
  return provider
}
