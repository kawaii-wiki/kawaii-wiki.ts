import type { AssetUsage, AssetView } from './api'
import { activeLocale, t } from './i18n'

export const attachmentsForPage = (usage: AssetUsage[], pagePath: string): AssetView[] =>
  usage
    .filter((entry) => entry.pages.some((usedOn) => usedOn.path === pagePath))
    .map((entry) => entry.asset)

export const assetFolderFromPagePath = (pagePath: string): string => {
  const normalized = pagePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const segments = normalized.split('/').filter(Boolean)
  segments.pop()
  return segments.join('/')
}

export const displayAssetFolder = (folder: string): string => folder ? `${folder}/` : t('rootFolder')

export const formatBytes = (bytes: number): string => {
  const format = (value: number, digits = 0): string =>
    new Intl.NumberFormat(activeLocale(), { maximumFractionDigits: digits }).format(value)
  if (bytes >= 1024 * 1024) return `${format(bytes / 1024 / 1024, 1)} MB`
  if (bytes >= 1024) return `${format(Math.ceil(bytes / 1024))} KB`
  return `${format(bytes)} B`
}
