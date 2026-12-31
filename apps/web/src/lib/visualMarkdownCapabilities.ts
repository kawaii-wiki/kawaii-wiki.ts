import { t } from './i18n'

const add = (items: string[], value: string): void => {
  if (!items.includes(value)) items.push(value)
}
/** Markdown constructs intentionally kept as raw blocks by the visual editor. */
export const unsupportedVisualMarkdownFeatures = (markdown: string): string[] => {
  const features: string[] = []
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const fences = [...normalized.matchAll(/^```([^\s`]*)/gm)]
    .map((match) => (match[1] ?? '').toLowerCase())
    .filter((name) => name && name !== 'callout' && name !== 'embed' && name !== 'synced')
  if (fences.length) add(features, t('rawFencedBlocks', { names: [...new Set(fences)].join(', ') }))
  // Indented by spaces or tabs. An empty line before a list is not an indent.
  if (/^[ \t]+(?:[-*+] |\d+[.)] )/m.test(normalized)) add(features, t('rawNestedLists'))
  if (/^>\s?/m.test(normalized)) add(features, t('rawBlockQuotes'))
  if (/^(?: {4}|\t)\S/m.test(normalized)) add(features, t('rawIndentedCode'))
  if (/^(?:---+|\*\*\*+|___+)\s*$/m.test(normalized)) add(features, t('rawHorizontalRules'))
  if (/\[\^[^\]]+\]|^\[\^[^\]]+\]:/m.test(normalized)) add(features, t('rawFootnotes'))
  if (/^- \[[ xX]\]\s/m.test(normalized)) add(features, t('rawTaskLists'))
  if (/\[\[[^\]]+\]\]/.test(normalized)) add(features, t('rawWikiLinks'))
  return features
}
