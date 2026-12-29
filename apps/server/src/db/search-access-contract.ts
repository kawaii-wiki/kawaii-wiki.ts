/** Search must not show, in hits or in counts, what the reader may not see. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { SearchIndexer, SearchRequest } from '../services/search.ts'

const request: Required<SearchRequest> = { limit: 5, offset: 0, filters: {}, scope: 'all', sort: 'relevance' }

const page = (id: string, path: string, content: string) => ({
  id, path, title: id, description: '', content, renderedHtml: '', toc: '[]', labels: '[]',
  status: 'verified' as const, spaceKey: 'docs', createdAt: 1, updatedAt: 1,
})

export interface SearchFixture {
  insertPages(rows: ReturnType<typeof page>[]): Promise<unknown>
  insertComment(row: { id: string; pageId: string; path: string; body: string; createdAt: number; updatedAt: number }): Promise<unknown>
}

/** More hidden pages than a query considers, all better matches than the one that may be read. */
export const seedSearchAccess = async (indexer: SearchIndexer, fixture: SearchFixture): Promise<void> => {
  const hidden = Array.from({ length: 120 }, (_, index) => page(`hidden-${index}`, `secret/${index}`, 'Sharedterm zq'))
  const rows = [...hidden, page('open', 'docs/open', `Sharedterm zq ${'filler '.repeat(200)}`)]
  await fixture.insertPages(rows)
  await fixture.insertComment({ id: 'comment', pageId: 'open', path: 'docs/open', body: 'Remarkterm xj', createdAt: 1, updatedAt: 1 })
  for (const { id } of rows) await indexer.indexPageById(id)
}

export const checkSearchAccess = async (indexer: SearchIndexer, terms: { shared: string; comment: string }): Promise<void> => {
  const reader = { readablePaths: ['docs/open'] }
  const found = await indexer.search(terms.shared, request, reader)
  expect(found).toMatchObject({ total: 1, hasMore: false })
  expect(found.hits.map((hit) => hit.path)).toEqual(['docs/open'])
  expect(await indexer.search(terms.shared, request, { readablePaths: [] })).toMatchObject({ total: 0, hits: [] })

  expect((await indexer.search(terms.comment, request, reader)).hits).toMatchObject([{ kind: 'comment' }])
  expect(await indexer.search(terms.comment, { ...request, scope: 'page' }, reader)).toMatchObject({ total: 0, hits: [] })
  expect((await indexer.search(terms.shared, { ...request, scope: 'page' }, reader)).hits).toMatchObject([{ kind: 'page' }])
  expect(await indexer.search(terms.comment, { ...request, scope: 'uncommented' }, reader)).toMatchObject({ total: 0, hits: [] })
  expect((await indexer.search(terms.shared, { ...request, scope: 'uncommented' }, reader)).hits).toMatchObject([{ kind: 'page' }])
}
