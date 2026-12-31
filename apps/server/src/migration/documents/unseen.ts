/**
 * Which words of a page of a PDF its reader does not see: painted with neither
 * fill nor stroke, painted fully transparent, or in a layer that is switched
 * off. pdf.js hands them over with the others, often in one run, so where each
 * character stands is worked out from the drawing operators, as pdf.js does it
 * to draw them.
 */

type Matrix = readonly number[]

/** A character as it stands on the page, from where to where its baseline goes. */
export interface Glyph {
  readonly x: number
  readonly y: number
  readonly endX: number
  readonly endY: number
  readonly words: string
  /** Null: it is seen. A layer that is off hides for certain; unpainted words may be the text of a scan. */
  readonly hidden: 'layer' | 'unpainted' | null
}

interface State {
  matrix: Matrix
  /** Of glyph widths, in text space. */
  scale: number
  size: number
  direction: number
  charSpacing: number
  wordSpacing: number
  hScale: number
  leading: number
  rise: number
  mode: number
  fillAlpha: number
  strokeAlpha: number
}

interface Drawn {
  readonly unicode?: string
  readonly width?: number
  readonly isSpace?: boolean
}

export interface Painter {
  /** Whether what is painted from here on stands in a layer that is shown. */
  readonly isShown: boolean
  /** Whether a fully transparent fill is set, which also hides a picture. */
  readonly isClear: boolean
  /** The transformation of the page as it stands. */
  readonly matrix: Matrix
  /** Takes one operator. */
  take(operator: number, args: unknown[] | null): void
}

