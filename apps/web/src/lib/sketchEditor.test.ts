import { afterEach, describe, expect, test, vi } from 'vitest'
import { openSketch } from './sketchEditor'

interface Element {
  readonly type: string
}

interface Given {
  readonly initialData: { readonly elements: readonly Element[] } | null
  onPaste(data: { elements?: readonly Element[] }): boolean
  onChange(elements: readonly Element[]): void
  excalidrawAPI(api: unknown): void
}

const library = vi.hoisted(() => ({ props: null as unknown, scene: [] as unknown[] }))

vi.mock('react-dom/client', () => ({
  createRoot: () => ({ render: (element: { props: unknown }) => { library.props = element.props }, unmount: () => {} }),
}))
vi.mock('@excalidraw/excalidraw', () => ({
  Excalidraw: () => null,
  exportToBlob: vi.fn(),
  getSceneVersion: () => 0,
  loadFromBlob: async () => ({ elements: library.scene, files: {}, appState: {} }),
}))

/** An element of these kinds is drawn as a frame that runs the HTML that it carries. */
const frames = [{ type: 'iframe', customData: { generationData: { status: 'done', html: '<script></script>' } } }, { type: 'embeddable' }]
const types = (elements: readonly Element[] | undefined): string[] => (elements ?? []).map(({ type }) => type)

describe('the sketch editor', () => {
  afterEach(() => { vi.useRealTimers() })

  test('lets no frame into a drawing, from a file, a paste or anywhere else', async () => {
    vi.useFakeTimers()
    library.scene = [{ type: 'rectangle' }, ...frames]
    const editor = await openSketch(document.createElement('div'), { source: new Blob(['x']), language: 'en', dark: false })
    const given = library.props as Given
    expect(types(given.initialData?.elements)).toEqual(['rectangle'])

    const pasted: { elements?: readonly Element[] } = { elements: [...frames, { type: 'text' }] }
    expect(given.onPaste(pasted)).toBe(true)
    expect(types(pasted.elements)).toEqual(['text'])

    const updateScene = vi.fn()
    given.excalidrawAPI({ updateScene, refresh: () => {}, getSceneElements: () => [] })
    given.onChange([{ type: 'arrow' }])
    expect(updateScene).not.toHaveBeenCalled()
    given.onChange([{ type: 'arrow' }, ...frames])
    expect(updateScene).toHaveBeenCalledWith({ elements: [{ type: 'arrow' }] })
    editor.destroy()
  })
})
