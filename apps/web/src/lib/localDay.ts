/**
 * The day that a date field holds for an instant: the day where the reader is. The days of date fields
 * are read back as local midnight, so the day must not be taken from the time in UTC.
 */
export const localDay = (at: number): string => {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return ''
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}
