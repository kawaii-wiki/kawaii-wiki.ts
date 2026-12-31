import { describe, expect, test } from 'bun:test'
import { renderMarkdown } from './index.ts'

const block = (lang: string, code: string) => renderMarkdown(`\`\`\`${lang}\n${code}\n\`\`\``).html

describe('colouring code', () => {
  test('colours ordinary code, however many lines it has', () => {
    const html = block('ts', Array(500).fill('const value: number = 1').join('\n'))
    expect(html).toContain('hljs-keyword')
  })

  test('shows code with a very long line as it is, without spending seconds on it', () => {
    const started = performance.now()
    for (const language of ['ts', 'cpp', 'ruby', 'js', 'java', 'rust']) {
      const html = block(language, `const a = 1 < 2\n${'a'.repeat(96_000)}`)
      expect(html).toContain(`<code class="language-${language}">const a = 1 &lt; 2\n`)
      expect(html).not.toContain('<span')
    }
    expect(performance.now() - started).toBeLessThan(4000)
  })
})
