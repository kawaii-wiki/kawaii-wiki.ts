/**
 * Credentials of a source. They are stored encrypted, decrypted only while the
 * job reads from the source, and removed from every text that a job leaves
 * behind.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { MigrationSourceError } from './errors.ts'

const FORMAT = 'v1'
const REDACTED = '[redacted]'
/** Shorter values would turn up in ordinary words. */
const MIN_REDACTED_LENGTH = 4

export type MigrationSecrets = Readonly<Record<string, string>>

export interface CredentialBox {
  /** `jobId` is bound to the result, so that it is of no use in another row. */
  seal(jobId: string, secrets: MigrationSecrets): string
  open(jobId: string, sealed: string): MigrationSecrets
}

export const createCredentialBox = (secret: string): CredentialBox => {
  const key = new Uint8Array(hkdfSync('sha256', secret, '', 'kawaii-wiki migration credentials', 32))
  return {
    seal(jobId, secrets) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(jobId))
      const text = Buffer.concat([cipher.update(JSON.stringify(secrets), 'utf8'), cipher.final()])
      return [FORMAT, iv.toString('base64url'), text.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.')
    },
    open(jobId, sealed) {
      try {
        const [format, iv = '', text = '', tag = ''] = sealed.split('.')
        if (format !== FORMAT) throw new Error('unknown format')
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 })
          .setAAD(Buffer.from(jobId))
          .setAuthTag(Buffer.from(tag, 'base64url'))
        return JSON.parse(Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString()) as MigrationSecrets
      } catch {
        throw new MigrationSourceError(
          'credentials-unreadable',
          'The stored credentials cannot be decrypted, probably because the secret of the server has changed. Create the job again.',
        )
      }
    },
  }
}

export type Redact = (text: string) => string

/** What a secret looks like in an address, a header or a log. */
const formsOf = (value: string): string[] => {
  const base64 = Buffer.from(value).toString('base64')
  return [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1), base64, base64.replace(/=+$/, ''), Buffer.from(value).toString('base64url')]
}

const IN_ADDRESS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi
const IN_QUERY = /([?&](?:[\w.-]*(?:token|secret|password|signature|credential|api[-_]?key|auth)[\w.-]*|sig|code|key)=)[^&#\s"'<>)]+/gi
const IN_HEADER = /\b(Bearer|Basic)\s+(?=[\w.~+/-]*[\d=])[\w.~+/=-]{8,}/gi

/** Removes these secrets and whatever else looks like a credential. */
export const createRedactor = (secrets: MigrationSecrets = {}): Redact => {
  const values = Object.values(secrets)
  // Basic authentication sends two of them together.
  const pairs = values.flatMap((left) => values.filter((right) => right !== left).map((right) => `${left}:${right}`))
  const forms = [...new Set([...values, ...pairs].filter((value) => value.length >= MIN_REDACTED_LENGTH).flatMap(formsOf))]
    .sort((left, right) => right.length - left.length)
  return (text) =>
    forms.reduce((result, form) => result.replaceAll(form, REDACTED), text)
      .replace(IN_ADDRESS, `$1${REDACTED}@`)
      .replace(IN_QUERY, `$1${REDACTED}`)
      .replace(IN_HEADER, `$1 ${REDACTED}`)
}

/** Only the known secrets, for content where a word such as `token=` can be part of the text. */
export const createContentRedactor = (secrets: MigrationSecrets): Redact => {
  const values = Object.values(secrets).filter((value) => value.length >= MIN_REDACTED_LENGTH)
  return (text) => values.reduce((result, value) => result.replaceAll(value, REDACTED), text)
}
