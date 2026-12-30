/**
 * Excalidraw is a React component, which gets an element of its own. This file
 * and what it imports are loaded only when somebody draws.
 *
 * Nothing leaves the browser: no library of shapes from the web, no embedded
 * pages, no AI service, and fonts are served by the wiki.
 *
 * A sketch is a file that anyone may have made, and Excalidraw draws an
 * `iframe` element as a frame that runs the HTML it carries, whatever
 * `validateEmbeddable` says. No element that is a frame is let into the
 * drawing: not from the file, not from the clipboard, not from anything else.
 */
import '@excalidraw/excalidraw/index.css'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import type { DiagramEditor, DiagramEditorOptions } from './diagramEditor'

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string
  }
}

const isFrame = (element: { readonly type: string }): boolean => element.type === 'iframe' || element.type === 'embeddable'

const withoutFrames = <T extends { readonly type: string }>(elements: readonly T[]): T[] => elements.filter((element) => !isFrame(element))

export const openSketch = async (host: HTMLElement, options: DiagramEditorOptions): Promise<DiagramEditor> => {
  // Set before the library looks for its fonts.
  window.EXCALIDRAW_ASSET_PATH = new URL(`${import.meta.env.BASE_URL}excalidraw/`, window.location.origin).href
  const { Excalidraw, exportToBlob, getSceneVersion, loadFromBlob } = await import('@excalidraw/excalidraw')
  const source = options.source ? await loadFromBlob(options.source, null, null) : null

  let api: ExcalidrawImperativeAPI | null = null
  const sceneVersion = (): number => (api ? getSceneVersion(api.getSceneElements()) : 0)
  let opened: number | null = null
  const root = createRoot(host)
  let refresh: ReturnType<typeof setTimeout> | undefined
  root.render(createElement(Excalidraw, {
    initialData: source
      ? { elements: withoutFrames(source.elements), files: source.files, appState: { viewBackgroundColor: source.appState.viewBackgroundColor }, scrollToContent: true }
      : null,
    excalidrawAPI: (value: ExcalidrawImperativeAPI) => {
      api = value
      // The dialog moves while it opens, so the editor has to measure its place again.
      refresh = setTimeout(() => {
        value.refresh()
        opened = sceneVersion()
      }, 250)
    },
    langCode: options.language === 'ja' ? 'ja-JP' : 'en',
    theme: options.dark ? 'dark' : 'light',
    autoFocus: true,
    aiEnabled: false,
    validateEmbeddable: false,
    // Pasted elements are taken from this object, so frames are left out of it.
    onPaste: (data: { elements?: readonly { readonly type: string }[] }) => {
      if (data.elements) data.elements = withoutFrames(data.elements)
      return true
    },
    // Whatever else adds to the drawing, such as a dropped file or a library, is seen here
    // before the browser has had a turn to load what a frame holds.
    onChange: (elements: ReturnType<ExcalidrawImperativeAPI['getSceneElements']>) => {
      if (api && elements.some(isFrame)) api.updateScene({ elements: withoutFrames(elements) })
    },
    UIOptions: { canvasActions: { export: false, saveToActiveFile: false, toggleTheme: false } },
  }))

  return {
    changed: () => opened !== null && sceneVersion() !== opened,
    async save() {
      const current = api as ExcalidrawImperativeAPI | null
      const elements = current?.getSceneElements() ?? []
      if (!current || !elements.length) return null
      return exportToBlob({
        elements,
        files: current.getFiles(),
        // The picture carries the sketch, so that it can be edited again.
        appState: { ...current.getAppState(), exportEmbedScene: true, exportBackground: true, exportWithDarkMode: false },
        exportPadding: 10,
        mimeType: 'image/png',
      })
    },
    destroy() {
      clearTimeout(refresh)
      root.unmount()
    },
  }
}
