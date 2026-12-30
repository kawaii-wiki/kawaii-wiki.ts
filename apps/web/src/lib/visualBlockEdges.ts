/**
 * The edges of the blocks that a text offers to other places, in the visual
 * editor. A change to a selection must not move text over one: what enters a
 * block is shown wherever the block is, and what leaves it is gone from there.
 */
import { closestIn } from './visualEditing'

/** The frames of the blocks that a text offers to other places. */
const FRAME = '[data-md-synced]'
/** What says something without any text, and is selected or not as one thing. */
const WHOLE = 'img, hr, video, audio, iframe, input, [contenteditable="false"]'
const LINE = 'p, li, h1, h2, h3, h4, h5, h6'
/** What a cursor can stand in. */
const WRITABLE = `${LINE}, td, th, pre, [data-callout-title]`

/** A node and an offset in it, as the ends of a selection are given. */
type Place = [Node, number]

const lengthOf = (node: Node): number => node instanceof Text ? node.length : node.childNodes.length
const indexOf = (node: Node): number => [...node.parentNode!.childNodes].indexOf(node as ChildNode)
const blockOf = (root: HTMLElement, [node]: Place): HTMLElement | null => closestIn(root, node, FRAME)

const between = (start: Place, end: Place): Range => {
  const range = document.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  return range
}

/** Whether anything that says something lies between two places. Space between elements says nothing. */
const saysSomething = (start: Place, end: Place): boolean => {
  const range = between(start, end)
  return range.toString().trim() !== '' || range.cloneContents().querySelector(WHOLE) !== null
}

/** The newlines and indents between elements are no place to write. */
const isLayout = (node: Node | null): boolean => node instanceof Text && !node.data.trim() && node.data.includes('\n') && !node.parentElement?.closest('pre')

/** The first or the last child to go into on the way to a place to write, if there is one. */
const inward = (node: Node, side: 'firstChild' | 'lastChild'): Node | null => {
  let child = node[side]
  while (isLayout(child)) child = child![side === 'firstChild' ? 'nextSibling' : 'previousSibling']
  return child instanceof Element && child.matches(`br, ${WHOLE}`) ? null : child
}

const startOf = (node: Node): Place => {
  if (node instanceof Element && node.matches(WHOLE)) return [node.parentNode!, indexOf(node)]
  let first = node
  for (let child = inward(first, 'firstChild'); child; child = inward(first, 'firstChild')) first = child
  return [first, 0]
}

const endOf = (node: Node): Place => {
  if (node instanceof Element && node.matches(WHOLE)) return [node.parentNode!, indexOf(node) + 1]
  let last = node
  for (let child = inward(last, 'lastChild'); child; child = inward(last, 'lastChild')) last = child
  // Behind a break that ends a line, or the newline that ends code, is another line.
  const behind = last.lastChild?.nodeName === 'BR' || (last instanceof Text && last.data.endsWith('\n'))
  return [last, lengthOf(last) - (behind ? 1 : 0)]
}

/** What stands next to an element, or next to the nearest of what holds it. */
const beside = (root: HTMLElement, element: Node, side: 'previousSibling' | 'nextSibling'): Node | null => {
  for (let node = element; node !== root; node = node.parentNode!) {
    let found = node[side]
    while (found instanceof Text && !found.data.trim()) found = found[side]
    if (found) return found
  }
  return null
}

/** The blocks whose whole content a selection takes, together with something outside them. */
const takenBlocks = (root: HTMLElement, start: Place, end: Place): HTMLElement[] => {
  const range = between(start, end)
  return [...root.querySelectorAll<HTMLElement>(FRAME)].filter((block) => {
    if (!range.intersectsNode(block) || (block.contains(start[0]) && block.contains(end[0]))) return false
    const all = document.createRange()
    all.selectNodeContents(block)
    const part = range.cloneRange()
    if (part.compareBoundaryPoints(Range.START_TO_START, all) < 0) part.setStart(all.startContainer, all.startOffset)
    if (part.compareBoundaryPoints(Range.END_TO_END, all) > 0) part.setEnd(all.endContainer, all.endOffset)
    const taken = part.cloneContents()
    return taken.textContent === block.textContent && taken.querySelectorAll(WHOLE).length === block.querySelectorAll(WHOLE).length
  })
}

/** Takes the frame of a block away from around its content, leaving the places where they were. */
const unwrap = (block: HTMLElement, places: Place[]): void => {
  const parent = block.parentNode!
  const index = indexOf(block)
  const added = block.childNodes.length - 1
  for (const place of places) {
    if (place[0] === block) {
      place[0] = parent
      place[1] += index
    } else if (place[0] === parent && place[1] > index) place[1] += added
  }
  block.replaceWith(...block.childNodes)
}

/**
 * Moves the ends of a selection out of the blocks of which it takes nothing, and
 * ends it with the block that it starts in when it takes nothing beyond. A browser
 * treats such a selection as if it took something there, and joins the two sides.
 */
