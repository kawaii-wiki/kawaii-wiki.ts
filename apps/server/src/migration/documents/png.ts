/** Writes the pixels of a picture as a PNG file. */
import { crc32, deflateSync } from 'node:zlib'

/** How pdf.js hands over pixels, and gray of 8 bits for a gray picture that was scaled down. */
export type PixelKind = 'gray1' | 'gray8' | 'rgb' | 'rgba'

const chunk = (type: string, data: Uint8Array): Buffer => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  out.set(data, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** Null when there are fewer pixels than the size says. */
export const pngOf = (width: number, height: number, kind: PixelKind, pixels: Uint8Array | Uint8ClampedArray): Uint8Array | null => {
  const channels = kind === 'rgb' ? 3 : kind === 'rgba' ? 4 : 1
  const stride = kind === 'gray1' ? Math.ceil(width / 8) : width * channels
  if (width < 1 || height < 1 || pixels.length < stride * height) return null
  const row = width * channels
  const raw = Buffer.alloc((row + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const at = y * (row + 1) + 1
    if (kind !== 'gray1') raw.set(pixels.subarray(y * stride, y * stride + row), at)
    else {
      for (let x = 0; x < width; x += 1) raw[at + x] = (pixels[y * stride + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, kind === 'rgb' ? 2 : kind === 'rgba' ? 6 : 0, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array()),
  ])
}
