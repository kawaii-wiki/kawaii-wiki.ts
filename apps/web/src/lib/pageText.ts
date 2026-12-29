import type { Page } from './api'

/** The HTML of a page without a first heading that only repeats the title above it. */
export const textWithoutTitle = ({ title, renderedHtml }: Pick<Page, 'title' | 'renderedHtml'>): string => {
  if (typeof document === 'undefined') return renderedHtml
  const template = document.createElement('template')
  template.innerHTML = renderedHtml
  const first = template.content.firstElementChild
  if (first?.tagName === 'H1' && first.textContent?.trim() === title.trim()) first.remove()
  return template.innerHTML
}
