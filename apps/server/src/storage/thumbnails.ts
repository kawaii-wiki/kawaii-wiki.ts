import { Buffer } from 'node:buffer'
import { isImageAssetMime } from '../services/assets.ts'

/** A small WebP version of an image, or null for other files and for images that cannot be read. */
export const generateImageThumbnail = async (file: File, mime: string): Promise<File | null> => {
  if (!isImageAssetMime(mime)) return null
  try {
    const { default: sharp } = await import('sharp')
    const output = await sharp(Buffer.from(await file.arrayBuffer()), { animated: false })
      .rotate()
      .resize({ width: 360, height: 240, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer()
    return new File([output], 'thumb.webp', { type: 'image/webp' })
  } catch {
    return null
  }
}
