import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { accentShades, contrast, mix } from './contrast'

const css = readFileSync(join(__dirname, '../app.css'), 'utf8')

/** The tokens a rule of app.css declares, for the ones that are plain colours. */
const tokensOf = (selector: string): Record<string, string> => {
  const start = css.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`app.css has no rule for ${selector}`)
  const body = css.slice(start, css.indexOf('\n}', start))
  return Object.fromEntries([...body.matchAll(/(--[\w-]+): (#[0-9a-f]{6});/g)].map((match) => [match[1]!, match[2]!]))
}

const light = tokensOf(':root')
const dark = { ...light, ...tokensOf('.dark') }
const presets = {
  'classic light': light,
  'classic dark': dark,
  ...Object.fromEntries(['kawaii', 'pop', 'minimal'].flatMap((preset) => [
    [`${preset} light`, { ...light, ...tokensOf(`html[data-theme-preset='${preset}']`) }],
    [`${preset} dark`, { ...dark, ...tokensOf(`html.dark[data-theme-preset='${preset}']`) }],
  ])),
  'gamer light': { ...dark, ...tokensOf("html.dark[data-theme-preset='gamer']") },
  'gamer dark': { ...dark, ...tokensOf("html.dark[data-theme-preset='gamer'][data-theme-mode='dark']") },
}
const accents = ['#c2185b', '#2563eb', '#ffd166', '#22c55e', '#7c3aed', '#000000', '#ffffff']
const surfaces = ['--c-bg', '--c-surface', '--c-surface-muted']
const code = ['keyword', 'title', 'value', 'string', 'built-in', 'comment', 'name'].map((name) => `--hl-${name}`)

describe('theme contrast', () => {
  test('knows the ratios of WCAG', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21)
    expect(contrast('#767676', '#ffffff')).toBeCloseTo(4.54, 1)
    expect(mix('#ff0000', 0.5, '#0000ff')).toBe('#800080')
  })

  test.each(Object.entries(presets))('%s: text and code are readable', (_name, tokens: Record<string, string>) => {
    const tooLow: string[] = []
    const check = (text: string, surface: string): void => {
      const ratio = contrast(tokens[text]!, tokens[surface]!)
      if (ratio < 4.5) tooLow.push(`${text} on ${surface}: ${ratio.toFixed(2)}`)
    }
    for (const surface of surfaces) for (const text of ['--c-text', '--c-text-muted']) check(text, surface)
    for (const text of ['--c-code-text', ...code]) check(text, '--c-code-bg')
    check('--hl-name', '--hl-addition-bg')
    check('--hl-keyword', '--hl-deletion-bg')
    expect(tooLow).toEqual([])
  })

  test.each(Object.entries(presets))('%s: any accent colour is readable', (name, tokens: Record<string, string>) => {
    const tooLow: string[] = []
    for (const accent of accents) {
      const shades = accentShades(accent)
      const text = name === 'gamer light' || name.endsWith('dark') ? shades.onDark : shades.onLight
      for (const surface of surfaces) {
        for (const tint of [0, 0.07, 0.18]) {
          const ratio = contrast(text, mix(accent, tint, tokens[surface]!))
          if (ratio < 4.5) tooLow.push(`${accent} on ${surface} tinted ${tint}: ${ratio.toFixed(2)}`)
        }
      }
      for (const fill of [accent, shades.hover]) if (contrast(shades.text, fill) < 4.5) tooLow.push(`text on ${fill}`)
    }
    expect(tooLow).toEqual([])
  })

  test('the stylesheet starts with the shades of the default accent', () => {
    const shades = accentShades(light['--accent']!)
    expect(light).toMatchObject({
      '--accent-on-light': shades.onLight,
      '--accent-on-dark': shades.onDark,
      '--accent-hover': shades.hover,
      '--c-on-accent': shades.text,
    })
  })
})