const shrink = (root: HTMLElement, start: Place, end: Place): void => {
  const move = (place: Place, to: Place): void => {
    place[0] = to[0]
    place[1] = to[1]
  }
  const last = blockOf(root, end)
  if (last && last !== blockOf(root, start) && !saysSomething([last, 0], end)) {
    const before = beside(root, last, 'previousSibling')
    if (before) move(end, endOf(before))
  }
  const first = blockOf(root, start)
  if (!first || first === blockOf(root, end)) return
  if (!saysSomething(start, [first, lengthOf(first)])) {
    const after = beside(root, first, 'nextSibling')
    if (after) move(start, startOf(after))
  } else if (!saysSomething([first.parentNode!, indexOf(first) + 1], end)) move(end, endOf(first))
}

const endsOf = (selection: Selection): [Place, Place] => {
  const range = selection.getRangeAt(0)
  return [[range.startContainer, range.startOffset], [range.endContainer, range.endOffset]]
}

/** Whether typed text would stay where a place says it is. */
const isWritable = (root: HTMLElement, [node]: Place): boolean =>
  !isLayout(node) && (closestIn(root, node, WRITABLE) !== null || (node instanceof Text && node.data.trim() !== ''))

/** A new line at a place between elements, for what belongs to neither. */
const lineAt = ([parent, offset]: Place): Place => {
  const line = document.createElement('p')
  line.append(document.createElement('br'))
  parent.insertBefore(line, parent.childNodes[offset] ?? null)
  return [line, 0]
}

/**
 * Takes out what lies between two places without joining what is left on either
 * side, and returns where the cursor goes.
 */
const takeOut = (root: HTMLElement, start: Place, end: Place): Place => {
  between(start, end).deleteContents()
  // What was selected of the node at the end is gone from in front of the place.
  const behind: Place = end[0] === start[0] ? start : [end[0], 0]
  for (const [node] of [start, behind]) {
    // A line that was emptied holds the cursor only with a break in it.
    const line = closestIn(root, node, LINE)
    if (line && !line.textContent && !line.querySelector(`br, ${WHOLE}`)) line.append(document.createElement('br'))
  }
  if (isWritable(root, start)) return start
  return isWritable(root, behind) && !blockOf(root, behind) ? behind : lineAt(start)
}

/**
 * Readies a selection that is about to be replaced by typed or pasted text, or
 * deleted. Returns true when a deletion is done with here, and the browser must
 * not go on with it.
 */
export const keepAtBlockEdges = (root: HTMLElement, selection: Selection, deletes: boolean): boolean => {
  const [start, end] = endsOf(selection)
  const takeBlocks = (): boolean => {
    const taken = takenBlocks(root, start, end)
    for (const block of taken) unwrap(block, [start, end])
    return taken.length > 0
  }
  // A deletion takes what was selected with its marks, so that it can be put back elsewhere.
  if (deletes) takeBlocks()
  let crosses = blockOf(root, start) !== blockOf(root, end)
  if (crosses && !saysSomething(start, end)) {
    // Nothing is selected but the edge of a block. What is typed goes beside it.
    if (!deletes) {
      const outside = !blockOf(root, start) ? start : !blockOf(root, end) ? end : null
      selection.collapse(...(outside && isWritable(root, outside) ? outside : lineAt(outside ?? [blockOf(root, end)!.parentNode!, indexOf(blockOf(root, end)!)])))
    }
    return true
  }
  shrink(root, start, end)
  // What is typed over all of one block, up to the next line, stays in it. What reaches further takes it.
  if (!deletes && takeBlocks()) crosses = true
  // A browser that is left to it joins the two sides of an edge. It takes a place between
  // elements for the nearest one to write in, which may be across the edge, and can lose
  // what is composed over something that cannot be typed into.
  const simple = (): boolean => isWritable(root, start) && isWritable(root, end) && between(start, end).cloneContents().querySelector(WHOLE) === null
  if (blockOf(root, start) === blockOf(root, end) && (!crosses || simple())) {
    selection.setBaseAndExtent(...start, ...end)
    return false
  }
  selection.collapse(...takeOut(root, start, end))
  return true
}

/**
 * For what moves the selected text into something new, such as bold: whether that
 * would take text over the edge of a block. The selection first lets go of what
 * it takes nothing of.
 */
export const reachesOverBlockEdge = (root: HTMLElement, selection: Selection): boolean => {
  const [start, end] = endsOf(selection)
  if (blockOf(root, start) !== blockOf(root, end)) {
    if (!saysSomething(start, end)) return true
    shrink(root, start, end)
    selection.setBaseAndExtent(...start, ...end)
  }
  return blockOf(root, start) !== blockOf(root, end) || between(start, end).cloneContents().querySelector(FRAME) !== null
}