export interface PainterSettings {
  readonly OPS: Readonly<Record<string, number>>
  readonly multiply: (left: Matrix, right: Matrix) => number[]
  /** The width of one unit of a glyph of a font, in text space. */
  readonly scaleOf: (font: string) => number
  readonly isLayerShown: (layer: unknown) => boolean
  readonly toView: (x: number, y: number) => number[]
  /** Characters are told where this is given: working them out is only needed where something may be hidden. */
  readonly glyphs: Glyph[] | null
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** Text that is neither filled nor stroked (3), or only cuts out what is painted later (7). */
const UNPAINTED_MODES: ReadonlySet<number> = new Set([3, 7])

const alphaOf = (entries: unknown, key: string): number | undefined => {
  const found = Array.isArray(entries) ? (entries as unknown[][]).find(([name]) => name === key)?.[1] : undefined
  return typeof found === 'number' ? found : undefined
}

/** Whether a list of operators can hide anything at all. */
export const mayHide = (
  OPS: PainterSettings['OPS'], operators: { readonly fnArray: ArrayLike<number>; readonly argsArray: ArrayLike<unknown> }, isLayerShown: PainterSettings['isLayerShown'],
): boolean => {
  for (let at = 0; at < operators.fnArray.length; at += 1) {
    const operator = operators.fnArray[at]
    const args = operators.argsArray[at] as unknown[] | null
    if (operator === OPS.setTextRenderingMode && UNPAINTED_MODES.has(Number(args?.[0]))) return true
    if (operator === OPS.setGState && (alphaOf(args?.[0], 'ca') === 0 || alphaOf(args?.[0], 'CA') === 0)) return true
    if (operator === OPS.beginMarkedContentProps && args?.[0] === 'OC' && !isLayerShown(args[1])) return true
  }
  return false
}

/** Follows the state of the page through its operators. */
export const painterOf = ({ OPS, multiply, scaleOf, isLayerShown, toView, glyphs }: PainterSettings): Painter => {
  let state: State = {
    matrix: IDENTITY, scale: 0.001, size: 0, direction: 1, charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0, rise: 0, mode: 0, fillAlpha: 1, strokeAlpha: 1,
  }
  const stack: State[] = []
  /** For each piece of marked content that is open, whether it is shown. */
  const layers: boolean[] = []
  let textMatrix: Matrix = IDENTITY
  let x = 0
  let y = 0
  let lineX = 0
  let lineY = 0

  const save = (): void => void stack.push({ ...state })
  const restore = (): void => {
    state = stack.pop() ?? state
  }
  const moveText = (byX: number, byY: number): void => {
    lineX += byX
    lineY += byY
    x = lineX
    y = lineY
  }
  const isShown = (): boolean => layers.at(-1) ?? true

  const place = (atX: number, atY: number): number[] => {
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = textMatrix
    const [u, v] = [a * atX + c * atY + e, b * atX + d * atY + f]
    const [m = 1, n = 0, o = 0, p = 1, q = 0, r = 0] = state.matrix
    return toView(m * u + o * v + q, n * u + p * v + r)
  }

  const show = (drawn: ReadonlyArray<Drawn | number>): void => {
    if (!glyphs) return
    const { mode, fillAlpha, strokeAlpha, size, scale, hScale, direction, charSpacing, wordSpacing, rise } = state
    const isFilled = [0, 2, 4, 6].includes(mode) && fillAlpha > 0
    const isStroked = [1, 2, 5, 6].includes(mode) && strokeAlpha > 0
    const hidden = !isShown() ? 'layer' : isFilled || isStroked ? null : 'unpainted'
    let advance = 0
    for (const glyph of drawn) {
      if (typeof glyph === 'number') {
        advance -= glyph * size / 1_000
        continue
      }
      const width = (glyph.width ?? 0) * size * scale
      const [startX = 0, startY = 0] = place(x + advance * hScale, y + rise)
      const [endX = 0, endY = 0] = place(x + (advance + width * direction) * hScale, y + rise)
      if (glyph.unicode) glyphs.push({ x: startX, y: startY, endX, endY, words: glyph.unicode, hidden })
      advance += width * direction + ((glyph.isSpace ? wordSpacing : 0) + charSpacing) * direction
    }
    x += advance * hScale
  }

  return {
    get isShown() { return isShown() },
    get isClear() { return state.fillAlpha === 0 },
    get matrix() { return state.matrix },
    take(operator, args) {
      const number = (at = 0): number => Number(args?.[at] ?? 0)
      switch (operator) {
        case OPS.save: return save()
        case OPS.restore: return restore()
        case OPS.transform:
          state.matrix = multiply(state.matrix, args as number[])
          return
        case OPS.paintFormXObjectBegin:
          save()
          if (args?.[0]) state.matrix = multiply(state.matrix, args[0] as number[])
          return
        case OPS.paintFormXObjectEnd: return restore()
        case OPS.setGState: {
          state.fillAlpha = alphaOf(args?.[0], 'ca') ?? state.fillAlpha
          state.strokeAlpha = alphaOf(args?.[0], 'CA') ?? state.strokeAlpha
          const font = (args?.[0] as unknown[][] | undefined)?.find(([name]) => name === 'Font')?.[1] as [string, number] | undefined
          if (font) [state.scale, state.size] = [scaleOf(font[0]), Math.abs(font[1])]
          return
        }
        case OPS.beginMarkedContent:
          layers.push(isShown())
          return
        case OPS.beginMarkedContentProps:
          layers.push(isShown() && (args?.[0] !== 'OC' || isLayerShown(args[1])))
          return
        case OPS.endMarkedContent:
          layers.pop()
          return
        case OPS.beginText:
          textMatrix = IDENTITY
          x = y = lineX = lineY = 0
          return
        case OPS.setFont:
          state.scale = scaleOf(String(args?.[0]))
          state.size = Math.abs(number(1))
          state.direction = number(1) < 0 ? -1 : 1
          return
        case OPS.setCharSpacing:
          state.charSpacing = number()
          return
        case OPS.setWordSpacing:
          state.wordSpacing = number()
          return
        case OPS.setHScale:
          state.hScale = number() / 100
          return
        case OPS.setLeading:
          state.leading = -number()
          return
        case OPS.setTextRise:
          state.rise = number()
          return
        case OPS.setTextRenderingMode:
          state.mode = number()
          return
        case OPS.moveText: return moveText(number(0), number(1))
        case OPS.setLeadingMoveText:
          state.leading = number(1)
          return moveText(number(0), number(1))
        case OPS.setTextMatrix:
          textMatrix = Array.from(args?.[0] as ArrayLike<number>)
          x = y = lineX = lineY = 0
          return
        case OPS.nextLine: return moveText(0, state.leading)
        case OPS.showText: return show(args?.[0] as Array<Drawn | number>)
      }
    },
  }
}

/** Where a run of text stands: from where, in which direction, how far and how high. */
export interface Run {
  readonly x: number
  readonly y: number
  /** A vector of length one. */
  readonly along: readonly [number, number]
  readonly width: number
  readonly size: number
}

/**
 * The characters of the page that make up a run, in the order of reading. The
 * glyphs are sorted by their height, so that a run that lies level finds its
 * own without going through all of them.
 */
export const glyphsIn = (sorted: readonly Glyph[], { x, y, along: [a, b], width, size }: Run): Glyph[] => {
  let from = 0
  const isLevel = Math.abs(b) < 0.01
  if (isLevel) {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (sorted[middle]!.y < y - size * 0.3) low = middle + 1
      else high = middle
    }
    from = low
  }
  const found: Array<{ glyph: Glyph; at: number }> = []
  for (let index = from; index < sorted.length; index += 1) {
    const glyph = sorted[index]!
    if (isLevel && glyph.y > y + size * 0.3) break
    const [dx, dy] = [(glyph.x + glyph.endX) / 2 - x, (glyph.y + glyph.endY) / 2 - y]
    const at = dx * a + dy * b
    if (at >= -0.5 && at <= width + 0.5 && Math.abs(dy * a - dx * b) <= size * 0.3) found.push({ glyph, at })
  }
  return found.sort((first, second) => first.at - second.at).map(({ glyph }) => glyph)
}

