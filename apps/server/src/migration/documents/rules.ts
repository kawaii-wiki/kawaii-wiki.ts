/**
 * What the straight lines drawn on a page of a PDF say: the borders of a table,
 * and the strokes through words that their writer struck out. The words alone
 * would read a struck price as the current one, and take the second line of a
 * cell for the end of the table.
 */

/** A line across a page (`y1 === y2`) or down it (`x1 === x2`), from the top left. */
export interface Rule {
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/** A cell of a ruled table, with the rows and columns it covers. */
export interface GridCell {
  readonly row: number
  readonly column: number
  readonly rowspan: number
  readonly colspan: number
}

export interface Grid {
  /** Where the columns and the rows begin and end. */
  readonly xs: readonly number[]
  readonly ys: readonly number[]
  readonly cells: readonly GridCell[]
}

/** Words as a page places them: from the left and the top, `y` the baseline. */
interface Placed {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly size: number
  readonly text: string
}

/** Lines this close are one line, drawn twice or in parts. */
const SAME = 3
/** Ends of lines this close meet. */
const TOUCH = 2
const MAX_CELLS = 2_000

interface Line {
  readonly at: number
  from: number
  to: number
}

/** Parts of one line as one. */
const merged = (parts: Line[]): Line[] => {
  const groups: Line[][] = []
  for (const part of parts.sort((a, b) => a.at - b.at)) {
    const group = groups.at(-1)
    if (group && part.at - group[0]!.at <= SAME) group.push(part)
    else groups.push([part])
  }
  return groups.flatMap((group) => {
    const lines: Line[] = []
    for (const part of group.sort((a, b) => a.from - b.from)) {
      const last = lines.at(-1)
      if (last && part.from - last.to <= SAME) last.to = Math.max(last.to, part.to)
      else lines.push({ at: group[0]!.at, from: part.from, to: part.to })
    }
    return lines
  })
}

/** The places of lines, and the far ends of those that cross them where no line stands. */
const edgesOf = (lines: readonly Line[], crossing: readonly Line[]): number[] => {
  const edges: number[] = []
  for (const at of lines.map((line) => line.at).sort((a, b) => a - b)) {
    if (!edges.length || at - edges.at(-1)! > SAME) edges.push(at)
  }
  const ends = [crossing.reduce((least, { from }) => Math.min(least, from), Number.POSITIVE_INFINITY), crossing.reduce((most, { to }) => Math.max(most, to), Number.NEGATIVE_INFINITY)]
  for (const end of ends) {
    if (Number.isFinite(end) && !edges.some((at) => Math.abs(at - end) <= SAME)) edges.push(end)
  }
  return edges.sort((a, b) => a - b)
}

const cellsOf = (xs: readonly number[], ys: readonly number[], across: readonly Line[], down: readonly Line[]): GridCell[] => {
  const columns = xs.length - 1
  const rows = ys.length - 1
  const at = (lines: readonly Line[], edges: readonly number[]): Line[][] => edges.map((edge) => lines.filter((line) => Math.abs(line.at - edge) <= SAME))
  const under = at(across, ys)
  const beside = at(down, xs)
  const drawn = (lines: readonly Line[], point: number): boolean => lines.some(({ from, to }) => from <= point && to >= point)
  const taken = new Set<number>()
  const cells: GridCell[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      if (taken.has(row * columns + column)) continue
      const middle = (ys[row]! + ys[row + 1]!) / 2
      let colspan = 1
      while (column + colspan < columns && !taken.has(row * columns + column + colspan) && !drawn(beside[column + colspan]!, middle)) colspan += 1
      const covered = Array.from({ length: colspan }, (_, index) => column + index)
      let rowspan = 1
      while (row + rowspan < rows && covered.every((each) => !drawn(under[row + rowspan]!, (xs[each]! + xs[each + 1]!) / 2))) rowspan += 1
      for (let below = row; below < row + rowspan; below += 1) for (const each of covered) taken.add(below * columns + each)
      cells.push({ row, column, rowspan, colspan })
    }
  }
  return cells
}

/**
 * The ruled tables of a page: lines that cross or meet, with at least two
 * columns between them. A frame around one paragraph is not one.
 */
