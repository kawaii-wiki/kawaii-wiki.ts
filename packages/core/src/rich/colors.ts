/**
 * The colours of table cells and status labels are names, not values, so that
 * every theme can draw them readably and no page carries its own CSS.
 */
export const RICH_COLORS = ['gray', 'blue', 'green', 'yellow', 'red', 'purple'] as const
export type RichColor = (typeof RICH_COLORS)[number]

export const isRichColor = (value: unknown): value is RichColor => RICH_COLORS.includes(value as RichColor)

/**
 * The named colour closest to a hex value such as `#fffae6`, for importers.
 * Null for a value that is not a colour, and for white, which is no colour.
 */
export const nearestRichColor = (hex: string): RichColor | null => {
  const digits = hex.trim().replace(/^#/, '')
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  const [red, green, blue] = [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16) / 255) as [number, number, number]
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const lightness = (max + min) / 2
  if (lightness > 0.985) return null
  // Chroma, not saturation: a pale pastel is very saturated and still has a hue to keep.
  const chroma = max - min
  if (chroma < 0.04) return 'gray'
  const sector = max === red
    ? ((green - blue) / chroma + 6) % 6
    : max === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4
  const hue = sector * 60
  if (hue < 20 || hue >= 330) return 'red'
  if (hue < 70) return 'yellow'
  if (hue < 170) return 'green'
  if (hue < 260) return 'blue'
  return 'purple'
}
