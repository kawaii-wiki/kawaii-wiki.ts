import type { BackupImportResult, BaseImportResult } from '@/lib/api'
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

const restrictionsText = ({ restored, skippedMembers }: NonNullable<BackupImportResult['restrictions']>): string[] => [
  ...(restored ? [t('importedRestrictions', { count: restored })] : []),
  ...(skippedMembers.length ? [t('importedRestrictionsSkipped', { count: skippedMembers.length })] : []),
]

/** What an import of pages, Bases and restrictions did, in words. */
export const importSummary = ({ results, bases, restrictions }: BackupImportResult): string => {
  const { failed, ...counts } = importCounts(results)
  const pagesText = failed ? t('importedPagesPartly', { ...counts, failed }) : t('importedPages', counts)
  return [pagesText, ...(bases.length ? [basesText(bases)] : []), ...(restrictions ? restrictionsText(restrictions) : [])].join(' ')
}