export const gridsOf = (rules: readonly Rule[]): Grid[] => {
  const across = merged(rules.filter((rule) => rule.y1 === rule.y2).map((rule) => ({ at: rule.y1, from: rule.x1, to: rule.x2 })))
  const down = merged(rules.filter((rule) => rule.x1 === rule.x2 && rule.y1 !== rule.y2).map((rule) => ({ at: rule.x1, from: rule.y1, to: rule.y2 })))
  const parents = Array.from({ length: across.length + down.length }, (_, index) => index)
  const rootOf = (node: number): number => {
    let at = node
    while (parents[at] !== at) {
      parents[at] = parents[parents[at]!]!
      at = parents[at]!
    }
    return at
  }
  const meets = (a: Line, b: Line): boolean => b.at >= a.from - TOUCH && b.at <= a.to + TOUCH && a.at >= b.from - TOUCH && a.at <= b.to + TOUCH
  across.forEach((line, index) => {
    down.forEach((other, at) => {
      if (meets(line, other)) parents[rootOf(across.length + at)] = rootOf(index)
    })
  })
  const groups = new Map<number, { across: Line[]; down: Line[] }>()
  const groupOf = (node: number) => {
    const root = rootOf(node)
    const group = groups.get(root) ?? { across: [], down: [] }
    groups.set(root, group)
    return group
  }
  across.forEach((line, index) => groupOf(index).across.push(line))
  down.forEach((line, index) => groupOf(across.length + index).down.push(line))
  return [...groups.values()].flatMap((group): Grid[] => {
    if (!group.across.length || !group.down.length) return []
    const xs = edgesOf(group.down, group.across)
    const ys = edgesOf(group.across, group.down)
    if (xs.length < 3 || ys.length < 2 || (xs.length - 1) * (ys.length - 1) > MAX_CELLS) return []
    return [{ xs, ys, cells: cellsOf(xs, ys, group.across, group.down) }]
  })
}

/** Characters of Japanese, Chinese and Korean take about twice the room of others. */
const roomOf = (char: string): number => (char.codePointAt(0)! >= 0x2e80 ? 1 : char === ' ' ? 0.3 : 0.55)

/**
 * The words, with those marked that a line runs through: one a little above
 * their baseline, which no underline and no border of a table is, and which does
 * not reach far beyond the words of its line.
 */
export const struckOf = <T extends Placed>(words: readonly T[], rules: readonly Rule[]): Array<T & { readonly struck?: boolean }> => {
  const across = rules.filter((rule) => rule.y1 === rule.y2).sort((a, b) => a.y1 - b.y1)
  if (!across.length) return [...words]
  /** Where the words of each baseline begin and end. */
  const lines = new Map<number, { left: number; right: number }>()
  for (const { x, y, width } of words) {
    const line = lines.get(Math.round(y)) ?? { left: x, right: x + width }
    lines.set(Math.round(y), { left: Math.min(line.left, x), right: Math.max(line.right, x + width) })
  }
  const firstFrom = (y: number): number => {
    let low = 0
    let high = across.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (across[middle]!.y1 < y) low = middle + 1
      else high = middle
    }
    return low
  }
  return words.flatMap((word): Array<T & { readonly struck?: boolean }> => {
    const near = [-1, 0, 1].flatMap((offset) => lines.get(Math.round(word.y) + offset) ?? [])
    const left = Math.min(...near.map((line) => line.left))
    const right = Math.max(...near.map((line) => line.right))
    const through: Rule[] = []
    for (let at = firstFrom(word.y - word.size * 0.55); at < across.length && across[at]!.y1 <= word.y - word.size * 0.12; at += 1) {
      const rule = across[at]!
      if (rule.x1 < word.x + word.width && rule.x2 > word.x && rule.x1 >= left - word.size && rule.x2 <= right + word.size) through.push(rule)
    }
    if (!through.length || !word.width) return [word]
    const chars = Array.from(word.text)
    const room = chars.reduce((sum, char) => sum + roomOf(char), 0)
    const runs: Array<{ text: string; from: number; to: number; struck: boolean }> = []
    let used = 0
    for (const char of chars) {
      const from = word.x + word.width * used / room
      used += roomOf(char)
      const to = word.x + word.width * used / room
      const struck = through.some((rule) => (from + to) / 2 >= rule.x1 - 1 && (from + to) / 2 <= rule.x2 + 1)
      const run = runs.at(-1)
      if (run && run.struck === struck) {
        run.text += char
        run.to = to
      } else runs.push({ text: char, from, to, struck })
    }
    if (runs.every((run) => !run.struck)) return [word]
    return runs.map((run) => ({ ...word, text: run.text, x: run.from, width: run.to - run.from, ...(run.struck ? { struck: true } : {}) }))
  })
}
