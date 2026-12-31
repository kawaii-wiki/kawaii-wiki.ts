/**
 * Reads a PDF with pdf.js, which takes hostile files: no script of the file is
 * ever run, nothing is fetched and no font or picture is drawn. It runs in the
 * converter process only, with limited time and memory.
 */
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { CommentAnchor } from '@kawaii-wiki/core'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { SourceComment } from '../adapter.ts'
import { commentLines } from '../confluence/comment-text.ts'
import { safeUrl } from '../confluence/urls.ts'
import { CJK, layoutOf, type LayoutPage, type Picture, type Span } from './layout.ts'
import {
  createIssues, DocumentError, MAX_FILE_BYTES, MAX_FILES, type DocumentComment, type DocumentFile, type DocumentModel, type Issues,
  type ReadSettings,
} from './model.ts'
import { pngOf, type PixelKind } from './png.ts'
import type { Rule } from './rules.ts'
import { accountFor, glyphsIn, mayHide, painterOf, seenParts, withoutCopies, type Glyph, type Painter } from './unseen.ts'

const MAX_PAGES = 2_000
const MAX_CHARACTERS = 4_000_000
const MAX_COMMENTS = 2_000
/** Lines of one page that are looked at: more are a drawing. */
const MAX_RULES = 3_000
/** A filled shape this narrow is a line. */
const THIN = 2.5
const MAX_QUOTE = 1_000
/** Pictures smaller than this on the page are icons and bullets. */
const SMALLEST = 24
/** Wider pictures, such as scans, are scaled down. */
const WIDEST = 2_200
const SCALED_TO = 1_600
const MAX_PIXELS = 40_000_000
/** Characters of symbol fonts that pdf.js cannot map, as they stand in bullet lists. */
const SYMBOLS: Readonly<Record<string, string>> = { '\uf0b7': '•', '\uf0a7': '▪', '\uf0d8': '▸', '\uf0fc': '✓', '\uf0a8': '☐', '\uf0fe': '☑', '\uf0e0': '→' }

type Matrix = readonly number[]

interface Pdfjs {
  readonly OPS: Readonly<Record<string, number>>
  readonly Util: { transform(left: Matrix, right: Matrix): number[] }
}

const loadPdfjs = async () => {
  // Pages are never drawn here, so the drawing classes only have to exist.
  const globals = globalThis as Record<string, unknown>
  globals.DOMMatrix ??= class {}
  globals.Path2D ??= class {}
  return await import('pdfjs-dist/legacy/build/pdf.mjs')
}

