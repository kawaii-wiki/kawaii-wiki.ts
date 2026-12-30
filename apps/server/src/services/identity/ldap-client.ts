/** The few things that are asked of a directory, on top of `ldapts`, which speaks the protocol. */
import { Client, Filter, InvalidCredentialsError } from 'ldapts'
import type { LdapProviderEnv } from './config.ts'

export interface LdapEntry {
  readonly dn: string
  /** By attribute name in lower case. Binary values are hexadecimal. */
  readonly attributes: ReadonlyMap<string, readonly string[]>
}

export interface LdapSearch {
  readonly base: string
  readonly filter: string
  readonly attributes: readonly string[]
  /** More entries than this make the search fail. Without it, the search reads every page. */
  readonly limit?: number
}

export interface LdapConnection {
  /** False when the directory refuses the name and password. Throws when it cannot say. */
  bind(dn: string, password: string): Promise<boolean>
  search(search: LdapSearch): Promise<LdapEntry[]>
  close(): Promise<void>
}

export type LdapConnector = (config: LdapProviderEnv) => Promise<LdapConnection>

export const escapeFilterValue = (value: string): string => Filter.escape(value)

/** Attributes whose values are bytes, not text. */
const BINARY_ATTRIBUTES = ['objectguid', 'objectsid', 'guid']
const PAGE_SIZE = 500

const textOf = (value: string | Buffer): string => typeof value === 'string' ? value : value.toString('hex')

export const connectLdap: LdapConnector = async (config) => {
  const tls = {
    rejectUnauthorized: config.tlsVerify,
    ...(config.caCert ? { ca: config.caCert } : {}),
  }
  const client = new Client({
    url: config.url,
    timeout: config.timeoutMs,
    connectTimeout: config.timeoutMs,
    // Given for ldap:// too, these would make the client start with TLS instead of StartTLS.
    ...(config.url.toLowerCase().startsWith('ldaps:') ? { tlsOptions: tls } : {}),
  })
  const close = async (): Promise<void> => {
    await client.unbind().catch(() => undefined)
  }
  if (config.startTls) {
    try {
      await client.startTLS(tls)
    } catch (error) {
      await close()
      throw error
    }
  }
  return {
    async bind(dn, password) {
      // A name with an empty password is an anonymous bind, which succeeds and proves nothing.
      if (!dn || !password) return false
      try {
        await client.bind(dn, password)
        return true
      } catch (error) {
        if (error instanceof InvalidCredentialsError) return false
        throw error
      }
    },
    async search({ base, filter, attributes, limit }) {
      const { searchEntries } = await client.search(base, {
        scope: 'sub',
        filter,
        attributes: [...attributes],
        explicitBufferAttributes: attributes.filter((name) => BINARY_ATTRIBUTES.includes(name.toLowerCase())),
        ...(limit ? { sizeLimit: limit } : { paged: { pageSize: PAGE_SIZE } }),
      })
      return searchEntries.map(({ dn, ...values }) => ({
        dn,
        attributes: new Map(Object.entries(values).map(([name, value]) => [
          name.toLowerCase(),
          (Array.isArray(value) ? value : [value]).map(textOf).filter(Boolean),
        ])),
      }))
    },
    close,
  }
}
