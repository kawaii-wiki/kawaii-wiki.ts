/** Reading what a provider answered, which may be anything. */
import { AiError } from '../transport.ts'

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

export const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

export const textOf = (value: unknown): string => {
  if (typeof value !== 'string') throw new AiError('invalid_response')
  return value
}

/** One vector per text, all of the same length. */
export const vectorsOf = (values: readonly unknown[], expected: number): number[][] => {
  const vectors = values.map((value) => {
    const vector = list(value)
    if (!vector.length || !vector.every((part) => typeof part === 'number' && Number.isFinite(part))) {
      throw new AiError('invalid_response')
    }
    return vector as number[]
  })
  if (vectors.length !== expected || vectors.some((vector) => vector.length !== vectors[0]!.length)) {
    throw new AiError('invalid_response')
  }
  return vectors
}
