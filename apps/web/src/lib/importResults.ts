import type { BaseImportResult, ImportResult } from '@/lib/api'
import { t } from '@/lib/i18n'

export const importCounts = (results: ReadonlyArray<{ ok: boolean }>): { imported: number; total: number; failed: number } => {
  const failed = results.filter((item) => !item.ok).length
  return { imported: results.length - failed, total: results.length, failed }
}

const basesText = (bases: readonly BaseImportResult[]): string => {
  const { imported, total } = importCounts(bases)
  const sumOf = (key: 'skippedRows' | 'skippedValues'): number => bases.reduce((sum, base) => sum + (base[key] ?? 0), 0)
  const [rows, values] = [sumOf('skippedRows'), sumOf('skippedValues')]
  return [t('importedBases', { imported, total }), ...(rows + values ? [t('importedBasesSkipped', { rows, values })] : [])].join(' ')
}

/** What an import of pages and Bases did, in words. */
export const importSummary = ({ results, bases }: { readonly results: readonly ImportResult[]; readonly bases: readonly BaseImportResult[] }): string => {
  const { failed, ...counts } = importCounts(results)
  const pagesText = failed ? t('importedPagesPartly', { ...counts, failed }) : t('importedPages', counts)
  return bases.length ? `${pagesText} ${basesText(bases)}` : pagesText
}
