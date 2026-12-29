type Rgb = readonly [number, number, number]

const parse = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

const format = (rgb: Rgb): string =>
  `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`

/** `share` of `color` over `base`, as `color-mix(in srgb, …)` does. Colours are `#rrggbb`. */
export const mix = (color: string, share: number, base: string): string => {
  const [over, under] = [parse(color), parse(base)]
  return format([0, 1, 2].map((index) => over[index]! * share + under[index]! * (1 - share)) as unknown as Rgb)
}

const luminance = (color: string): number => {
  const [red, green, blue] = parse(color).map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as unknown as Rgb
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** The contrast ratio that WCAG 2 defines, from 1 to 21. */
export const contrast = (one: string, other: string): number => {
  const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

const TEXT_CONTRAST = 4.5
const BLACK = '#000000'
const WHITE = '#ffffff'

/**
 * The surfaces that are hardest to read on: the darkest of the light presets and the lightest of the
 * dark ones, tinted like a selected item.
 */
const HARDEST_LIGHT = '#efeff0'
const HARDEST_DARK = '#363b42'
const SELECTED_TINT = 0.18

const readable = (accent: string, surface: string, towards: string): string => {
  const background = mix(accent, SELECTED_TINT, surface)
  for (let share = 1; share > 0; share -= 0.02) {
    const candidate = mix(accent, share, towards)
    if (contrast(candidate, background) >= TEXT_CONTRAST) return candidate
  }
  return towards
}

export interface AccentShades {
  /** The accent as text or as an outline on light and on dark surfaces. */
  readonly onLight: string
  readonly onDark: string
  /** Text on a surface that is filled with the accent, and that surface under the pointer. */
  readonly text: string
  readonly hover: string
}

/** An administrator may choose any accent colour. These shades of it stay readable. */
export const accentShades = (accent: string): AccentShades => {
  const text = contrast(WHITE, accent) >= TEXT_CONTRAST ? WHITE : BLACK
  return {
    onLight: readable(accent, HARDEST_LIGHT, BLACK),
    onDark: readable(accent, HARDEST_DARK, WHITE),
    text,
    hover: mix(accent, 0.82, text === WHITE ? BLACK : WHITE),
  }
}
