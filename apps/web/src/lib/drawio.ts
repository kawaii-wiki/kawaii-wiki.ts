/**
 * The Draw.io editor in a frame, spoken to with its JSON protocol
 * (https://www.drawio.com/docs/reference/embed-mode/). The diagram is sent to
 * the host that an administrator named, and messages are only taken from it.
 */
import type { DiagramEditor, DiagramEditorOptions } from './diagramEditor'

export interface DrawioOptions extends DiagramEditorOptions {
  readonly url: string
  readonly title: string
  /** Keeps the diagram. The editor closes when this succeeds. */
  readonly onSave: (png: Blob) => Promise<void>
  readonly onExit: () => void
}

export const drawioFrameUrl = (address: string, options: Pick<DrawioOptions, 'language' | 'dark'>): URL => {
  const url = new URL(address)
  url.search = new URLSearchParams({
    embed: '1',
    proto: 'json',
    spin: '1',
    libraries: '1',
    noSaveBtn: '1',
    saveAndExit: '1',
    // No services of others, such as to make PDF files.
    stealth: '1',
    lang: options.language,
    ...(options.dark ? { dark: '1' } : {}),
  }).toString()
  return url
}

export const pngOfDataUrl = (value: unknown): Blob | null => {
  const match = typeof value === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(value) : null
  if (!match) return null
  const bytes = Uint8Array.from(atob(match[1]!), (character) => character.charCodeAt(0))
  return new Blob([bytes], { type: 'image/png' })
}

const dataUrlOf = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

const messageOf = (data: unknown): Record<string, unknown> | null => {
  if (typeof data !== 'string') return null
  try {
    const parsed = JSON.parse(data) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

export const openDrawio = async (host: HTMLElement, options: DrawioOptions): Promise<DiagramEditor> => {
  const url = drawioFrameUrl(options.url, options)
  const source = options.source ? await dataUrlOf(options.source) : ''
  const frame = document.createElement('iframe')
  frame.title = options.title
  frame.className = 'h-full w-full border-0'
  // Its own origin keeps its settings in the browser; it cannot move this page away.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads')
  frame.referrerPolicy = 'no-referrer'
  let changed = false
  let exit = false
  const send = (message: Record<string, unknown>): void => frame.contentWindow?.postMessage(JSON.stringify(message), url.origin)

  const receive = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== url.origin) return
    const message = messageOf(event.data)
    if (message?.event === 'init') send({ action: 'load', xml: source, title: options.title })
    else if (message?.event === 'save') {
      exit = message.exit === true
      changed = true
      send({ action: 'export', format: 'xmlpng', xml: message.xml, spinKey: 'saving' })
    } else if (message?.event === 'export') {
      const png = pngOfDataUrl(message.data)
      send({ action: 'spinner', show: false })
      if (!png) return
      void options.onSave(png).then(() => {
        changed = false
        send({ action: 'status', modified: false })
        if (exit) options.onExit()
      }).catch(() => undefined)
    } else if (message?.event === 'exit') {
      changed = message.modified === true
      options.onExit()
    } else if (message?.event === 'load') {
      // Changes are told with `exit`; until then, assume there may be some.
      changed = true
    }
  }
  window.addEventListener('message', receive)
  frame.src = url.href
  host.replaceChildren(frame)

  return {
    changed: () => changed,
    destroy() {
      window.removeEventListener('message', receive)
      frame.remove()
    },
  }
}
