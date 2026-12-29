const MIB = 1024 * 1024

/**
 * Raise this when the same file would now give another text or other words.
 * Every server then reads all attachments again.
 */
export const EXTRACTOR_VERSION = 1

/**
 * What reading one attachment may cost. Time and memory are limited from outside,
 * by `sandbox.ts`; a file cannot talk its way out of those.
 */
export const EXTRACTION_LIMITS = {
  /** Larger files are not opened. */
  fileBytes: 50 * MIB,
  /** Text after this many characters is not searchable. About 250 full pages in English. */
  characters: 500_000,
  /** Files inside a DOCX. */
  zipEntries: 10_000,
  /** Everything that is unpacked from one DOCX. */
  expandedBytes: 64 * MIB,
  /** How much larger than its packed form a part of more than 1 MiB may be. Real documents stay below 100. */
  expansionRatio: 250,
} as const

export const UNSUSPICIOUS_BYTES = MIB
