/** What the adapter and the converter process say to each other. */
import type { AssembledFile, AssembledPage } from './assemble.ts'

export type DocumentKind = 'docx' | 'pdf'

export interface ConvertRequest {
  readonly kind: DocumentKind
  /** Name of the document in the source. */
  readonly path: string
  readonly pageBytes: number
  readonly assetBytes: number
}

export const convertArguments = {
  write: ({ kind, path, pageBytes, assetBytes }: ConvertRequest): string[] => [kind, path, String(pageBytes), String(assetBytes)],
  read: ([kind, path = '', pageBytes, assetBytes]: readonly string[]): ConvertRequest =>
    ({ kind: kind === 'pdf' ? 'pdf' : 'docx', path, pageBytes: Number(pageBytes), assetBytes: Number(assetBytes) }),
}

export type ConvertedFile = Omit<AssembledFile, 'bytes'> & {
  /** Null for the file of the document itself. */
  readonly base64: string | null
}

export type Conversion =
  | { readonly ok: true; readonly pages: readonly AssembledPage[]; readonly files: readonly ConvertedFile[] }
  | { readonly ok: false; readonly code: string; readonly message: string }
