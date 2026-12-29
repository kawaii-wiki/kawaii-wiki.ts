/** Which files this wiki can store, by name and by content. */
import { ALLOWED_ASSET_MIME_TYPES, assetExtensionForMime, validateAssetUpload } from '../services/assets.ts'

const MIME_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  // The first type of an extension wins, so the list goes in from its end.
  ...ALLOWED_ASSET_MIME_TYPES.toReversed().map((mime): [string, string] => [assetExtensionForMime(mime) ?? '', mime]),
  ['.jpeg', 'image/jpeg'],
  ['.markdown', 'text/markdown'],
])

/** The type that the name of a file promises, or null when the wiki does not accept such files. */
export const mimeOfFilename = (filename: string): string | null =>
  MIME_BY_EXTENSION.get(/\.[^./]+$/.exec(filename)?.[0].toLowerCase() ?? '') ?? null

/** The type that the content really has, as far as the wiki accepts it. */
export const acceptedMime = async (bytes: Uint8Array, filename: string, declared: string | undefined): Promise<string | null> => {
  for (const type of new Set([declared, mimeOfFilename(filename)])) {
    const mime = type ? await validateAssetUpload(new File([Uint8Array.from(bytes)], filename, { type })) : null
    if (mime?.ok) return mime.value
  }
  return null
}
