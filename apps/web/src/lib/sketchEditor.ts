/**
 * Excalidraw is a React component, which gets an element of its own. This file
 * and what it imports are loaded only when somebody draws.
 *
 * Nothing leaves the browser: no library of shapes from the web, no embedded
 * pages, no AI service, and fonts are served by the wiki.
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
      ? { elements: source.elements, files: source.files, appState: { viewBackgroundColor: source.appState.viewBackgroundColor }, scrollToContent: true }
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
