/**
 * The edges of the blocks that a text offers to other places, in the visual
 * editor. Typing and deleting must not move text over one: what enters a block
 * is shown wherever the block is, and what leaves it is gone from there.
 */
import { closestIn, CONTAINERS, elementOf, emptyParagraph, placeCaret } from './visualEditing'

/** The frames of the blocks that a text offers to other places. */
const FRAME = '[data-md-synced]'
/** What says something without any text, and is selected or not as one thing. */
const WHOLE = 'img, hr, video, audio, iframe, input, [contenteditable="false"]'
const LINE = 'p, li, h1, h2, h3, h4, h5, h6'
/** What a cursor can stand in. */
const WRITABLE = `${LINE}, td, th, pre, [data-callout-title]`

/** A node and an offset in it, as the ends of a selection are given. */
type Place = [Node, number]

/** A text that offers no block has no edge to keep, and is left to the browser. */
const hasEdges = (root: HTMLElement): boolean => root.querySelector(FRAME) !== null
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

const CELL = 'td, th'

/**
 * Takes out what lies between two places. A table that is taken only in part
 * keeps its rows and columns: what is selected of its cells is emptied, since
 * taking a cell away would move the ones after it.
 */
const emptyBetween = (root: HTMLElement, start: Place, end: Place): void => {
  const first = closestIn(root, start[0], 'table')
  const last = closestIn(root, end[0], 'table')
  const cell = closestIn(root, start[0], CELL)
  const range = between(start, end)
  if ((!first && !last) || (cell && cell === closestIn(root, end[0], CELL))) {
    range.deleteContents()
    return
  }
  const cellsOf = (table: Element | null) => [...table?.querySelectorAll(CELL) ?? []]
    .filter((held) => range.intersectsNode(held))
    .map((held) => {
      const part = document.createRange()
      part.selectNodeContents(held)
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(...start)
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(...end)
      return { held, part }
    })
  const leading = cellsOf(first)
  const trailing = first === last ? [] : cellsOf(last)
  const outside = first === last ? null : between(
    first ? [first.parentNode!, indexOf(first) + 1] : start,
    last ? [last.parentNode!, indexOf(last)] : end,
  )
  // From the end backwards, so that the places before stay where they are.
  for (const { part } of [...trailing].reverse()) part.deleteContents()
  outside?.deleteContents()
  for (const { part } of [...leading].reverse()) part.deleteContents()
  for (const { held } of [...leading, ...trailing]) {
    if (!held.textContent && !held.querySelector(`br, ${WHOLE}`)) held.append(document.createElement('br'))
  }
}

/**
 * Takes out what lies between two places without joining what is left on either
 * side, and returns where the cursor goes.
 */
const takeOut = (root: HTMLElement, start: Place, end: Place): Place => {
  emptyBetween(root, start, end)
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
  if (!hasEdges(root)) return false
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
  if (!hasEdges(root)) return false
  const [start, end] = endsOf(selection)
  if (blockOf(root, start) !== blockOf(root, end)) {
    if (!saysSomething(start, end)) return true
    shrink(root, start, end)
    selection.setBaseAndExtent(...start, ...end)
  }
  return blockOf(root, start) !== blockOf(root, end) || between(start, end).cloneContents().querySelector(FRAME) !== null
}

/** A line with nothing in it. */
const isBare = (line: Element): boolean => !line.textContent!.replace(/\u200b/g, '').trim() && !line.querySelector(WHOLE)

/** Takes a line with nothing in it away, unless that would leave what holds it with nothing. */
const removeLine = (root: HTMLElement, line: Element): boolean => {
  if (!line.matches(LINE) || !isBare(line)) return false
  let unit = line
  const alone = (): boolean => !unit.previousElementSibling && !unit.nextElementSibling
  while (alone() && unit.parentElement !== root && unit.parentElement!.matches('ul, ol')) unit = unit.parentElement!
  if (alone()) return false
  unit.remove()
  return true
}

/** Whether nothing is left of a line on one side of the cursor. */
const atEdgeOf = (line: Element, caret: Place, forward: boolean): boolean => {
  const part = forward ? between(caret, [line, lengthOf(line)]) : between([line, 0], caret)
  const held = part.cloneContents()
  if (part.toString().replace(/\u200b/g, '') !== '' || held.querySelector(WHOLE)) return false
  // The break that a browser puts at the end of a line is no line of its own.
  return held.querySelectorAll('br').length <= (forward && line.lastChild?.nodeName === 'BR' ? 1 : 0)
}

