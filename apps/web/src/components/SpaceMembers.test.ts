import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { spaceView } from '@/test/spaces'
import SpaceMembers from './SpaceMembers.vue'

const api = vi.hoisted(() => ({
  spaceMembers: vi.fn(),
  spaceCandidates: vi.fn(),
  setSpaceMember: vi.fn(),
  removeSpaceMember: vi.fn(),
}))
const confirm = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ Api: api }))
vi.mock('@/composables/useDialogs', () => ({ useDialogs: () => ({ confirm }) }))

const ada = { subjectType: 'user', subjectId: 'u1', name: 'Ada', role: 'full', active: true } as const
const open = async () => {
  const wrapper = mount(SpaceMembers, {
    props: { space: spaceView('team', { name: 'Team', access: 'members', role: 'full' }) },
    global: { plugins: [createPinia()] },
  })
  await flushPromises()
  return wrapper
}
const optionsOf = (wrapper: Awaited<ReturnType<typeof open>>, selector: string): string[] =>
  wrapper.get(selector).findAll('option').map((option) => option.text())

describe('SpaceMembers', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    confirm.mockResolvedValue(true)
    api.spaceMembers.mockResolvedValue([ada])
    api.spaceCandidates.mockResolvedValue([
      { subjectType: 'group', subjectId: 'editors', name: 'Editors' },
      { subjectType: 'user', subjectId: 'u2', name: 'Grace' },
    ])
  })

  test('adds a group with a role and tells that access changed', async () => {
    const wrapper = await open()
    await wrapper.get('#space-new-member').setValue('group:editors')
    await wrapper.get('#space-new-role').setValue('editor')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(api.setSpaceMember).toHaveBeenCalledWith('team', { subjectType: 'group', subjectId: 'editors' }, 'editor')
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })

  test('never offers full access for everyone', async () => {
    const wrapper = await open()
    await wrapper.get('#space-new-role').setValue('full')
    await wrapper.get('#space-new-member').setValue('everyone:')
    expect(optionsOf(wrapper, '#space-new-role')).toEqual(['Viewer', 'Can edit'])
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(api.setSpaceMember).toHaveBeenCalledWith('team', { subjectType: 'everyone', subjectId: null }, 'viewer')
  })

  test('shows why the last administrator cannot be removed, with the role unchanged', async () => {
    api.setSpaceMember.mockRejectedValue(new Error('A space needs at least one person with full access.'))
    const wrapper = await open()
    const role = wrapper.get<HTMLSelectElement>('select[aria-label="Role of Ada"]')
    await role.setValue('viewer')
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('at least one person with full access')
    expect(api.spaceMembers).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('changed')).toBeUndefined()
  })

  test('asks before it removes somebody', async () => {
    confirm.mockResolvedValue(false)
    const wrapper = await open()
    await wrapper.get('button[aria-label="Remove Ada"]').trigger('click')
    await flushPromises()
    expect(api.removeSpaceMember).not.toHaveBeenCalled()
  })
})
