/** The visual editor before and after the settings of the site have come. */
import { flushPromises, mount } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import { defaultMarkdownFeatureSettings, type MarkdownFeatureSettings } from '@/lib/markdownEnhance'
import VisualEditor from './VisualEditor.vue'

const settings = vi.hoisted(() => ({ load: vi.fn() }))

// In tests the settings are not asked of a server, so their arrival is played here.
vi.mock('@/lib/markdownEnhance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/markdownEnhance')>()
  return { ...actual, loadMarkdownFeatureSettings: settings.load }
})

/** A table, a label and formulas: what could be changed by its tools, by keyboard and by typing. */
const BLOCKS = 'State :status[Draft]\n\n| a |\n| --- |\n| b |\n'

const PAGE = 'Intro\n\n$$\nE = mc^2 % mass-energy\n\\quad (1)\n$$\n\n${}_{n}C_{k}$\n'

test('cannot be changed before the settings are here, and then keeps the formulas of the page', async () => {
  let answer!: (loaded: MarkdownFeatureSettings) => void
  settings.load.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  const wrapper = mount(VisualEditor, { props: { modelValue: PAGE }, attachTo: document.body })
  const editor = wrapper.get<HTMLElement>('.visual-editor')
  expect(editor.attributes('contenteditable')).toBe('false')

  answer({ ...defaultMarkdownFeatureSettings, enableMath: true })
  await flushPromises()
  expect(editor.attributes('contenteditable')).toBe('true')
  editor.element.querySelector('p')!.textContent = 'Intro edited'
  await editor.trigger('input')
  expect(wrapper.emitted('update:modelValue')!.at(-1)![0]).toBe(PAGE.replace('Intro', 'Intro edited'))
})

test('stays read-only and says why when the settings cannot be loaded, until a retry brings them', async () => {
  settings.load.mockResolvedValue(null)
  const wrapper = mount(VisualEditor, { props: { modelValue: BLOCKS }, attachTo: document.body })
  await flushPromises()
  const editor = wrapper.get<HTMLElement>('.visual-editor')
  expect(editor.attributes()).toMatchObject({ contenteditable: 'false', 'aria-readonly': 'true' })
  expect(wrapper.get('[role="alert"]').text()).toContain('could not be loaded')

  // Neither the tools of a table nor a label can be used.
  const range = document.createRange()
  range.setStart(editor.element.querySelector('td')!.firstChild!, 0)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
  const label = editor.element.querySelector<HTMLElement>('.kw-status')!
  label.click()
  label.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
  await flushPromises()
  expect(wrapper.find('.block-tools').exists()).toBe(false)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(editor.element.querySelector('.kw-status')).not.toBeNull()
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()

  settings.load.mockResolvedValue({ ...defaultMarkdownFeatureSettings })
  await wrapper.get('[role="alert"] button').trigger('click')
  await flushPromises()
  expect(editor.attributes('contenteditable')).toBe('true')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})