/** The line, or what stands in place of one, that a browser would join a line to. */
const lineBeside = (root: HTMLElement, line: Element, forward: boolean): Node | null => {
  let found = beside(root, line, forward ? 'nextSibling' : 'previousSibling')
  while (found instanceof Element && !found.matches(`${WRITABLE}, ${WHOLE}`)) {
    const child = inward(found, forward ? 'firstChild' : 'lastChild')
    if (!child) break
    found = child
  }
  return found
}

/**
 * For Backspace and Delete with only a cursor, which a browser answers at the end
 * of a line by joining it to the next one. Across the edge of a block it must
 * not: returns 'joins' when it would, or 'removed' when an empty line at the edge
 * has been taken away instead.
 */
export const keepLinesApart = (root: HTMLElement, selection: Selection, forward: boolean): 'joins' | 'removed' | null => {
  if (!hasEdges(root)) return null
  const [caret] = endsOf(selection)
  const line = closestIn(root, caret[0], WRITABLE)
  if (!line || !atEdgeOf(line, caret, forward)) return null
  const other = lineBeside(root, line, forward)
  if (!other) return null
  const here = blockOf(root, caret)
  const across = (node: Node): boolean => blockOf(root, [node, 0]) !== here
  if (other instanceof Element && other.matches(WHOLE)) {
    let beyond: Node | null = other
    while (beyond instanceof Element && beyond.matches(WHOLE)) beyond = lineBeside(root, beyond, forward)
    if (!beyond || (!across(other) && !across(beyond))) return null
    // A browser takes a picture, a rule or a card away and joins what is on either
    // side of it. It goes alone here, unless it is part of another block.
    if (across(other) && blockOf(root, [other, 0])) return 'joins'
    other.remove()
    return 'removed'
  }
  if (!across(other)) return null
  // An empty line at the edge is taken away. The cursor stays on its side of the edge if it
  // can, so that what is typed next does not go into a block, or out of one, unnoticed.
  const same = lineBeside(root, line, !forward)
  const place = same instanceof Element && !same.matches(WHOLE) && !across(same)
    ? (forward ? endOf(same) : startOf(same))
    : (forward ? startOf(other) : endOf(other))
  if (removeLine(root, line)) {
    selection.collapse(...place)
    return 'removed'
  }
  return other instanceof Element && removeLine(root, other) ? 'removed' : 'joins'
}

/**
 * A browser ends the selection of a whole line, as a triple click makes it, at the
 * start of what follows. Typed or pasted over, that would split a callout title and
 * put the next line into it. So a selection that begins in such a line and takes
 * nothing beyond it is ended with the line.
 */
export const endWithItsLine = (root: HTMLElement, selection: Selection, selector: string): void => {
  if (!selection.rangeCount || selection.isCollapsed) return
  const [start, end] = endsOf(selection)
  const held = closestIn(root, start[0], selector)
  if (!held || held.contains(end[0]) || saysSomething([held.parentNode!, indexOf(held) + 1], end)) return
  selection.setBaseAndExtent(...start, held, held.childNodes.length)
}

/**
 * Takes away what is selected, for what is put in its place, and leaves the cursor
 * where the selection began. A table keeps its cells, as above.
 */
export const takeSelected = (root: HTMLElement, selection: Selection): void => {
  if (!selection.rangeCount || selection.isCollapsed) return
  const [start, end] = endsOf(selection)
  emptyBetween(root, start, end)
  selection.collapse(...start)
}

/**
 * For blocks that are pasted over a selection: takes the selected text away, with
 * the lines that this empties, and leaves the cursor on a line where they belong.
 */
export const clearForBlocks = (root: HTMLElement, selection: Selection): void => {
  if (!selection.rangeCount || selection.isCollapsed) return
  const touched = [...root.querySelectorAll<HTMLElement>(`${LINE}, ul, ol`)].filter((line) => selection.getRangeAt(0).intersectsNode(line))
  if (!keepAtBlockEdges(root, selection, true)) takeSelected(root, selection)
  const range = selection.getRangeAt(0)
  for (const line of touched.reverse()) {
    if (line.isConnected && isBare(line) && !line.contains(range.startContainer)) line.remove()
  }
  const container = closestIn(root, elementOf(range.startContainer), CONTAINERS) ?? root
  if (range.startContainer === container) {
    const line = emptyParagraph()
    container.insertBefore(line, container.childNodes[range.startOffset] ?? null)
    placeCaret(line)
    return
  }
  let block: Node = range.startContainer
  while (block.parentNode && block.parentNode !== container) block = block.parentNode
  // An emptied heading or list is no place for the blocks to follow.
  if (block instanceof Element && block.matches('h1, h2, h3, h4, h5, h6, ul, ol') && isBare(block)) {
    const line = emptyParagraph()
    block.replaceWith(line)
    placeCaret(line)
  }
}
