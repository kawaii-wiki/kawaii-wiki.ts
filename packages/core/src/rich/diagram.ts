/**
 * Draw.io and Excalidraw diagrams. A diagram is a PNG file that carries its own
 * source, as both programs write it, so it shows everywhere as a picture and can
 * be edited again. The title of the image says which program edits it:
 *
 *     ![Network](/assets/…-network.drawio.png "kw:drawio v=1")
 */
import type { MarkdownIt } from 'markdown-it'

export const DIAGRAM_SYNTAX_VERSION = 1
export const DIAGRAM_KINDS = ['drawio', 'excalidraw'] as const
export type DiagramKind = (typeof DIAGRAM_KINDS)[number]

export const diagramTitle = (kind: DiagramKind): string => `kw:${kind} v=${DIAGRAM_SYNTAX_VERSION}`

export const diagramKindOfTitle = (title: string | null | undefined): DiagramKind | null => {
  const kind = /^kw:([a-z]+) v=1$/.exec(title ?? '')?.[1]
  return DIAGRAM_KINDS.find((candidate) => candidate === kind) ?? null
}

/** The name of the file of a diagram. Its ending tells the wiki to keep older versions for the history. */
export const diagramFilename = (kind: DiagramKind, title: string): string => {
  const stem = title.normalize('NFKD').replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  return `${stem || 'diagram'}.${kind}.png`
}

export const isDiagramAssetName = (name: string): boolean => new RegExp(`\\.(?:${DIAGRAM_KINDS.join('|')})\\.png$`).test(name)

/** The Markdown of a diagram. The address is one of this wiki or of its file storage. */
export const diagramMarkdown = ({ kind, url, title }: { readonly kind: DiagramKind; readonly url: string; readonly title: string }): string =>
  `![${title.replace(/\s+/g, ' ').trim().replace(/[\\[\]*_`<>]/g, '\\$&')}](${url.replace(/[\s()"<>]/g, (character) => encodeURIComponent(character).replace(/\(/g, '%28').replace(/\)/g, '%29'))} "${diagramTitle(kind)}")`

export interface PlacedDiagram {
  /** Where its Markdown begins and ends in the line. */
  readonly from: number
  readonly to: number
  readonly kind: DiagramKind
  readonly url: string
  readonly title: string
}

/** The diagrams written in a line of Markdown. */
export const diagramsIn = (line: string): PlacedDiagram[] =>
  // A name holds no `[` that is not escaped, so that the search never reads past the next picture.
  [...line.matchAll(/!\[((?:\\[\s\S]|[^[\]\\])*)\]\(([^\s()]+) "([^"]*)"\)/g)].flatMap((match) => {
    const kind = diagramKindOfTitle(match[3])
    const title = match[1]!.replace(/\\([!-/:-@[-`{-~])/g, '$1')
    return kind ? [{ from: match.index, to: match.index + match[0].length, kind, url: match[2]!, title }] : []
  })

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt'])

/** Which program's source a PNG file carries, or null. It reads only the names of its text chunks. */
export const diagramKindOfPng = (bytes: Uint8Array): DiagramKind | null => {
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let offset = 8; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    if (TEXT_CHUNKS.has(type)) {
      const data = bytes.subarray(offset + 8, offset + 8 + Math.min(length, 80))
      const end = data.indexOf(0)
      const keyword = String.fromCharCode(...data.subarray(0, end < 0 ? data.length : end))
      if (keyword === 'mxfile' || keyword === 'mxGraphModel') return 'drawio'
      if (keyword === 'application/vnd.excalidraw+json') return 'excalidraw'
    }
    offset += 12 + length
  }
  return null
}

/** Marks the pictures of diagrams, so that the wiki can show them on paper and offer to edit them. */
export const installDiagramSyntax = (md: MarkdownIt): void => {
  const image = md.renderer.rules.image!
  md.renderer.rules.image = (tokens, index, options, env, self): string => {
    const token = tokens[index]!
    const kind = diagramKindOfTitle(token.attrGet('title') as string | null)
    if (kind) {
      token.attrs = (token.attrs ?? []).filter(([name]) => name !== 'title')
      token.attrSet('class', 'kw-diagram')
      token.attrSet('data-kw-diagram', kind)
    }
    return image(tokens, index, options, env, self)
  }
}
