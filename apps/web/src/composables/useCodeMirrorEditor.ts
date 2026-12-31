import { basicSetup } from 'codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { autocompletion, startCompletion, type CompletionSource } from '@codemirror/autocomplete'
import { StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { EditorView } from '@codemirror/view'
import { computed, shallowRef, watch } from 'vue'
import { diagramsIn, newSyncedBlockId, type DiagramKind } from '@kawaii-wiki/core'
import { useRichBlocks } from './useRichBlocks'
import { useDialogs } from './useDialogs'
import { useSyncedEditing } from './useSyncedEditing'
import { useToast } from './useToast'
import { Api } from '@/lib/api'
import type { EditorAction } from '@/lib/editorActions'
import { t, type MessageKey } from '@/lib/i18n'
import { offerBlock, syncedAt, withdrawBlock, writeOutHere, type SyncedHere, type TextChange } from '@/lib/syncedEdit'
import { withImpact } from '@/lib/syncedImpact'
import { agreedRemoval, guardShownBlocks, setShownCounts, shownCountMarks } from '@/lib/syncedMarkers'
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

interface Place {
  readonly from: number
  readonly to: number
}

const followPlace = StateEffect.define<Place>()

/** Where the diagram that a dialog is changing stands, moved along as the text around it changes. */
const followedPlace = StateField.define<Place | null>({
  create: () => null,
  update(place, transaction) {
    const chosen = transaction.effects.find((effect) => effect.is(followPlace))
    if (chosen) return chosen.value
    return place && { from: transaction.changes.mapPos(place.from, 1), to: transaction.changes.mapPos(place.to, -1) }
  },
})

/** The place of words that the source says exactly once, or null. */
const onlyPlace = (view: EditorView, words: string): Place | null => {
  const text = view.state.doc.toString()
  const from = text.indexOf(words)
  return from >= 0 && text.indexOf(words, from + 1) < 0 ? { from, to: from + words.length } : null
}

/**
 * Where a picture that was chosen earlier is now: where it was followed to. If
 * that was lost, as when the whole source is set anew, a picture that was the
 * only one of its kind is found again. Null when it cannot be told.
 */
const placeOf = (view: EditorView, written: string, wasOnly: boolean): Place | null => {
  const followed = view.state.field(followedPlace, false)
  if (followed && view.state.sliceDoc(followed.from, followed.to) === written) return followed
  return wasOnly ? onlyPlace(view, written) : null
}

/** Making a block one that other pages can show, and ending that, from either side. */
const syncedActions = (
  currentView: () => EditorView | null,
  find: () => void,
) => {
  const dialogs = useDialogs()
  const toast = useToast()
  const synced = useSyncedEditing()
  /** What the cursor stands in, which decides what can be ended here. */
  const place = shallowRef<SyncedHere['kind'] | null>(null)
  const apply = (view: EditorView, change: TextChange, agreed = false): void => {
    view.dispatch({ changes: change, annotations: agreedRemoval.of(agreed), scrollIntoView: true })
    view.focus()
  }
  const here = (view: EditorView) => syncedAt(view.state.doc.toString(), view.state.selection.main.head)

  const offer = (): void => {
    const view = currentView()
    if (!view) return
    const { from, to } = view.state.selection.main
    const change = offerBlock(view.state.doc.toString(), from, to, t('syncedFallbackText'), newSyncedBlockId())
    if (!change) toast.error(t('syncedCannotOffer'))
    else apply(view, change)
  }

  /** Stop offering a block. Others may type while this is asked about. */
  const stopSharing = async (): Promise<void> => {
    const view = currentView()
    const found = view && here(view)
    if (!view || found?.kind !== 'source') {
      toast.error(t('syncedNotHere'))
      return
    }
    const shown = await synced?.warning([found.block.id], 'syncedImpactStop') ?? ''
    // When no other page shows it, there is nothing to ask about.
    if (shown && !await dialogs.confirm({ title: t('toolbarSyncedStop'), message: withImpact(shown, t('syncedWithdrawConfirm')), confirmLabel: t('toolbarSyncedStop'), danger: true })) return
    const active = currentView()
    const now = active && here(active)
    if (!active || now?.kind !== 'source' || now.block.id !== found.block.id) return
    synced?.accept(found.block.id)
    apply(active, withdrawBlock(active.state.doc.toString(), now.block), true)
  }

  /** Put the text of a block where it is referred to, and follow it no longer. */
  const writeOut = async (): Promise<void> => {
    const view = currentView()
    const found = view && here(view)
    if (!view || found?.kind !== 'reference') {
      toast.error(t('syncedNotHere'))
      return
    }
    const ref = { page: found.use.page, block: found.use.block }
    const answer = (await Api.syncedBlocks.resolve([ref]).catch(() => []))[0]
    if (answer?.state !== 'shown') {
      toast.error(t('syncedCannotWriteOut'))
      return
    }
    if (!await dialogs.confirm({ title: t('toolbarSyncedWriteOut'), message: t('syncedWriteOutConfirm', { title: answer.source.title }), confirmLabel: t('toolbarSyncedWriteOut') })) return
    const active = currentView()
    const now = active && here(active)
    if (active && now?.kind === 'reference' && now.use.page === ref.page && now.use.block === ref.block) {
      apply(active, writeOutHere(active.state.doc.toString(), now.use, answer.markdown))
    }
  }

  const action = (id: string, label: MessageKey, detail: MessageKey, keywords: string[], run: () => void): EditorAction =>
    ({ id, group: 'insert', label, detail, keywords: ['synced', 'sync', '同期', ...keywords], icon: '', run })
  const actions = computed(() => [
    action('synced', 'toolbarSynced', 'toolbarSyncedDetail', ['reuse', '再利用', '共有'], offer),
    action('synced-insert', 'toolbarSyncedInsert', 'toolbarSyncedInsertDetail', ['insert', '挿入'], find),
    ...(place.value === 'source' ? [action('synced-stop', 'toolbarSyncedStop', 'toolbarSyncedStopDetail', ['unsync', '解除', '共有'], () => void stopSharing())] : []),
    ...(place.value === 'reference' ? [action('synced-write-out', 'toolbarSyncedWriteOut', 'toolbarSyncedWriteOutDetail', ['unsync', '解除'], () => void writeOut())] : []),
  ])

  /** In a shared session, a change that takes a shown block away is made only after a yes. */
  const askBeforeRemoving = async (blocks: string[], transaction: Transaction): Promise<void> => {
    const shown = await synced!.warning(blocks, 'syncedImpactNow')
    if (shown && !await dialogs.confirm({ title: t('syncedRemoveTitle'), message: shown, confirmLabel: t('syncedRemoveAnyway'), danger: true })) return
    const view = currentView()
    if (!view) return
    // The change was made for the text as it was then.
    if (view.state.doc !== transaction.startState.doc) {
      toast.show(t('syncedChangedMeanwhile'))
      return
    }
    for (const block of blocks) synced!.accept(block)
    view.dispatch({ changes: transaction.changes, selection: transaction.newSelection, annotations: agreedRemoval.of(true), scrollIntoView: true })
    view.focus()
  }

  watch(() => synced?.counts.value, (counts) => {
    if (counts) currentView()?.dispatch({ effects: setShownCounts.of(counts) })
  })

  /** What an editor of the source needs for the actions to fit the place of the cursor. */
  const extensions = (isOwn?: (transaction: Transaction) => boolean): Extension[] => [
    EditorView.updateListener.of((update) => {
      if (!update.docChanged && !update.selectionSet) return
      const doc = update.state.doc.toString()
      place.value = doc.includes('synced') ? syncedAt(doc, update.state.selection.main.head)?.kind ?? null : null
    }),
    shownCountMarks(() => synced?.counts.value ?? new Map(), (count) => t('syncedShownOn', { count })),
    ...(synced && isOwn
      ? [guardShownBlocks({ counts: () => synced.counts.value, isOwn, ask: (blocks, transaction) => void askBeforeRemoving(blocks, transaction) })]
      : []),
  ]

  return { actions, extensions }
}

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
    const wasOnly = onlyPlace(view, written) !== null
    // The same picture can stand in several places: the chosen one is followed by its place.
    view.dispatch({
      effects: [
        ...(view.state.field(followedPlace, false) === undefined ? [StateEffect.appendConfig.of(followedPlace)] : []),
        followPlace.of({ from, to }),
      ],
    })
    rich.open({
      kind: 'diagram',
      diagram: kind,
      url: found.url,
      title: found.title,
      apply: (markdown) => {
        const active = currentView()
        if (!active) return
        // Others may have edited while the diagram was drawn.
        const place = placeOf(active, written, wasOnly)
        if (!place) commands.insertSnippet(`${markdown}\n`)
        else active.dispatch({ changes: { ...place, insert: markdown }, selection: { anchor: place.from + markdown.length } })
      },
    })
  }
  const rich = useRichBlocks({ block: () => (markdown) => commands.insertSnippet(`${markdown.trimEnd()}\n`), inline: () => commands.replaceSelection, mention, diagram })
  const synced = syncedActions(currentView, () => rich.open({ kind: 'synced', apply: (markdown) => commands.insertSnippet(`${markdown}\n`) }))
  return { ...rich, actions: computed(() => [...rich.actions.value, ...synced.actions.value]), syncedExtensions: synced.extensions }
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
