import { inject, type InjectionKey } from 'vue'
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { userMention } from '@kawaii-wiki/core'
import { mentionOptions } from '@/composables/useMentionSuggestions'
import { t, type MessageKey } from '@/lib/i18n'
import { mentionQueryAt } from '@/lib/mentionDraft'
import {
  calloutSnippet,
  embedSnippet,
  eventSnippet,
  infoboxSnippet,
  linksSnippet,
  streamSnippet,
  tableSnippet,
  twitchSnippet,
  youtubeSnippet,
} from '@/lib/editorSnippets'

/** One toolbar button, which is also one entry of the "/" insert menu. */
export interface EditorAction {
  readonly id: string
  readonly group: 'text' | 'insert' | 'media'
  readonly label: MessageKey
  readonly icon: string
  readonly detail: MessageKey
  /** Extra search words, in every interface language, for the "/" menu. */
  readonly keywords: readonly string[]
  readonly run: () => void | Promise<void>
}

/** Blocks every editor can insert as Markdown. */
export const blockActions = (insert: (markdown: string) => void): EditorAction[] => [
  { id: 'table', group: 'insert', label: 'toolbarTable', icon: '| |', detail: 'toolbarTableDetail', keywords: ['table', '表'], run: () => insert(tableSnippet()) },
  { id: 'event', group: 'insert', label: 'toolbarEvent', icon: 'Cal', detail: 'toolbarEventDetail', keywords: ['event', 'calendar', '予定', 'イベント'], run: () => insert(eventSnippet()) },
  { id: 'stream', group: 'insert', label: 'toolbarStream', icon: 'Live', detail: 'toolbarStreamDetail', keywords: ['stream', 'live', '配信'], run: () => insert(streamSnippet()) },
  { id: 'youtube', group: 'insert', label: 'toolbarYouTube', icon: 'YT', detail: 'toolbarYouTubeDetail', keywords: ['youtube', 'video', '動画'], run: () => insert(youtubeSnippet()) },
  { id: 'twitch', group: 'insert', label: 'toolbarTwitch', icon: 'Tw', detail: 'toolbarTwitchDetail', keywords: ['twitch', 'stream', 'clip'], run: () => insert(twitchSnippet()) },
  { id: 'callout', group: 'insert', label: 'toolbarCallout', icon: '!', detail: 'toolbarCalloutDetail', keywords: ['callout', 'note', '注意', 'メモ'], run: () => insert(calloutSnippet()) },
  { id: 'infobox', group: 'insert', label: 'toolbarInfobox', icon: 'ID', detail: 'toolbarInfoboxDetail', keywords: ['infobox', 'profile', 'プロフィール'], run: () => insert(infoboxSnippet()) },
  { id: 'embed', group: 'insert', label: 'toolbarEmbed', icon: '<>', detail: 'toolbarEmbedDetail', keywords: ['embed', 'bookmark', 'card', '埋め込み'], run: () => insert(embedSnippet()) },
  { id: 'links', group: 'insert', label: 'toolbarLinks', icon: '@', detail: 'toolbarLinksDetail', keywords: ['links', 'social', 'sns', 'リンク集'], run: () => insert(linksSnippet()) },
]

/** Asks which Base to show, and hands its Markdown to `insert`. The page around the editor provides it, because a Base belongs to a page. */
export const baseInsertionKey: InjectionKey<(insert: (markdown: string) => void) => void> = Symbol('base insertion')

export const baseActions = (insert: (markdown: string) => void): EditorAction[] => {
  const choose = inject(baseInsertionKey, null)
  return choose ? [{ id: 'base', group: 'insert', label: 'baseName', icon: 'DB', detail: 'baseInsertDetail', keywords: ['base', 'database', 'board', 'データベース', '表', 'ボード'], run: () => choose(insert) }] : []
}

export const mediaActions = (open: { image: () => void; assets: () => void }): EditorAction[] => [
  { id: 'image', group: 'media', label: 'toolbarImage', icon: 'Img', detail: 'toolbarImageDetail', keywords: ['image', 'upload', '画像'], run: open.image },
  { id: 'assets', group: 'media', label: 'toolbarAssets', icon: 'Lib', detail: 'toolbarAssetsDetail', keywords: ['asset', 'file', '添付'], run: open.assets },
]

export interface MarkdownCommands {
  readonly insertSnippet: (markdown: string) => void
  readonly surround: (prefix: string, suffix: string, fallback: string) => void
  readonly insertLinePrefix: (prefix: string, fallback: string) => void
}

/** Text formatting for the two CodeMirror editors, which edit Markdown source. */
export const markdownTextActions = (commands: MarkdownCommands): EditorAction[] => [
  { id: 'heading', group: 'text', label: 'toolbarHeading', icon: 'H2', detail: 'toolbarHeadingDetail', keywords: ['heading', 'title', '見出し'], run: () => commands.insertLinePrefix('## ', t('snippetHeading')) },
  { id: 'bold', group: 'text', label: 'toolbarBold', icon: 'B', detail: 'toolbarBoldDetail', keywords: ['bold', '太字'], run: () => commands.surround('**', '**', t('snippetBold')) },
  { id: 'link', group: 'text', label: 'toolbarLink', icon: '[]', detail: 'toolbarLinkDetail', keywords: ['link', 'url', 'リンク'], run: () => commands.surround('[', '](https://)', t('snippetLink')) },
  { id: 'code', group: 'text', label: 'toolbarCode', icon: '</>', detail: 'toolbarCodeDetail', keywords: ['code', 'コード'], run: () => commands.surround('`', '`', t('snippetCode')) },
]

export const matchesEditorAction = (action: EditorAction, query: string): boolean => {
  const needle = query.toLowerCase()
  return !needle
    || t(action.label).toLowerCase().includes(needle)
    || action.id.includes(needle)
    || action.keywords.some((keyword) => keyword.toLowerCase().includes(needle))
}

/** CodeMirror completion source for the "/" insert menu. */
export const slashCompletionSource = (actions: () => readonly EditorAction[]) =>
  (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const before = context.state.sliceDoc(line.from, context.pos)
    const match = before.match(/^\s*\/([\p{L}\p{N}_-]*)$/u)
    if (!match) return null
    const from = line.from + before.lastIndexOf('/')
    const options: Completion[] = actions()
      .filter((action) => matchesEditorAction(action, match[1] ?? ''))
      .map((action) => ({
        label: t(action.label),
        detail: t(action.detail),
        type: action.group === 'media' ? 'file' : 'keyword',
        apply(view) {
          view.dispatch({
            changes: { from, to: context.pos, insert: '' },
            selection: { anchor: from },
            scrollIntoView: true,
          })
          void action.run()
        },
      }))
    return { from, options, validFor: /^\/[\p{L}\p{N}_-]*$/u }
  }

/** Offers people and pages after an `@`, for the two CodeMirror editors. */
export const mentionCompletionSource = (path: () => string) =>
  async (context: CompletionContext): Promise<CompletionResult | null> => {
    const line = context.state.doc.lineAt(context.pos)
    const typed = mentionQueryAt(line.text, context.pos - line.from)
    if (!typed) return null
    const found = await mentionOptions(path(), typed.query, 'page').catch(() => [])
    if (context.aborted || !found.length) return null
    return {
      from: line.from + typed.start,
      // The server chose them by the same words.
      filter: false,
      options: found.map((option) => option.kind === 'user'
        ? { label: `@${option.label}`, type: 'text', apply: userMention(option.user) }
        : { label: option.label, detail: option.detail, type: 'text', apply: option.insert }),
    }
  }
