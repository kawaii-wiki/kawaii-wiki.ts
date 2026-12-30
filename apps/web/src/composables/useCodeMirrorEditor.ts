import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { autocompletion, startCompletion, type CompletionSource } from '@codemirror/autocomplete'
import type { Extension } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView } from '@codemirror/view'
import { diagramsIn, type DiagramKind } from '@kawaii-wiki/core'
import { useRichBlocks } from './useRichBlocks'
import { Api } from '@/lib/api'
import { linkPreviewToEmbedFence, markdownLinkForUrl } from '@/lib/linkPreview'

export const useCodeMirrorCommands = (currentView: () => EditorView | null) => {
  const replaceSelection = (insert: string): void => {
    const view = currentView()
    if (!view) return
    const selection = view.state.selection.main
    view.dispatch({
      changes: { from: selection.from, to: selection.to, insert },
      selection: { anchor: selection.from + insert.length },
      scrollIntoView: true,
    })
    view.focus()
  }

  const insertSnippet = (snippet: string): void => {
    const view = currentView()
    if (!view) return
    const selection = view.state.selection.main
    const prefix = selection.from > 0 && !view.state.sliceDoc(selection.from - 1, selection.from).match(/\n/) ? '\n\n' : ''
    replaceSelection(prefix + snippet)
  }

  const insertPendingLinkPreview = (url: string): void => {
    const view = currentView()
    if (!view) return
    const selection = view.state.selection.main
    const prefix = selection.from > 0 && !view.state.sliceDoc(selection.from - 1, selection.from).match(/\n/) ? '\n\n' : ''
    const fallback = `${prefix}${markdownLinkForUrl(url)}`
    const start = selection.from
    const end = start + fallback.length
    replaceSelection(fallback)
    void Api.unfurl(url).then((preview) => {
      const active = currentView()
      if (!active || active.state.sliceDoc(start, end) !== fallback) return
      const insert = `${prefix}${linkPreviewToEmbedFence(preview)}`
      active.dispatch({
        changes: { from: start, to: end, insert },
        selection: { anchor: start + insert.length },
        scrollIntoView: true,
      })
      active.focus()
    }).catch(() => undefined)
  }

  const surround = (prefix: string, suffix: string, fallback: string): void => {
    const view = currentView()
    if (!view) return
    const selection = view.state.selection.main
    const selected = view.state.sliceDoc(selection.from, selection.to) || fallback
    replaceSelection(`${prefix}${selected}${suffix}`)
  }

  const insertLinePrefix = (prefix: string, fallback: string): void => {
    const view = currentView()
    if (!view) return
    const selection = view.state.selection.main
    const line = view.state.doc.lineAt(selection.from)
    const text = view.state.sliceDoc(line.from, line.to) || fallback
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: `${prefix}${text.replace(/^#+\s*/, '')}` },
      selection: { anchor: line.from + prefix.length + text.length },
      scrollIntoView: true,
    })
    view.focus()
  }

  return { replaceSelection, insertSnippet, insertPendingLinkPreview, surround, insertLinePrefix }
}

/** The blocks of the dialogs, for an editor of Markdown source. */
export const useCodeMirrorRichBlocks = (
  currentView: () => EditorView | null,
  commands: Pick<ReturnType<typeof useCodeMirrorCommands>, 'insertSnippet' | 'replaceSelection'>,
) => {
  const mention = (): void => {
    const view = currentView()
    if (!view) return
    const { from } = view.state.selection.main
    const space = from > 0 && !/\s/.test(view.state.sliceDoc(from - 1, from)) ? ' ' : ''
    commands.replaceSelection(`${space}@`)
    startCompletion(view)
  }
  /** Changes the diagram on the line of the cursor, or draws a new one. */
  const diagram = (kind: DiagramKind): void => {
    const view = currentView()
    if (!view) return
    const { head } = view.state.selection.main
    const line = view.state.doc.lineAt(head)
    const here = diagramsIn(line.text).filter((found) => found.kind === kind)
    const found = here.find(({ from, to }) => head >= line.from + from && head <= line.from + to) ?? here[0]
    if (!found) {
      rich.open({ kind: 'diagram', diagram: kind, url: '', title: '', apply: (markdown) => commands.insertSnippet(`${markdown}\n`) })
      return
    }
    const [from, to] = [line.from + found.from, line.from + found.to]
    const written = view.state.sliceDoc(from, to)
    rich.open({
      kind: 'diagram',
      diagram: kind,
      url: found.url,
      title: found.title,
      apply: (markdown) => {
        const active = currentView()
        // Others may have edited while the diagram was drawn: find it again.
        const at = active?.state.doc.toString().indexOf(written) ?? -1
        if (!active) return
        if (at < 0) commands.insertSnippet(`${markdown}\n`)
        else active.dispatch({ changes: { from: at, to: at + written.length, insert: markdown }, selection: { anchor: at + markdown.length } })
      },
    })
  }
  const rich = useRichBlocks({ block: () => (markdown) => commands.insertSnippet(`${markdown.trimEnd()}\n`), inline: () => commands.replaceSelection, mention, diagram })
  return rich
}

export interface MarkdownEditorExtensionOptions {
  readonly completions: readonly CompletionSource[]
  readonly drop: (event: DragEvent) => boolean
  readonly paste: (event: ClipboardEvent) => boolean
  readonly extra?: readonly Extension[]
}

export const markdownEditorExtensions = (options: MarkdownEditorExtensionOptions): Extension[] => [
  basicSetup,
  markdown(),
  autocompletion({ override: [...options.completions] }),
  oneDark,
  EditorView.lineWrapping,
  EditorView.domEventHandlers({ drop: options.drop, paste: options.paste }),
  ...(options.extra ?? []),
]
