import { describe, expect, test } from 'bun:test'
import { isPosition, positionBetween, positionsAfter } from './position.ts'

describe('positions', () => {
  test('there is always room between two entries', () => {
    const list = [positionBetween(null, null)]
    let seed = 7
    for (let count = 0; count < 2_000; count += 1) {
      seed = (seed * 48_271) % 2_147_483_647
      const index = seed % (list.length + 1)
      const position = positionBetween(list[index - 1] ?? null, list[index] ?? null)
      expect(isPosition(position)).toBe(true)
      list.splice(index, 0, position)
    }
    expect([...list].sort()).toEqual(list)
    expect(new Set(list).size).toBe(list.length)
  })

  test('adding at the end or at the start stays short', () => {
    let last = positionBetween(null, null)
    let first = last
    for (let count = 0; count < 1_000; count += 1) {
      last = positionBetween(last, null)
      first = positionBetween(null, first)
    }
    expect(last.length).toBeLessThan(40)
    expect(first.length).toBeLessThan(40)
  })

  test('many entries at once are in order and leave room', () => {
    const before = positionBetween(null, null)
    const list = [before, ...positionsAfter(before, 1_300)]
    expect([...list].sort()).toEqual(list)
    expect(list.every(isPosition)).toBe(true)
    expect(positionBetween(list[5]!, list[6]!) > list[5]!).toBe(true)
    expect(positionBetween(list.at(-1)!, null) > list.at(-1)!).toBe(true)
  })
})