const clean = (value: string): string =>
  value.replace(/[\uf000-\uf0ff]/g, (char) => SYMBOLS[char] ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')

interface Rect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const holds = (rect: Rect, x: number, y: number): boolean => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom

/** `D:20261231120000+09'00'` as ISO 8601. */
const dateOf = (value: unknown): string | undefined => {
  const match = typeof value === 'string' ? /^D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?(?:([Zz+-])(\d{2})?'?(\d{2})?)?/.exec(value) : null
  if (!match) return undefined
  const [, year, month, day, hour = '00', minute = '00', second = '00', sign, offsetHour = '00', offsetMinute = '00'] = match
  const offset = sign === '+' || sign === '-' ? `${sign}${offsetHour}:${offsetMinute}` : 'Z'
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

interface Note {
  readonly id: string
  readonly parent: string | undefined
  readonly rects: Rect
  readonly body: string
  readonly author: string
  readonly date: string | undefined
}

interface PageReading {
  readonly page: LayoutPage
  readonly notes: readonly Note[]
  readonly hasScript: boolean
  /** Something on the page is kept in the file and not shown. */
  readonly hasHidden: boolean
  readonly characters: number
}

interface Found {
  readonly hash: string
  readonly page: number
  readonly rect: Rect
  readonly width: number
  readonly height: number
  readonly kind: PixelKind
  readonly pixels: Uint8Array | Uint8ClampedArray
}

interface Pixels {
  readonly width: number
  readonly height: number
  readonly kind?: number
  readonly data?: Uint8Array | Uint8ClampedArray
}

/** A stencil, as many scanners write a page of black and white. */
interface Stencil {
  readonly width: number
  readonly height: number
  readonly data: string | Uint8Array
  readonly transform?: number[]
}

/** Scales a large picture down by a whole number, taking the average of the pixels that become one. */
const scaled = (width: number, height: number, kind: PixelKind, pixels: Uint8Array | Uint8ClampedArray): { width: number; height: number; kind: PixelKind; pixels: Uint8Array } | null => {
  const channels = kind === 'rgba' ? 4 : kind === 'rgb' ? 3 : 1
  const factor = Math.ceil(width / SCALED_TO)
  const smallWidth = Math.floor(width / factor)
  const smallHeight = Math.floor(height / factor)
  const stride = kind === 'gray1' ? Math.ceil(width / 8) : width * channels
  if (!smallWidth || !smallHeight || pixels.length < stride * height) return null
  const out = new Uint8Array(smallWidth * smallHeight * channels)
  const sample = (x: number, y: number, channel: number): number =>
    kind === 'gray1' ? ((pixels[y * stride + (x >> 3)]! >> (7 - (x & 7))) & 1) * 255 : pixels[y * stride + x * channels + channel]!
  for (let y = 0; y < smallHeight; y += 1) {
    for (let x = 0; x < smallWidth; x += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        let sum = 0
        for (let down = 0; down < factor; down += 1) {
          for (let across = 0; across < factor; across += 1) sum += sample(x * factor + across, y * factor + down, channel)
        }
        out[(y * smallWidth + x) * channels + channel] = Math.round(sum / (factor * factor))
      }
    }
  }
  // Gray stays gray: a scan of a page of text is one, and takes a fraction of the room.
  return { width: smallWidth, height: smallHeight, kind: kind === 'gray1' ? 'gray8' : kind, pixels: out }
}

/** The straight lines of one painted path, in the coordinates of the page. */
const rulesOf = (OPS: Pdfjs['OPS'], paint: number, data: ArrayLike<number>, place: (x: number, y: number) => number[]): Rule[] => {
  const isFill = paint === OPS.fill || paint === OPS.eoFill
  const isStroke = !isFill && paint !== OPS.endPath
  if (!isFill && !isStroke) return []
  const shapes: number[][][] = []
  for (let at = 0; at < data.length && shapes.length <= MAX_RULES;) {
    const step = data[at++]
    // moveTo, lineTo, curveTo, quadraticCurveTo, closePath
    if (step === 0) shapes.push([place(data[at++]!, data[at++]!)])
    else if (step === 1) shapes.at(-1)?.push(place(data[at++]!, data[at++]!))
    else if (step === 2 || step === 3) {
      at += step === 2 ? 6 : 4
      shapes.pop()
    } else if (step === 4) shapes.at(-1)?.push(shapes.at(-1)![0]!)
    else break
  }
  const rules: Rule[] = []
  const add = (x1: number, y1: number, x2: number, y2: number): void => {
    // A stroke through one space is this short.
    if (Math.abs(x2 - x1) >= 1 || Math.abs(y2 - y1) >= 1) rules.push({ x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) })
  }
  for (const points of shapes) {
    if (isStroke) {
      for (let at = 1; at < points.length; at += 1) {
        const [x1 = 0, y1 = 0] = points[at - 1]!
        const [x2 = 0, y2 = 0] = points[at]!
        if (Math.abs(y2 - y1) <= 0.5) add(x1, y1, x2, y1)
        else if (Math.abs(x2 - x1) <= 0.5) add(x1, y1, x1, y2)
      }
      continue
    }
    const xs = points.map(([x]) => x!)
    const ys = points.map(([, y]) => y!)
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    if (bottom - top <= THIN) add(left, (top + bottom) / 2, right, (top + bottom) / 2)
    else if (right - left <= THIN) add((left + right) / 2, top, (left + right) / 2, bottom)
  }
  return rules
}

interface Painted {
  readonly found: Found[]
  /** Shapes and whatever else paints without being a picture. */
  readonly drawn: number
  readonly rules: Rule[]
  /** Where pictures are painted, also those that are not taken. */
  readonly covered: Rect[]
  /** The characters of the page, where some of them may be hidden. */
  readonly glyphs: Glyph[]
  readonly hasHiddenPicture: boolean
}

const picturesOf = async (
  pdfjs: Pdfjs, page: PDFPageProxy, number: number, toView: (x: number, y: number) => number[], issues: Issues,
  isLayerShown: (layer: unknown) => boolean,
): Promise<Painted> => {
  const operators = await page.getOperatorList({ annotationMode: 0 })
  const { OPS, Util } = pdfjs
  const found: Found[] = []
  /** Shapes and whatever else paints without being a picture. */
  let drawn = 0
  const rules: Rule[] = []
  const covered: Rect[] = []
  const glyphs: Glyph[] = []
  let hasHiddenPicture = false
  const scales = new Map<string, number>()
  const painter: Painter = painterOf({
    OPS,
    multiply: (left, right) => Util.transform(left, right),
    scaleOf: (name) => {
      let scale = scales.get(name)
      if (scale === undefined) {
        scale = (page.commonObjs.has(name) ? (page.commonObjs.get(name) as { fontMatrix?: number[] }).fontMatrix?.[0] : undefined) ?? 0.001
        scales.set(name, scale)
      }
      return scale
    },
    isLayerShown,
    toView,
    glyphs: mayHide(OPS, operators, isLayerShown) ? glyphs : null,
  })
  const load = (id: string): Promise<Pixels | null> => new Promise((resolve) => {
    const store = id.startsWith('g_') ? page.commonObjs : page.objs
    store.get(id, (image: Pixels | null) => resolve(image))
  })
  /** A stencil is black where it paints, which its zero bits do: the same as a picture of one bit. */
  const stencil = async ({ width, height, data }: Stencil): Promise<Pixels | null> => {
    const bits = typeof data === 'string' ? (await load(data))?.data : data
    return bits ? { width, height, kind: 1, data: bits } : null
  }
  const place = (image: Pixels | null, matrix = painter.matrix): void => {
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) =>
      toView(matrix[0]! * u! + matrix[2]! * v! + matrix[4]!, matrix[1]! * u! + matrix[3]! * v! + matrix[5]!))
    const xs = corners.map(([x]) => x!)
    const ys = corners.map(([, y]) => y!)
    const rect = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
    // Counted however small: a scan that is cut into low strips still covers its page.
    covered.push(rect)
    if (rect.right - rect.left < SMALLEST || rect.bottom - rect.top < SMALLEST) {
      issues.add('info', 'small-pictures-dropped', 'Small pictures, such as icons, are left out.', `p. ${number}`)
      return
    }
    const kind: PixelKind | null = image?.kind === 1 ? 'gray1' : image?.kind === 2 ? 'rgb' : image?.kind === 3 ? 'rgba' : null
    if (!image?.data || !kind) {
      issues.add('unsupported', 'picture-unreadable', 'A picture that cannot be read is left out.', `p. ${number}`)
      return
    }
    found.push({
      hash: createHash('sha256').update(`${image.width}x${image.height}:${kind}:`).update(image.data).digest('hex'),
      page: number, rect, width: image.width, height: image.height, kind, pixels: image.data,
    })
  }
  for (let at = 0; at < operators.fnArray.length; at += 1) {
    const operator = operators.fnArray[at]!
    const args = operators.argsArray[at] as unknown[] | null
    painter.take(operator, args)
    const isPicture = operator === OPS.paintImageXObject || operator === OPS.paintInlineImageXObject
      || operator === OPS.paintImageMaskXObject || operator === OPS.paintImageMaskXObjectGroup
    if (operator === OPS.constructPath) {
      drawn += 1
      const data = rules.length < MAX_RULES && painter.isShown ? (args?.[1] as Array<ArrayLike<number> | null> | undefined)?.[0] : null
      if (data) {
        const matrix = painter.matrix
        rules.push(...rulesOf(OPS, args![0] as number, data, (x, y) =>
          toView(matrix[0]! * x + matrix[2]! * y + matrix[4]!, matrix[1]! * x + matrix[3]! * y + matrix[5]!)).slice(0, MAX_RULES - rules.length))
      }
    } else if (operator === OPS.shadingFill || operator === OPS.paintImageXObjectRepeat
      || operator === OPS.paintImageMaskXObjectRepeat || operator === OPS.paintInlineImageXObjectGroup) drawn += 1
    else if (!isPicture || found.length >= MAX_FILES) continue
    else if (!painter.isShown || painter.isClear) hasHiddenPicture = true
    else if (operator === OPS.paintImageXObject) place(await load(String(args?.[0])))
    else if (operator === OPS.paintInlineImageXObject) place(args?.[0] as Pixels)
    else if (operator === OPS.paintImageMaskXObject) place(await stencil(args?.[0] as Stencil))
    else {
      // Strips of one scan, which pdf.js hands over together.
      const strips = args?.[0] as Stencil[]
      for (const each of strips.slice(0, MAX_FILES - found.length)) place(await stencil(each), Util.transform(painter.matrix, each.transform!))
    }
  }
  return { found, drawn, rules, covered, glyphs, hasHiddenPicture }
}

