import { onScopeDispose } from 'vue'

export type QuoteHighlightName = 'comment-quote' | 'comment-quote-active'

/** Paints ranges without touching the page's elements. Browsers that cannot do it show the markers only. */
export const useQuoteHighlight = (name: QuoteHighlightName): ((ranges: readonly Range[]) => void) => {
  const paint = (ranges: readonly Range[]): void => {
    if (typeof Highlight === 'undefined' || !CSS.highlights) return
    if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges))
    else CSS.highlights.delete(name)
  }
  onScopeDispose(() => paint([]))
  return paint
}
