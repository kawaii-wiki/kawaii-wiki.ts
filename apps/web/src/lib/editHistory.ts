/**
 * Undo and redo of the visual editor. Its tools change the page directly, which
 * the browser's own undo does not know of, so it keeps the steps itself.
 */

/** A place in the editor as the numbers of the children that lead to it. */
export interface CaretPath {
  readonly path: readonly number[]
  readonly offset: number
}

export interface Snapshot {
  readonly html: string
  readonly caret: CaretPath | null
}

/** Typing within this time of the last key is one step. */
const TYPING_PAUSE_MS = 800
const LIMIT = 200

export const caretPathOf = (root: Node): CaretPath | null => {
  const selection = window.getSelection()
  let node = selection?.rangeCount ? selection.getRangeAt(0).startContainer : null
  if (!node || !root.contains(node)) return null
  const offset = selection!.getRangeAt(0).startOffset
  const path: number[] = []
  while (node !== root) {
    const parent: Node = node.parentNode!
    path.unshift([...parent.childNodes].indexOf(node as ChildNode))
    node = parent
  }
  return { path, offset }
}

export const restoreCaret = (root: Node, caret: CaretPath | null): void => {
  const selection = window.getSelection()
  if (!caret || !selection) return
  let node: Node | undefined = root
  for (const index of caret.path) node = node?.childNodes[index]
  if (!node) return
  const range = document.createRange()
  range.setStart(node, Math.min(caret.offset, node instanceof Text ? node.length : node.childNodes.length))
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

export const createEditHistory = () => {
  let steps: Snapshot[] = []
  let index = -1
  let typedAt: number | null = null

  return {
    reset(snapshot: Snapshot): void {
      steps = [snapshot]
      index = 0
      typedAt = null
    },
    /** `typing` joins a key to the step of the key before it, when it followed within a moment. */
    record(snapshot: Snapshot, typing: boolean, now = Date.now()): void {
      if (steps[index]?.html === snapshot.html) return
      steps.length = index + 1
      const joins = typing && typedAt !== null && now - typedAt < TYPING_PAUSE_MS && index > 0
      if (joins) steps[index] = snapshot
      else steps.push(snapshot)
      if (steps.length > LIMIT) steps.shift()
      index = steps.length - 1
      typedAt = typing ? now : null
    },
    undo(): Snapshot | null {
      typedAt = null
      return index > 0 ? steps[(index -= 1)]! : null
    },
    redo(): Snapshot | null {
      typedAt = null
      return index < steps.length - 1 ? steps[(index += 1)]! : null
    },
  }
}
