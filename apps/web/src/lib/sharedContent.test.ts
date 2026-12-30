import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import { vSharedContent } from './sharedContent'

const render = (html: string): HTMLElement => mount(
  { template: '<div v-shared-content="content"></div>', props: ['content'], directives: { sharedContent: vSharedContent } },
  { props: { content: { html, token: 'the-token', routes: new Map([['docs/a', '/_share/the-token'], ['docs/a/b', '/_share/the-token/page-b']]) } } },
).element as HTMLElement

describe('the content of a shared page', () => {
  test('reads its files through the link', () => {
    const element = render('<img src="/assets/a/picture.png"><a href="/assets/list.csv">list</a><img src="https://example.com/x.png">')
    const [own, other] = [...element.querySelectorAll('img')].map((image) => image.getAttribute('src'))
    expect(own).toContain('/api/shared/the-token/assets/a/picture.png')
    expect(other).toBe('https://example.com/x.png')
    expect(element.querySelector('a')!.getAttribute('href')).toContain('/api/shared/the-token/assets/list.csv')
  })

  test('leads only to pages that the link opens', () => {
    const element = render(
      '<a href="/docs/a/b#part">below</a> <a href="/docs/a">root</a> <a href="/docs/secret">away</a> '
      + '<a href="/_search?q=x">search</a> <a href="#here">here</a> <a href="https://example.com/docs/a">out</a>',
    )
    expect([...element.querySelectorAll('a')].map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['below', '/_share/the-token/page-b#part'],
      ['root', '/_share/the-token'],
      ['here', '#here'],
      ['out', 'https://example.com/docs/a'],
    ])
    expect(element.textContent).toContain('away')
    expect(element.innerHTML).not.toContain('docs/secret')
  })
})
