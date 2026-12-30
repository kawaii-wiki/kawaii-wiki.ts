/**
 * Which versions of Confluence Data Center and Server this importer reads. It
 * follows the versions that Atlassian still supported in December 2026
 * (https://confluence.atlassian.com/support/atlassian-support-end-of-life-policy-201851003.html).
 * `docs/CONFLUENCE.md` has the same table.
 */
import type { MigrationFinding } from '../adapter.ts'

export type VersionSupport = 'supported' | 'old' | 'unsupported'

/** Oldest version in Atlassian's support, oldest that is still read, and the first that is too new. */
export const SUPPORTED_FROM = [9, 2] as const
export const READ_FROM = [7, 19] as const
export const UNKNOWN_FROM_MAJOR = 12

const atLeast = (major: number, minor: number, [fromMajor, fromMinor]: readonly [number, number]): boolean =>
  major > fromMajor || (major === fromMajor && minor >= fromMinor)

export const dataCenterSupport = (version: string | undefined): VersionSupport => {
  const found = /^(\d{1,4})\.(\d{1,4})(?:[.-]|$)/.exec(version ?? '')
  if (!found) return 'unsupported'
  const major = Number(found[1])
  const minor = Number(found[2])
  if (major >= UNKNOWN_FROM_MAJOR || !atLeast(major, minor, READ_FROM)) return 'unsupported'
  return atLeast(major, minor, SUPPORTED_FROM) ? 'supported' : 'old'
}

/** A version that is not known is refused, unless the administrator asked to try it. */
export const versionFindings = (version: string | undefined, allowUntested: boolean): MigrationFinding[] => {
  const support = dataCenterSupport(version)
  if (support === 'supported') return []
  const named = version ? `Confluence ${version.slice(0, 40)}` : 'a Confluence whose version is not known'
  if (support === 'old') {
    return [{ severity: 'warning', code: 'version-old', message: `The source is ${named}, which Atlassian no longer supports. Check the result with care.` }]
  }
  return [allowUntested
    ? { severity: 'warning', code: 'version-untested', message: `The source is ${named}, which this importer was not made for. Check the result with care.` }
    : { severity: 'blocker', code: 'version-unsupported', message: `The source is ${named}, which this importer was not made for. Allow untested versions to try it anyway.` }]
}
