import type { Directive } from 'vue'
import { t } from './i18n'

const setLabel = (button: HTMLButtonElement, copied: boolean): void => {
  button.textContent = copied ? t('copied') : t('copy')
  button.setAttribute('aria-label', t('copyCode'))
}

/**
 * Add a copy-to-clipboard button to every `<pre>` code block inside `root`.
 * Idempotent: existing buttons are only relabelled, so it is safe to re-run
 * whenever rendered content or the interface language changes.
 */
export function enhanceCodeBlocks(root: HTMLElement): void {
  for (const pre of Array.from(root.querySelectorAll('pre'))) {
    if (pre.classList.contains('wiki-diagram')) continue
    if (pre.dataset.copyReady === '1') {
      const existing = pre.querySelector<HTMLButtonElement>('.wiki-code-copy')
      if (existing) setLabel(existing, existing.dataset.copied === '1')
      continue
    }
    pre.dataset.copyReady = '1'

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'wiki-code-copy'
    setLabel(button, false)
    button.addEventListener('click', () => {
      const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? ''
      void navigator.clipboard?.writeText(code).then(() => {
        button.dataset.copied = '1'
        setLabel(button, true)
        window.setTimeout(() => {
          delete button.dataset.copied
          setLabel(button, false)
        }, 1200)
      })
    })
    pre.appendChild(button)
  }
}

/** `v-code-copy` — enhances code blocks on mount and whenever content updates. */
export const vCodeCopy: Directive<HTMLElement> = {
  mounted: (el) => enhanceCodeBlocks(el),
  updated: (el) => enhanceCodeBlocks(el),
}
