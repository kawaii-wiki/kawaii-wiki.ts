import { annotateBlocks } from '@kawaii-wiki/core'
import { beforeEach, describe, expect, test } from 'vitest'
import { blocksOf, sourceRenderer } from '@/test/comments'
import { blockElements, blockIdOf, domRange, readBlockText, selectedPlace } from './blockDom'

const PAGE = [
  'The rollback takes **about ten** minutes &amp; more.',
  '',
  '- Ask the operator',
  '  - at night, the one on duty',
  '- 当番を確認する',
  '',
  '```bash',
  'bun run rollback',
  '```',
  '',
].join('\n')

describe('blocks on the screen', () => {
  let root: HTMLElement

  beforeEach(() => {
    root = document.createElement('div')
    root.innerHTML = annotateBlocks(sourceRenderer.renderMarkdown(PAGE).html).html
    document.body.replaceChildren(root)
  })

  const select = (from: [Node, number], to: [Node, number]): Range => {
    const range = document.createRange()
    range.setStart(...from)
    range.setEnd(...to)
    return range
  }
  const textNode = (words: string): Text => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(words)) return walker.currentNode as Text
    throw new Error(`No text "${words}"`)
  }

  test('read the same as on the server', () => {
    expect(blockElements(root).map((element) => [blockIdOf(element), readBlockText(element).text]))
      .toEqual(blocksOf(PAGE).map(({ id, text }) => [id, text]))
  })

  test('turn characters of their text into a range, also across markup', () => {
    const block = readBlockText(blockElements(root)[0]!)
    const start = block.text.indexOf('about')
    expect(domRange(block, { start, end: start + 'about ten minutes & more'.length })?.toString()).toBe('about ten minutes & more')
    expect(domRange(block, { start: 0, end: 0 })).toBeNull()
  })

  test('name the selected words with what stands around them', () => {
    const bold = textNode('about ten')
    const after = textNode(' minutes')
    expect(selectedPlace(root, select([bold, 0], [after, ' minutes'.length]))).toEqual({
      blockId: blocksOf(PAGE)[0]!.id,
      exact: 'about ten minutes',
      prefix: 'The rollback takes ',
      suffix: ' & more.',
    })
  })

  test('take the first block of a longer selection', () => {
    const place = selectedPlace(root, select([textNode('about ten'), 6], [textNode('bun run'), 3]))
    expect(place).toMatchObject({ blockId: blocksOf(PAGE)[0]!.id, exact: 'ten minutes & more.' })
  })

  test('take no words from the rows of a Base, which are not the same for each reader', () => {
    root.innerHTML = annotateBlocks(sourceRenderer.renderMarkdown('```base\nview: v1\n```\n').html).html
    const [base] = blockElements(root)
    base!.innerHTML = '<table><tr><td>A hidden plan</td></tr></table>'
    expect(readBlockText(base!).text).toBe('')
    const cell = textNode('A hidden plan')
    expect(selectedPlace(root, select([cell, 0], [cell, 8]))).toBeNull()
  })

  test('see nothing in an empty selection or one outside the text', () => {
    const outside = document.body.appendChild(document.createElement('p'))
    outside.textContent = 'elsewhere'
    const node = textNode('Ask the operator')
    expect(selectedPlace(root, select([node, 2], [node, 2]))).toBeNull()
    expect(selectedPlace(root, select([outside.firstChild!, 0], [outside.firstChild!, 4]))).toBeNull()
  })
})
