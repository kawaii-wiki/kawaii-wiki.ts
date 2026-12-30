/**
 * Bridge domain errors (`Result`/`AppError`) into HTTP responses. Handlers
 * `unwrap()` a Result and, on failure, throw an `HttpError` that the app's
 * single `.onError` hook turns into a typed JSON body + status code.
 */
import { type AppError, type Result, httpStatus, internal, notFound } from '@kawaii-wiki/core'
import { AiError } from '../ai/transport.ts'

export class HttpError extends Error {
  constructor(readonly appError: AppError) {
    super(appError.message)
    this.name = 'HttpError'
  }
}

/** Unwrap a Result or throw — the only place handlers convert errors to HTTP. */
export const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new HttpError(result.error)
  return result.value
}

export interface ErrorBody {
  readonly error: AppError
}

/** Map any thrown error onto a status code + JSON body. */
export const toErrorResponse = (error: unknown): { status: number; body: ErrorBody } => {
  if (error instanceof HttpError) {
    return { status: httpStatus(error.appError), body: { error: error.appError } }
  }
  // A provider that fails is a bad gateway, told in our words and with nothing it sent.
  if (error instanceof AiError) {
    return { status: error.code === 'timeout' ? 504 : 502, body: { error: { kind: 'internal', message: error.publicMessage } } }
  }
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
  // Elysia schema validation failure.
  if (code === 'VALIDATION') {
    const message = (error as { message?: string }).message ?? 'Invalid request'
    return { status: 422, body: { error: { kind: 'validation', message } } }
  }
  if (code === 'NOT_FOUND') return { status: 404, body: { error: notFound() } }
  // A route that reads its own body refuses it in its own words.
  if (code === 'PARSE' && (error as { cause?: unknown }).cause instanceof HttpError) return toErrorResponse((error as { cause: HttpError }).cause)
  if (code === 'PARSE') return { status: 400, body: { error: { kind: 'validation', message: 'Request body could not be read' } } }
  return { status: 500, body: { error: internal() } }
}
