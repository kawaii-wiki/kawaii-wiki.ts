// @vitest-environment node
import { createGenerator } from 'unocss'
import { expect, test } from 'vitest'
import unoConfig from '../../uno.config'

test('every shared style reaches the style sheet', async () => {
  const names = Object.keys(unoConfig.shortcuts as Record<string, string>)
  const uno = await createGenerator({ ...unoConfig, safelist: [] })
  const { matched } = await uno.generate(`<a class="${names.join(' ')}">`, { preflights: false })
  expect([...matched].sort()).toEqual([...names].sort())
})
