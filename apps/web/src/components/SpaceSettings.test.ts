import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { SpaceView } from '@/lib/api'
import { spaceView } from '@/test/spaces'
import SpaceSettings from './SpaceSettings.vue'

const api = vi.hoisted(() => ({
  spaceMembers: vi.fn(),
  spaceCandidates: vi.fn(),
  updateSpace: vi.fn(),
}))
const confirm = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: api }))
vi.mock('@/composables/useDialogs', () => ({ useDialogs: () => ({ confirm }) }))

const open = async (changes: Partial<SpaceView> = {}) => {
  const wrapper = mount(SpaceSettings, {
    props: { space: spaceView('team', { name: 'Team', role: 'full', ...changes }) },
    global: { plugins: [createPinia()] },
  })
  await flushPromises()
  const publicLinks = () => wrapper.get<HTMLInputElement>('form input[type="checkbox"]')
  return {
    publicLinks,
    choose: (access: string) => wrapper.get(`input[type="radio"][value="${access}"]`).setValue(true),
    rename: (name: string) => wrapper.get('#space-settings-name').setValue(name),
    /** The question that was asked, and what was sent. */
    async save(): Promise<{ question: string | undefined; sent: Record<string, unknown> }> {
      await wrapper.get('form').trigger('submit')
      await flushPromises()
      return { question: confirm.mock.lastCall?.[0].message, sent: api.updateSpace.mock.lastCall?.[1] }
    },
  }
}

describe('SpaceSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    confirm.mockResolvedValue(true)
    api.spaceMembers.mockResolvedValue([])
    api.spaceCandidates.mockResolvedValue([])
  })

  test('closing the space turns public links off, and says so first', async () => {
    const { choose, publicLinks, save } = await open()
    expect(publicLinks().element.checked).toBe(true)
    await choose('members')
    expect(publicLinks().element.checked).toBe(false)
    const { question, sent } = await save()
    expect(question).toContain('Public links to its pages stop opening.')
    expect(sent).toMatchObject({ access: 'members', publicSharing: false })
  })

  test('public links stay on only when somebody ticks them again', async () => {
    const { choose, publicLinks, save } = await open()
    await choose('members')
    await publicLinks().setValue(true)
    const { question, sent } = await save()
    expect(question).toContain('Whoever has a public link to one of its pages can still open that page.')
    expect(sent).toMatchObject({ access: 'members', publicSharing: true })
  })

  test('thinking better of closing leaves public links as they were, and other changes do not send them', async () => {
    const { choose, publicLinks, rename, save } = await open()
    await choose('members')
    await choose('site')
    expect(publicLinks().element.checked).toBe(true)
    await rename('Crew')
    const { question, sent } = await save()
    expect(question).toBeUndefined()
    expect(sent).toMatchObject({ name: 'Crew' })
    expect(sent).not.toHaveProperty('publicSharing')
    expect(sent).not.toHaveProperty('access')
  })
})
