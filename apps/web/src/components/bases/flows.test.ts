/** The settings of a form view and the automations of a Base. */
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computed, ref, shallowRef } from 'vue'
import type { ViewConfig } from '@kawaii-wiki/core'
import type { BaseState } from '@/composables/useBase'
import type { AutomationView, BaseDetail, BaseView, FormPublication } from '@/lib/api'
import BaseAutomationsDialog from './BaseAutomationsDialog.vue'
import BaseFormView from './BaseFormView.vue'

const bases = vi.hoisted(() => ({
  form: vi.fn(), openForm: vi.fn(), closeForm: vi.fn(), automations: vi.fn(), addAutomation: vi.fn(), updateAutomation: vi.fn(), removeAutomation: vi.fn(),
  list: vi.fn(), get: vi.fn(), templates: vi.fn(),
}))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), Api: { bases } }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), show: vi.fn() }) }))
enableAutoUnmount(afterEach)

const options = [{ id: 'done', name: 'Done', color: 'green' }]
const base = {
  id: 'b', name: 'Plan', lifecycle: 'active', canEdit: true, locked: false, page: { path: 'plan' },
  properties: [
    { id: 'note', name: 'Note', type: 'text', config: {} }, { id: 'state', name: 'State', type: 'status', config: { options } },
    { id: 'who', name: 'Who', type: 'person', config: {} },
  ],
} as unknown as BaseDetail
const none = { users: {}, pages: {}, files: {} }
const buttonNamed = (wrapper: VueWrapper, label: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent)?.trim() === label)
  ?? (() => { throw new Error(`No button "${label}" in ${wrapper.text()}`) })()
const press = async (wrapper: VueWrapper, label: string): Promise<void> => {
  buttonNamed(wrapper, label).click()
  await flushPromises()
}

describe('BaseFormView', () => {
  const view = { id: 'v', name: 'Ask us', type: 'form', version: 1, config: { form: { fields: [{ property: 'note' }] } } } as unknown as BaseView
  const changed = vi.fn()
  const stateOf = (dirty = false): BaseState => {
    const config = ref<ViewConfig>(view.config)
    return {
      base: shallowRef(base), view: shallowRef(view), config: computed(() => config.value), dirty: computed(() => dirty),
      changeConfig: (patch: Partial<ViewConfig>) => { config.value = { ...config.value, ...patch }; changed(patch) },
    } as unknown as BaseState
  }
  const closed: FormPublication = { canEdit: true, audience: null }

  beforeEach(() => {
    vi.resetAllMocks()
    document.body.innerHTML = ''
    bases.form.mockResolvedValue(closed)
  })

  test('opens the form for the chosen people, and shows its address', async () => {
    bases.openForm.mockResolvedValue({ canEdit: true, audience: 'public', token: 'tok', answers: 0, maxAnswers: 5, owner: 'Ann' } satisfies FormPublication)
    const wrapper = mount(BaseFormView, { attachTo: document.body, props: { state: stateOf(), editable: true } })
    await flushPromises()
    expect(wrapper.text()).toContain('Not open: nobody can send an answer yet.')
    await press(wrapper, 'Open for answers')
    await wrapper.get('input[value=public]').setValue(true)
    await wrapper.get('#form-max-answers').setValue('5')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(bases.openForm).toHaveBeenCalledWith('v', { audience: 'public', maxAnswers: 5 })
    expect(wrapper.text()).toContain('0 of 5 answers')
    expect(wrapper.get('a').attributes('href')).toBe('/_form/tok')
  })

  test('asks in the order given, always for the title, and offers only what can be asked', async () => {
    const wrapper = mount(BaseFormView, { attachTo: document.body, props: { state: stateOf(), editable: true } })
    await flushPromises()
    expect(wrapper.findAll('ol > li > div > span').map((item) => item.text())).toEqual(['Title', 'Note'])
    const add = wrapper.findAll('select').find((select) => select.text().includes('Choose a property'))!
    expect(add.findAll('option').map((option) => option.text())).toEqual(['Choose a property', 'State'])
    await press(wrapper, 'Move Note up')
    expect(changed).toHaveBeenLastCalledWith({ form: { fields: [{ property: 'note' }, { property: 'title' }] } })
    await add.setValue('state')
    expect(changed.mock.calls.at(-1)![0].form.fields.map((field: { property: string }) => field.property)).toEqual(['note', 'title', 'state'])
  })

  test('offers to open again what a change closed', async () => {
    bases.form.mockResolvedValue({ canEdit: true, audience: 'public', token: 'tok', answers: 1, maxAnswers: 5, owner: 'Ann', closed: 'changed' } satisfies FormPublication)
    const wrapper = mount(BaseFormView, { attachTo: document.body, props: { state: stateOf(), editable: true } })
    await flushPromises()
    expect(wrapper.text()).toContain('has changed since it was opened')
    await press(wrapper, 'Open again')
    expect(wrapper.get<HTMLInputElement>('input[value=public]').element.checked).toBe(true)
  })

  test('waits for unsaved questions to be saved, and tells readers only whether it is open', async () => {
    const unsaved = mount(BaseFormView, { attachTo: document.body, props: { state: stateOf(true), editable: true } })
    await flushPromises()
    expect(buttonNamed(unsaved, 'Open for answers').disabled).toBe(true)
    unsaved.unmount()

    bases.form.mockResolvedValue({ canEdit: false, audience: 'members', closed: 'closed' } satisfies FormPublication)
    const reader = mount(BaseFormView, { attachTo: document.body, props: { state: stateOf(), editable: false } })
    await flushPromises()
    expect(reader.text()).toContain('This form takes no answers now.')
    expect(reader.findAll('button')).toHaveLength(0)
    expect(reader.find('ol').exists()).toBe(false)
  })
})

