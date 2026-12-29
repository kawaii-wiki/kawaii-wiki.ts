import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Api, type PublicUser } from '@/lib/api'
import { hasText } from '@/lib/commentDrafts'
import { useAuth } from '@/stores/auth'
import { usePageComments } from './usePageComments'

describe('unsent comments', () => {
  let scopes: EffectScope[] = []
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.spyOn(Api, 'comments').mockRejectedValue(new Error('offline'))
  })
  afterEach(() => {
    for (const scope of scopes) scope.stop()
    scopes = []
    vi.restoreAllMocks()
  })

  const signIn = (id: string): void => { useAuth().user = { id, role: 'viewer' } as PublicUser }
  /** What a view does while it is on the screen. */
  const openView = (path = ref('docs/deploy')) => {
    const scope = effectScope()
    scopes.push(scope)
    return { path, comments: scope.run(() => usePageComments(path))!, leave: () => scope.stop() }
  }
  const draft = { text: 'Is this right?', people: new Map() }
  const place = { blockId: 'p-1', exact: 'ten minutes' }

  test('are still there in the next view of the page, for the same person', () => {
    signIn('ana')
    const editor = openView()
    editor.comments.drafts.set('editor', draft)
    editor.comments.beginAt(place)
    editor.leave()

    const { comments } = openView()
    expect(comments.drafts.get('editor')).toEqual(draft)
    expect(comments.begunAt()).toEqual(place)
    expect(openView(ref('docs/other')).comments.drafts.size).toBe(0)
    signIn('bo')
    expect(comments.drafts.size).toBe(0)
    expect(comments.begunAt()).toBeNull()
  })

  test('are not asked for where a rule hides the comments', async () => {
    const policy = { mode: 'authenticated', visible: false, writable: true, groupKey: null, manageable: false, archived: false } as const
    vi.mocked(Api.comments).mockResolvedValue({ comments: [], policy })
    const { comments } = openView(ref('docs/hidden'))
    await vi.waitFor(() => expect(comments.loadedPath.value).toBe('docs/hidden'))
    expect(comments.policy.value.writable).toBe(false)
  })

  test('go along when the page is moved', async () => {
    signIn('cleo')
    const { path, comments } = openView()
    comments.drafts.set('page', draft)
    comments.moveDrafts('docs/release')
    path.value = 'docs/release'
    await nextTick()
    expect(hasText(comments.drafts.get('page'))).toBe(true)
    expect(openView().comments.drafts.size).toBe(0)
  })
})
