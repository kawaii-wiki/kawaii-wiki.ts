import { describe, expect, test } from 'vitest'
import { editableDomToMarkdown, markdownToEditableHtml } from './visualMarkdown'

const roundTrip = (markdown: string): string => {
  const root = document.createElement('div')
  root.innerHTML = markdownToEditableHtml(markdown)
  return editableDomToMarkdown(root)
}

describe('visual Markdown conversion', () => {
  test('round-trips supported headings, inline formatting, lists, tables, and callouts', () => {
    const markdown = [
      '# Title',
      '',
      'Hello **bold** and *italic* with [a link](https://example.com).',
      '',
      '- one',
      '- two',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| A | B |',
      '',
      '```callout',
      'type: warning',
      'title: Check this',
      '',
      'Callout body',
      '```',
      '',
    ].join('\n')

    expect(roundTrip(markdown)).toBe(markdown)
  })

  test('preserves unsupported fenced blocks as raw Markdown', () => {
    const markdown = '```event\ntitle: Release\nstart: 2026-07-10 12:00\n```\n'
    expect(roundTrip(markdown)).toBe(markdown)
  })

  test('keeps the id of a callout, by which comments find it', () => {
    const markdown = '```callout\nid: release-note\ntype: info\ntitle: Release\n\nOn Monday\n```\n'
    expect(roundTrip(markdown)).toBe(markdown)
  })

  test('takes no title from the text of a callout whose title was typed over', () => {
    const root = document.createElement('div')
    root.innerHTML = markdownToEditableHtml('```callout\ntype: info\ntitle: Notice\n\nFirst\n\nSecond\n```\n')
    root.querySelector('[data-callout-title]')!.remove()
    root.querySelector('[data-callout-body] p')!.remove()
    expect(editableDomToMarkdown(root)).toBe('```callout\ntype: info\ntitle: \n\nSecond\n```\n')
  })

  test('keeps a sentence in a callout that begins like an id', () => {
    const sentence = 'id: the employee number is required'
    expect(roundTrip(`\`\`\`callout\ntype: info\n${sentence}\n\`\`\`\n`)).toBe(`\`\`\`callout\ntype: info\ntitle: info\n\n${sentence}\n\`\`\`\n`)
  })

  test.each([
    'Set max_retries, then ask [@Ana](/_u/u-1).',
    'Ask @john_doe or [@Ana](/_u/u-1), and [@Bo](/_u/u-2).',
    '[@Ana](/_u/u-1) and snake_case, or _u',
    'Both `_a` and `b_` stay, like 山田_太郎_様',
    'Not \\_emphasized\\_ and \\[no link](/a_b)',
    'Call __init__ or see https://example.com/_a/_b_c',
    'A gap _ here _ is nothing',
  ])('leaves underscores that emphasize nothing as they are: %s', (text) => {
    expect(roundTrip(`${text}\n`)).toBe(`${text}\n`)
  })

  test('reads underscores around words as emphasis, also around names, links and code', () => {
    expect(roundTrip('This is _important_.\n')).toBe('This is *important*.\n')
    expect(roundTrip('(_set max_retries first_)\n')).toBe('(*set max_retries first*)\n')
    expect(roundTrip('_ask [@Ana](/_u/u-1) about `a_`_, now\n')).toBe('*ask [@Ana](/_u/u-1) about `a_`*, now\n')
  })
})

// A browser splits a title at a line break, and puts what follows the selection into the second one.
test('keeps what a browser left in a second title of a callout, or beside its parts', () => {
  const root = document.createElement('div')
  root.innerHTML = markdownToEditableHtml('```callout\ntype: info\ntitle: Notice\n\nBody\n```\n')
  const callout = root.querySelector('aside')!
  const second = document.createElement('div')
  second.dataset.calloutTitle = 'true'
  second.textContent = 'First line'
  callout.querySelector('[data-callout-body]')!.before(second)
  callout.append('Beside')
  expect(editableDomToMarkdown(root)).toBe('```callout\ntype: info\ntitle: Notice\n\nFirst line\n\nBody\n\nBeside\n```\n')
})