/** Hidden (2) and not to be viewed (32), of the flags of an annotation. */
const UNSEEN_ANNOTATION = 0x22

/** Room around a picture for words that stand on its edge. */
const EDGE = 4

const areaOf = (rect: Rect): number => (rect.right - rect.left) * (rect.bottom - rect.top)

/**
 * The words of a scan are painted unseen over its picture, so that they can be
 * searched: those are what the reader sees there, and stay. Sorted by height.
 */
const judged = (glyphs: readonly Glyph[], covered: readonly Rect[], isScan: boolean): Glyph[] =>
  withoutCopies(glyphs).map((glyph): Glyph => {
    const x = (glyph.x + glyph.endX) / 2
    return glyph.hidden === 'unpainted' && isScan && covered.some((rect) =>
      x >= rect.left - EDGE && x <= rect.right + EDGE && glyph.y >= rect.top - EDGE && glyph.y <= rect.bottom + EDGE)
      ? { ...glyph, hidden: null } : glyph
  }).sort((a, b) => a.y - b.y)

const readPage = async (
  pdfjs: Pdfjs, page: PDFPageProxy, number: number, issues: Issues, pictures: Found[], isLayerShown: (layer: unknown) => boolean,
): Promise<PageReading> => {
  const viewport = page.getViewport({ scale: 1 })
  const toView = (x: number, y: number): number[] => viewport.convertToViewportPoint(x, y) as number[]
  // Before the text: this also loads the fonts, which say what is bold or of one width.
  const { found, drawn, rules, covered, glyphs: painted, hasHiddenPicture } = await picturesOf(pdfjs, page, number, toView, issues, isLayerShown)
  pictures.push(...found)
  // Some scanners cut their picture of a page into strips.
  const isMostlyPicture = covered.reduce((sum, rect) => sum + areaOf(rect), 0) > viewport.width * viewport.height * 0.4
  const glyphs = judged(painted, covered, isMostlyPicture)
  const hidesWords = glyphs.some(({ hidden, words }) => hidden && words.trim())
  let hasHidden = hasHiddenPicture || hidesWords

  const annotations = await page.getAnnotations() as ReadonlyArray<Record<string, unknown>>
  const rectOf = (annotation: Record<string, unknown>): Rect => {
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = annotation.rect as number[]
    const [a = 0, b = 0] = toView(x1, y1)
    const [c = 0, d = 0] = toView(x2, y2)
    return { left: Math.min(a, c), top: Math.min(b, d), right: Math.max(a, c), bottom: Math.max(b, d) }
  }
  const links: Array<{ rect: Rect; url: string }> = []
  const notes: Note[] = []
  const filled: Span[] = []
  let hasScript = Boolean((await page.getJSActions())?.size)
  const unseen = new Set<string>()
  for (const annotation of annotations) {
    const subtype = String(annotation.subtype)
    if (annotation.actions || annotation.action === 'Launch') hasScript = true
    if (Number(annotation.annotationFlags ?? 0) & UNSEEN_ANNOTATION) {
      unseen.add(String(annotation.id))
      const said = (annotation.contentsObj as { str?: string } | undefined)?.str || annotation.fieldValue
      if (said && subtype !== 'Link' && subtype !== 'Popup') hasHidden = true
      continue
    }
    if (subtype === 'Link') {
      const url = safeUrl(String(annotation.url ?? annotation.unsafeUrl ?? ''))
      if (url) links.push({ rect: rectOf(annotation), url })
    } else if (subtype === 'Widget') {
      const rect = rectOf(annotation)
      const value = annotation.fieldValue
      const words = annotation.checkBox || annotation.radioButton
        ? (value && value !== 'Off' ? '☑' : '☐')
        : (Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '')
      const size = Math.min(12, Math.max(6, (rect.bottom - rect.top) * 0.7))
      if (words.trim() && !annotation.password && !annotation.hidden) {
        filled.push({ x: rect.left + 1, y: rect.bottom - (rect.bottom - rect.top - size) / 2 - size * 0.2, width: rect.right - rect.left - 2, size, text: clean(words), bold: false, italic: false, mono: false, link: null })
      }
    } else if (subtype !== 'Popup') {
      const body = clean(String((annotation.contentsObj as { str?: string } | undefined)?.str ?? '')).trim()
      if (body) {
        notes.push({
          id: String(annotation.id),
          parent: annotation.inReplyTo ? String(annotation.inReplyTo) : undefined,
          rects: rectOf(annotation),
          body,
          author: clean(String((annotation.titleObj as { str?: string } | undefined)?.str ?? '')).trim(),
          date: dateOf(annotation.modificationDate),
        })
      }
    }
  }
  // An answer to a note that is not shown is not shown either.
  for (let at = notes.length - 1; at >= 0; at -= 1) {
    if (!unseen.has(notes[at]!.parent ?? '')) continue
    notes.splice(at, 1)
    hasHidden = true
  }

  const content = await page.getTextContent()
  const fonts = new Map<string, { bold: boolean; italic: boolean; mono: boolean }>()
  const fontOf = (name: string) => {
    let known = fonts.get(name)
    if (!known) {
      const font = page.commonObjs.has(name) ? page.commonObjs.get(name) as { name?: string; bold?: boolean; black?: boolean; italic?: boolean } : null
      const written = font?.name ?? ''
      known = {
        bold: Boolean(font?.bold || font?.black) || /bold|black|heavy|semibold|[-,]bd\b|w[6-9]\b/i.test(written),
        italic: Boolean(font?.italic) || /italic|oblique/i.test(written),
        // Its name, not what the file says of its widths, which office programs set on any font.
        mono: /courier|consolas|menlo|source[ -]?code|mono(?!type)|inconsolata|fira[ -]?code|typewriter|lucida[ -]?console/i.test(written),
      }
      fonts.set(name, known)
    }
    return known
  }

  /** A run of words as the spans of the layout: one, or several where a link covers some of it. */
  const spansOf = (words: string, x: number, width: number, y: number, size: number, fontName: string, slant: number): Span[] => {
    const font = fontOf(fontName)
    // Many Japanese and Chinese fonts have one width for every character, also in running text.
    // Office programs slant a font that has no italic of its own.
    const span: Span = { x, y, width, size, text: words, link: null, ...font, italic: font.italic || Math.abs(slant) > size * 0.15, mono: font.mono && !CJK.test(words) }
    // The rectangle of a link may reach a hair into the words beside its own.
    const enough = Math.min(size * 0.4, width / 2)
    const link = links.find(({ rect }) => Math.min(rect.right, x + width) - Math.max(rect.left, x) > enough
      && holds(rect, Math.min(Math.max(x + width / 2, rect.left), rect.right), y - size * 0.3))
    if (!link || !width || !words.trim()) return [span]
    // A link may cover only some words of a run. Its share of the width says which.
    const length = words.length
    const cut = (at: number): number => Math.max(0, Math.min(length, Math.round((at - x) / width * length)))
    let from = cut(link.rect.left)
    let to = cut(link.rect.right)
    if (to - from >= length * 0.85 || to <= from) return [{ ...span, link: link.url }]
    // Words are not cut apart. Japanese and Chinese have no spaces to say where one ends.
    const within = (at: number): boolean => [words[at - 1]!, words[at]!].every((char) => !/\s/.test(char) && !CJK.test(char))
    while (from > 0 && from < length && within(from)) from -= 1
    while (to > 0 && to < length && within(to)) to += 1
    return ([[0, from, null], [from, to, link.url], [to, length, null]] as const).flatMap(([start, end, address]) => (end > start
      ? [{ ...span, x: x + width * start / length, width: width * (end - start) / length, text: words.slice(start, end), link: address }] : []))
  }

  const spans: Span[] = []
  let rotated = ''
  let characters = 0
  for (const item of content.items) {
    if (!('str' in item)) continue
    const words = clean(item.str)
    if (!words) continue
    const transform = pdfjs.Util.transform(viewport.transform, item.transform as number[])
    const [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0] = transform
    const size = Math.hypot(c, d) || item.height || 10
    // pdf.js fills a wide gap, such as that between columns, with one space. The gap says more without it.
    if (!words.trim() && item.width > size) continue
    const vertical = content.styles[item.fontName]?.vertical
    const run = { x, y, along: [a / (Math.hypot(a, b) || 1), b / (Math.hypot(a, b) || 1)] as const, width: item.width, size }
    const inside = hidesWords && !vertical ? glyphsIn(glyphs, run) : []
    // Where a page hides words, where the letters of vertical text stand is not worked out, so it is left out.
    if (hidesWords && vertical) continue
    // What cannot be placed glyph by glyph on a page that hides words is not taken on trust.
    const parts = hidesWords && (inside.some(({ hidden }) => hidden) || !accountFor(inside, words))
      ? seenParts(inside, run).map((part) => ({ words: part.text, from: part.from, width: part.to - part.from }))
      : [{ words, from: 0, width: item.width }]
    const isRotated = Math.abs(Math.atan2(b, a)) > 0.15
    for (const part of parts) {
      characters += part.words.trim().length
      if (vertical) rotated += part.words
      else if (isRotated) rotated += ` ${part.words}`
      else if (x > viewport.width + size || x + item.width < -size || y < -size || y > viewport.height + size) {
        issues.add('info', 'off-page-text', 'Words outside the edges of a page are left out.', `p. ${number}`)
      } else spans.push(...spansOf(part.words, x + part.from, part.width, y, size, item.fontName, c))
    }
  }
  if (rotated.trim()) {
    issues.add('lossy', 'rotated-text', 'Words written at an angle or from top to bottom, such as a watermark, are put at the end of their page.', `p. ${number}`)
    spans.push({ x: 0, y: viewport.height, width: viewport.width, size: 10, text: rotated.trim(), bold: false, italic: false, mono: false, link: null })
  }
  if (hasHidden) issues.add('lossy', 'hidden-text', 'Hidden text is not imported.', `p. ${number}`)
  if (!characters) {
    if (isMostlyPicture) {
      issues.add('lossy', 'scanned-page', 'A page is a picture, such as a scan. Its words cannot be searched or edited: text recognition (OCR) is not done.', `p. ${number}`)
    } else if (drawn > 0 && !found.length) {
      issues.add('unsupported', 'drawing-page-dropped', 'A page without any text, such as a drawing, is left out.', `p. ${number}`)
    }
  }
  return { page: { width: viewport.width, height: viewport.height, spans: [...spans, ...filled], pictures: [], rules }, notes, hasScript, hasHidden, characters }
}

