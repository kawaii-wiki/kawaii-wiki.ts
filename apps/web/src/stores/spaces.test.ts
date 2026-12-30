import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { PublicUser, SpaceView } from '@/lib/api'
import { spaceView } from '@/test/spaces'
import { useAuth } from './auth'
import { useSpaces } from './spaces'

const api = vi.hoisted(() => ({ spaces: vi.fn() }))
vi.mock('@/lib/api', () => ({ Api: api }))

const PERSONAL = '~0123456789abcdef'
const signIn = (role: PublicUser['role'], id = 'u1'): void => {
  useAuth().user = { id, role } as PublicUser
}
const withSpaces = (...list: SpaceView[]) => {
  const spaces = useSpaces()
  spaces.list = list
  return spaces
}

describe('spaces store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.resetAllMocks()
  })

  test('offers editing where the site role or the role in the space allows it', () => {
    signIn('viewer')
    const spaces = withSpaces(spaceView('docs'), spaceView('team', { access: 'members', role: 'editor' }))
    expect(['docs/a', 'team/a', 'new/a'].map(spaces.canEditAt)).toEqual([false, true, false])
    expect(spaces.canEditSomewhere).toBe(true)
    expect(spaces.editable.map(({ key }) => key)).toEqual(['team'])

    signIn('editor')
    expect(['docs/a', 'team/a', 'new/a'].map(spaces.canEditAt)).toEqual([true, true, true])
  })

  test('does not offer editing with the site role alone in a closed or archived space', () => {
    signIn('editor')
    const spaces = withSpaces(
      spaceView('team', { access: 'members', role: 'viewer' }),
      spaceView('old', { state: 'archived', role: 'full' }),
    )
    expect(['team/a', 'old/a', `${PERSONAL}/a`].map(spaces.canEditAt)).toEqual([false, false, false])
  })

  test('knows whose list it holds', async () => {
    api.spaces.mockResolvedValue([spaceView('docs')])
    const spaces = useSpaces()
    expect(spaces.loaded).toBe(false)
    await spaces.refresh()
    expect(spaces.loaded).toBe(true)

    signIn('viewer')
    expect(spaces.loaded).toBe(false)
    await spaces.refresh()
    expect(spaces.loaded).toBe(true)
  })

  test('forgets the spaces when the server does not answer with any', async () => {
    const spaces = withSpaces(spaceView('team', { name: 'Team' }))
    expect(spaces.nameOf('team')).toBe('Team')
    api.spaces.mockRejectedValue(new Error('Authentication required'))
    await spaces.refresh()
    expect(spaces.list).toEqual([])
    expect(spaces.nameOf('team')).toBe('team')
  })
})
