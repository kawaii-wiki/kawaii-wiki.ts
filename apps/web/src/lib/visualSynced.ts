/**
 * Synced blocks in the visual editor: making one of the chosen blocks, ending
 * that, and reaching the places that show a block of another page.
 */
import { extractSyncedContent } from '@kawaii-wiki/core'
import { closestIn, CONTAINERS, elementOf, emptyParagraph, placeCaret } from './visualEditing'
import { editableDomToMarkdown } from './visualMarkdown'

/** The frame of a block that the page offers. */
export const FRAME = '[data-md-synced]'
/** A place that shows a block of a page, which is selected and deleted as one thing. */
export const CARD = '.visual-editor-synced'

const isBlank = (node: Node): boolean =>
  !node.textContent?.replace(/\u200b/g, '').trim() && !(node instanceof Element && (node.tagName !== 'P' || node.querySelector('img, time, .kw-status, a')))

/** The blocks of the page that a selection takes something of, or the one with the cursor. */
const chosenBlocks = (root: HTMLElement, range: Range): ChildNode[] => {
  const blockOf = (node: Node): ChildNode => {
    let current = node
    while (current.parentNode && current.parentNode !== root) current = current.parentNode
    return current as ChildNode
  }
  const first = range.startContainer === root ? root.childNodes[range.startOffset] ?? root.lastChild : blockOf(range.startContainer)
  if (!first) return []
  let last = first
  if (!range.collapsed) {
    last = range.endContainer === root ? root.childNodes[range.endOffset - 1] ?? first : blockOf(range.endContainer)
    // A selection that ends before the first word of a block does not take it, as after a triple click.
    if (last !== first && range.endContainer !== root) {
      const head = document.createRange()
      head.setStart(last, 0)
      head.setEnd(range.endContainer, range.endOffset)
      if (!head.toString() && !head.cloneContents().querySelector('img, time')) last = last.previousSibling ?? first
    }
  }
  const chosen: ChildNode[] = []
  for (let node: ChildNode | null = first; node; node = node.nextSibling) {
    chosen.push(node)
    if (node === last) break
  }
  return chosen
}

/**
 * Makes the selected blocks, or the one with the cursor, a block that other pages
 * can show. An empty line gets words to write over. Returns null where that
 * cannot be, as inside another such block, and leaves the page as it was.
 */
export const offerSelected = (
  root: HTMLElement,
  range: Range | null,
  words: { readonly id: string; readonly label: string; readonly fallback: string },
): HTMLElement | null => {
  if (range && (closestIn(root, range.startContainer, FRAME) || closestIn(root, range.endContainer, FRAME))) return null
  let blocks = range ? chosenBlocks(root, range) : []
  if (blocks.some((node) => node instanceof Element && (node.matches(FRAME) || node.querySelector(FRAME)))) return null
  while (blocks.length > 1 && isBlank(blocks[0]!)) blocks.shift()
  while (blocks.length > 1 && isBlank(blocks.at(-1)!)) blocks.pop()

  const frame = document.createElement('div')
  frame.className = 'kw-synced-source'
  frame.dataset.mdSynced = words.id
  frame.dataset.kwLabel = words.label
  if (blocks.every(isBlank)) {
    const line = document.createElement('p')
    line.textContent = words.fallback
    if (blocks[0]) blocks[0].replaceWith(line)
    else root.append(line)
    blocks = [line]
  }
  blocks[0]!.before(frame)
  frame.append(...blocks)
  // There is always a line after the block, to go on writing outside it.
  if (!frame.nextElementSibling) frame.after(emptyParagraph())
  // Only when the text reads as the block that was meant.
  const made = extractSyncedContent(editableDomToMarkdown(root)).blocks.find(({ id }) => id === words.id)
  if (made?.markdown.trim()) return frame
  frame.replaceWith(...frame.childNodes)
  return null
}

/** The block is no longer offered. What it held stays where it is. */
export const releaseFrame = (frame: HTMLElement): void => {
  const first = frame.firstElementChild
  frame.replaceWith(...frame.childNodes)
  if (first) placeCaret(first)
}

/**
 * The place next to the cursor that Backspace, or with `forward` Delete, would
 * take away without a sign of what goes.
 */
export const cardBeside = (root: HTMLElement, selection: Selection, forward: boolean): HTMLElement | null => {
  const { anchorNode: node, anchorOffset: offset } = selection
  if (!selection.isCollapsed || !node || !root.contains(node)) return null
  const container = closestIn(root, elementOf(node), CONTAINERS) ?? root
  const card = (found: Node | null | undefined): HTMLElement | null => (found instanceof HTMLElement && found.matches(CARD) ? found : null)
  if (node === container) return card(container.childNodes[forward ? offset : offset - 1])
  let block: Node = node
  while (block.parentNode && block.parentNode !== container) block = block.parentNode
  const rest = document.createRange()
  rest.selectNodeContents(block)
  if (forward) rest.setStart(node, offset)
  else rest.setEnd(node, offset)
  if (rest.toString().replace(/\u200b/g, '') !== '' || rest.cloneContents().querySelector('img, time')) return null
  return card(forward ? (block as Element).nextElementSibling : (block as Element).previousElementSibling)
}