describe('BaseAutomationsDialog', () => {
  const automation: AutomationView = {
    id: 'a', name: 'Close', enabled: true, owner: { id: 'u', name: 'Ann' }, updatedAt: 0,
    trigger: { type: 'row_changed', property: 'state', value: 'done' }, actions: [{ type: 'set', property: 'note', value: 'closed' }, { type: 'webhook' }],
  }
  const open = async (locked = false): Promise<VueWrapper> => {
    const wrapper = mount(BaseAutomationsDialog, {
      attachTo: document.body, props: { open: true, base: { ...base, locked }, references: none }, global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
    })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => {
    vi.resetAllMocks()
    document.body.innerHTML = ''
    bases.automations.mockResolvedValue({
      automations: [automation],
      runs: [{ id: 'r', automation: { id: 'a', name: 'Close' }, row: { id: 'row', path: 'plan/one', title: 'One' }, status: 'failed', attempts: 1, createdAt: 0, updatedAt: 0, problem: 'forbidden' }],
    })
    bases.list.mockResolvedValue([])
    bases.updateAutomation.mockResolvedValue(automation)
  })

  test('says what each does, with whose rights, and how the runs ended', async () => {
    await open()
    const text = document.body.textContent!
    expect(text).toContain('State becomes Done → sets Note, tells the webhooks')
    expect(text).toContain('Runs with the rights of Ann')
    expect(text).toContain('Failed: the person it runs as is not allowed to')
  })

  test('switches one off, and saves an edited one with its trigger and actions', async () => {
    const wrapper = await open()
    await press(wrapper, 'Turn off Close')
    expect(bases.updateAutomation).toHaveBeenLastCalledWith('b', 'a', { enabled: false })
    await press(wrapper, 'Edit Close')
    document.querySelector('form')!.dispatchEvent(new Event('submit'))
    await flushPromises()
    expect(bases.updateAutomation).toHaveBeenLastCalledWith('b', 'a', {
      name: 'Close', enabled: true, trigger: { type: 'row_changed', property: 'state', value: 'done' },
      actions: [{ type: 'set', property: 'note', value: 'closed' }, { type: 'webhook' }],
    })
  })

  test('of a locked Base can only be switched off', async () => {
    const wrapper = await open(true)
    expect(document.body.textContent).toContain('This Base is locked.')
    expect(() => buttonNamed(wrapper, 'Edit Close')).toThrow()
    expect(() => buttonNamed(wrapper, 'New automation')).toThrow()
    expect(buttonNamed(wrapper, 'Turn off Close').disabled).toBe(false)
  })
})
