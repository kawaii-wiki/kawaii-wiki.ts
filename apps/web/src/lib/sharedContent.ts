/**
 * The content of a page that is read through a public link. Files are read through the link, and a
 * link in the text leads to another page only when the public link opens that page too.
 */
import type { Directive } from 'vue'
import { normalizePath } from '@kawaii-wiki/core'
import { Api } from './api'
import { localizeBlocks } from './blockText'

export interface SharedContent {
  readonly html: string
  readonly token: string
  /** Where each path that the link opens can be read. */
  readonly routes: ReadonlyMap<string, string>
}

/** Marks a link to another page of the same public link, so that it can be followed in place. */
export const SHARED_ROUTE = 'data-shared-route'

const pathOf = (pathname: string): string => {
  try {
    return normalizePath(decodeURIComponent(pathname))
  } catch {
    return ''
  }
}

const adapt = (root: ParentNode, { token, routes }: SharedContent): void => {
  for (const attribute of ['src', 'poster']) {
    for (const element of root.querySelectorAll(`[${attribute}]`)) {
      element.setAttribute(attribute, Api.sharedAssetUrl(token, element.getAttribute(attribute)!))
    }
  }
  for (const link of root.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')!
    if (href.startsWith('/assets/')) {
      link.setAttribute('href', Api.sharedAssetUrl(token, href))
    } else if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/_share/')) {
      const target = new URL(href, 'http://shared.invalid')
      const route = routes.get(pathOf(target.pathname))
      if (route) {
        link.setAttribute('href', `${route}${target.hash}`)
        link.setAttribute(SHARED_ROUTE, '')
      } else {
        // The rest of the wiki is not part of the link, so this is only text here.
        const text = link.ownerDocument.createElement('span')
        text.append(...link.childNodes)
        link.replaceWith(text)
      }
    }
  }
}

const render = (element: HTMLElement, content: SharedContent): void => {
  // Nothing in a template is loaded, so no address is asked for before it is changed.
  const template = element.ownerDocument.createElement('template')
  template.innerHTML = content.html
  adapt(template.content, content)
  element.replaceChildren(template.content)
  // The words that the wiki writes around what is shown, in the language of the reader.
  localizeBlocks(element)
}

export const vSharedContent: Directive<HTMLElement, SharedContent> = {
  mounted: (element, { value }) => render(element, value),
  updated: (element, { value, oldValue }) => {
    if (value.html !== oldValue?.html || value.token !== oldValue.token) render(element, value)
  },
}