const open = async (bytes: Uint8Array) => {
  const pdfjs = await loadPdfjs()
  const root = dirname(Bun.resolveSync('pdfjs-dist/package.json', import.meta.dir))
  const task = pdfjs.getDocument({
    data: bytes,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    // The character maps of Japanese, Chinese and Korean fonts that are not part of the file.
    cMapUrl: `${join(root, 'cmaps')}/`,
    cMapPacked: true,
    wasmUrl: `${join(root, 'wasm')}/`,
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    fontExtraProperties: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    maxImageSize: MAX_PIXELS,
  })
  try {
    return { pdfjs: pdfjs as unknown as Pdfjs, task, document: await task.promise as PDFDocumentProxy }
  } catch (error) {
    await task.destroy().catch(() => undefined)
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new DocumentError('encrypted', 'The file is protected by a password. Remove the password and import it in a new import.')
    }
    throw new DocumentError('corrupt', 'The file is damaged or is not a PDF.')
  }
}

export const readPdf = async (bytes: Uint8Array, settings: ReadSettings): Promise<DocumentModel> => {
  const { pdfjs, task, document } = await open(bytes)
  try {
    if (document.numPages > MAX_PAGES) throw new DocumentError('document-too-large', `The document has more than ${MAX_PAGES} pages.`)
    const issues = createIssues()
    const pictures: Found[] = []
    const readings: PageReading[] = []
    let characters = 0
    let damaged = 0
    const layers = await document.getOptionalContentConfig()
    const isLayerShown = (layer: unknown): boolean => layers.isVisible(layer as Parameters<typeof layers.isVisible>[0])
    for (let number = 1; number <= document.numPages; number += 1) {
      try {
        const page = await document.getPage(number)
        const reading = await readPage(pdfjs, page, number, issues, pictures, isLayerShown)
        readings.push(reading)
        characters += reading.characters
        page.cleanup()
      } catch (error) {
        if (error instanceof DocumentError) throw error
        damaged += 1
        issues.add('unsupported', 'page-unreadable', 'A page is damaged and is left out.', `p. ${number}`)
        readings.push({ page: { width: 612, height: 792, spans: [], pictures: [] }, notes: [], hasScript: false, hasHidden: false, characters: 0 })
      }
      if (characters > MAX_CHARACTERS) throw new DocumentError('document-too-large', 'The document has more text than one import can take.')
    }
    if (damaged === document.numPages) throw new DocumentError('corrupt', 'No page of the file can be read.')

    // Pictures that are on most pages are logos and backgrounds, not content.
    const pagesOf = new Map<string, Set<number>>()
    for (const { hash, page } of pictures) pagesOf.set(hash, (pagesOf.get(hash) ?? new Set()).add(page))
    const files: DocumentFile[] = []
    const addresses = new Map<string, string>()
    const placed: Picture[][] = readings.map(() => [])
    let total = 0
    for (const found of pictures) {
      const on = pagesOf.get(found.hash)!.size
      const where = `p. ${found.page}`
      if (document.numPages > 2 && on >= 3 && on >= document.numPages * 0.5) {
        issues.add('info', 'repeated-pictures-dropped', 'Pictures that are on most pages, such as logos, are left out.', where)
        continue
      }
      let address = addresses.get(found.hash)
      if (!address) {
        const small = found.width > WIDEST ? scaled(found.width, found.height, found.kind, found.pixels) : null
        const png = small ? pngOf(small.width, small.height, small.kind, small.pixels) : pngOf(found.width, found.height, found.kind, found.pixels)
        if (!png || png.byteLength > settings.assetBytes || files.length >= MAX_FILES || total + png.byteLength > MAX_FILE_BYTES) {
          issues.add('unsupported', 'files-capped', 'Some pictures are too large or too many, and are left out.', where)
          continue
        }
        if (small) issues.add('info', 'pictures-scaled', 'Very large pictures are scaled down.', where)
        total += png.byteLength
        const key = `page${found.page}-${files.length + 1}.png`
        files.push({ key, filename: key, bytes: png })
        address = settings.fileAddress(key)
        addresses.set(found.hash, address)
      }
      const { left, top, right, bottom } = found.rect
      placed[found.page - 1]!.push({ x: left, y: top, width: right - left, height: bottom - top, address })
    }

    const layout = layoutOf(readings.map(({ page }, index) => ({ ...page, pictures: placed[index]! })), issues)

    const comments: DocumentComment[] = []
    // A file may name one note on several pages. It is one comment.
    const byId = new Map<string, { note: Note; page: number }>()
    readings.forEach(({ notes }, index) => {
      for (const note of notes) if (!byId.has(note.id)) byId.set(note.id, { note, page: index + 1 })
    })
    const noted = [...byId.values()].slice(0, MAX_COMMENTS)
    const keys = new Set(noted.map(({ note }) => note.id))
    for (const { note, page } of noted) {
      const words = readings[page - 1]!.page.spans
        .filter((span) => holds(note.rects, span.x + span.width / 2, span.y - span.size * 0.3))
        .map(({ text }) => text).join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE)
      const anchor: CommentAnchor | undefined = words
        ? { blockId: '', kind: 'paragraph', quote: words, exact: words, prefix: '', suffix: '', blockText: words, position: 0, lost: false }
        : undefined
      let at = 0
      layout.places.forEach((place, index) => {
        if (place.page < page || (place.page === page && place.y <= note.rects.bottom + 2)) at = index
      })
      const reply = note.parent !== undefined && keys.has(note.parent) && note.parent !== note.id
      const comment: SourceComment = {
        key: note.id,
        ...(reply ? { parentKey: note.parent } : {}),
        ...(note.author ? { author: { key: '', name: note.author } } : {}),
        ...(note.date ? { createdAt: note.date } : {}),
        body: commentLines(note.body.split(/\r\n?|\n/)),
        ...(anchor && !reply ? { anchor, marked: true } : {}),
      }
      comments.push({ at, comment })
    }

    const attachments = await document.getAttachments()
    const hasScript = Boolean((await document.getJSActions())?.size) || readings.some((reading) => reading.hasScript)
    if (hasScript) issues.add('unsupported', 'scripts-dropped', 'The document holds scripts or actions. They are not imported and never run.')
    if (attachments?.size) {
      issues.add('unsupported', 'embedded-files', 'Files embedded in the PDF are not imported.', [...attachments.keys()].slice(0, 5).join(', ').slice(0, 200))
    }
    issues.add('lossy', 'pdf-layout', 'A PDF has no headings, lists or tables of its own: they are guessed from where the words stand. Check them, and drawings, against the file.')

    const withheld = [
      ...(hasScript || attachments?.size ? ['scripts or files inside it'] : []),
      ...(readings.some((reading) => reading.hasHidden) ? ['hidden text'] : []),
    ]
    return {
      title: layout.title,
      entries: layout.entries,
      notes: new Map(),
      comments,
      files,
      issues: issues.list(),
      withheld: withheld.length ? withheld.join(', ') : null,
    }
  } finally {
    await task.destroy().catch(() => undefined)
  }
}
