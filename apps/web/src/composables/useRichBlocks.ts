/** The blocks and marks that the editors insert through a dialog. */
import { computed, shallowRef } from 'vue'
import { columnsMarkdown, type DiagramKind, type RichColor } from '@kawaii-wiki/core'
import { useMarkdownFeatures } from './useMarkdownFeatures'
import type { EditorAction } from '@/lib/editorActions'
import { t } from '@/lib/i18n'

export interface StatusRequest {
  readonly kind: 'status'
  readonly text: string
  readonly color: RichColor
  readonly editing: boolean
  readonly apply: (markdown: string) => void
}

export interface DateRequest {
  readonly kind: 'date'
  readonly date: string
  readonly editing: boolean
  readonly apply: (markdown: string) => void
}

export interface EmojiRequest {
  readonly kind: 'emoji'
  readonly apply: (emoji: string) => void
}

export interface CardRequest {
  readonly kind: 'card'
  /** The source of the card that is changed, or '' for a new one. */
  readonly source: string
  readonly apply: (markdown: string) => void
}

export interface DiagramRequest {
  readonly kind: 'diagram'
  readonly diagram: DiagramKind
  /** The picture that is changed, or '' for a new diagram. */
  readonly url: string
  readonly title: string
  readonly apply: (markdown: string) => void
}

/** Looking for a block of another page to show. */
export interface SyncedRequest {
  readonly kind: 'synced'
  readonly apply: (markdown: string) => void
}

export type RichRequest = StatusRequest | DateRequest | EmojiRequest | CardRequest | DiagramRequest | SyncedRequest

/** What the editor does with what was chosen. */
export interface RichTargets {
  /** A block of its own, such as columns or a card, at the cursor as it is now. */
  readonly block: () => (markdown: string) => void
  /** Something in the line, at the cursor as it is now. */
  readonly inline: () => (markdown: string) => void
  readonly mention: () => void
  readonly columns?: () => void
  readonly diagram?: (kind: DiagramKind) => void
}

const today = (): string => {
  const now = new Date()
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}

/** Two columns to write in. */
export const columnsSnippet = (): string => `${columnsMarkdown([{ markdown: t('columnFirstText') }, { markdown: t('columnSecondText') }])}\n`

export const cardRequest = (source: string, apply: (markdown: string) => void): CardRequest => ({ kind: 'card', source, apply })

export const statusRequest = (apply: (markdown: string) => void, current?: { text: string; color: RichColor }): StatusRequest =>
  ({ kind: 'status', text: current?.text ?? '', color: current?.color ?? 'gray', editing: Boolean(current), apply })

export const dateRequest = (apply: (markdown: string) => void, current?: string): DateRequest =>
  ({ kind: 'date', date: current || today(), editing: Boolean(current), apply })

export const useRichBlocks = (targets: RichTargets) => {
  const request = shallowRef<RichRequest | null>(null)
  const { markdownFeatures, featuresReady, featuresFailed, loadFeatures } = useMarkdownFeatures()
  const open = (next: RichRequest): void => {
    request.value = next
  }
  const diagram = targets.diagram ?? ((kind: DiagramKind): void => open({ kind: 'diagram', diagram: kind, url: '', title: '', apply: targets.block() }))
  const columns = targets.columns ?? (() => targets.block()(columnsSnippet()))

  const actions = computed<EditorAction[]>(() => [
    { id: 'columns', group: 'insert', label: 'toolbarColumns', icon: 'Col', detail: 'toolbarColumnsDetail', keywords: ['columns', 'layout', 'カラム', '段組み', '横並び'], run: columns },
    { id: 'status', group: 'insert', label: 'toolbarStatus', icon: 'St', detail: 'toolbarStatusDetail', keywords: ['status', 'label', 'ステータス', '状態'], run: () => open(statusRequest(targets.inline())) },
    { id: 'date', group: 'insert', label: 'toolbarDate', icon: 'Day', detail: 'toolbarDateDetail', keywords: ['date', '日付'], run: () => open(dateRequest(targets.inline())) },
    { id: 'emoji', group: 'insert', label: 'toolbarEmoji', icon: ':)', detail: 'toolbarEmojiDetail', keywords: ['emoji', '絵文字'], run: () => open({ kind: 'emoji', apply: targets.inline() }) },
    { id: 'mention', group: 'insert', label: 'toolbarMention', icon: '@', detail: 'toolbarMentionDetail', keywords: ['mention', 'user', 'page', 'メンション'], run: targets.mention },
    { id: 'embed', group: 'insert', label: 'toolbarEmbed', icon: '<>', detail: 'toolbarEmbedDetail', keywords: ['embed', 'bookmark', 'card', 'iframe', '埋め込み', 'ブックマーク'], run: () => open(cardRequest('', targets.block())) },
    { id: 'excalidraw', group: 'insert', label: 'toolbarSketch', icon: 'Ex', detail: 'toolbarSketchDetail', keywords: ['excalidraw', 'sketch', 'draw', '手描き', '図'], run: () => diagram('excalidraw') },
    // Draw.io runs on another host, which an administrator has to name.
    ...(markdownFeatures.value.drawioUrl
      ? [{ id: 'drawio', group: 'insert', label: 'toolbarDrawio', icon: 'Dio', detail: 'toolbarDrawioDetail', keywords: ['drawio', 'draw.io', 'diagram', '図'], run: () => diagram('drawio') } satisfies EditorAction]
      : []),
  ])

  return { actions, request, open, markdownFeatures, featuresReady, featuresFailed, loadFeatures }
}