/**
 * Without what only repeats words that are seen at the same place, as a second
 * unpainted copy for searching or a faked bold does: nothing is hidden by it.
 */
export const withoutCopies = (glyphs: readonly Glyph[]): Glyph[] => {
  const keyOf = (x: number, y: number, words: string): string => `${Math.round(x)} ${Math.round(y)} ${words}`
  const seen = new Set(glyphs.flatMap(({ x, y, words, hidden }) => (hidden ? [] : [keyOf(x, y, words)])))
  return glyphs.filter(({ x, y, words, hidden }) => !hidden || ![-1, 0, 1].some((by) => seen.has(keyOf(x + by, y, words))))
}

const charactersOf = (words: string): string => words.normalize('NFKC').replace(/[\s\p{C}]/gu, '')

/**
 * Whether every character of a run was found among the glyphs. Where one is
 * not, where the letters stand was not worked out right, and the run as a whole
 * cannot be trusted to hold only what is seen.
 */
export const accountFor = (glyphs: readonly Glyph[], words: string): boolean => {
  const left = new Map<string, number>()
  for (const character of charactersOf(glyphs.map((glyph) => glyph.words).join(''))) left.set(character, (left.get(character) ?? 0) + 1)
  return [...charactersOf(words)].every((character) => {
    const count = left.get(character) ?? 0
    left.set(character, count - 1)
    return count > 0
  })
}

/** The parts of a run that are seen, each with where it begins and ends along the run. */
export const seenParts = (glyphs: readonly Glyph[], run: Run): Array<{ text: string; from: number; to: number }> => {
  const parts: Array<{ text: string; from: number; to: number }> = []
  const { x, y, along: [a, b], size } = run
  for (const glyph of glyphs) {
    if (glyph.hidden) continue
    const from = (glyph.x - x) * a + (glyph.y - y) * b
    const to = (glyph.endX - x) * a + (glyph.endY - y) * b
    const last = parts.at(-1)
    // Where hidden words stood there is room, and what follows is a part of its own.
    if (last && from - last.to <= size) {
      // Words that are set apart without a space between them in the file.
      last.text += (from - last.to > size * 0.25 && !/\s$/.test(last.text) && !/^\s/.test(glyph.words) ? ' ' : '') + glyph.words
      last.to = to
    } else parts.push({ text: glyph.words, from, to })
  }
  return parts.filter(({ text }) => text.trim())
}
