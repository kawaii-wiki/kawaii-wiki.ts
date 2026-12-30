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
