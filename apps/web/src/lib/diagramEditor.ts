/** What the dialog asks of both diagram editors. */
export interface DiagramEditor {
  /** Whether something was drawn since it opened. */
  changed(): boolean
  /** The diagram as a PNG that carries it, or null when it is empty. Draw.io saves with its own buttons. */
  save?(): Promise<Blob | null>
  destroy(): void
}

export interface DiagramEditorOptions {
  /** The PNG of the diagram that is changed, or null for a new one. */
  readonly source: Blob | null
  readonly language: 'en' | 'ja'
  readonly dark: boolean
}
