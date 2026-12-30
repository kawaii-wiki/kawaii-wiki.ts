/**
 * MySQL implementation of the identity contract: the PostgreSQL one with the
 * tables of this dialect and MySQL's own upsert.
 */
import type { MysqlDb } from '../client.ts'
import type { PostgresDb } from '../../postgres/client.ts'
import {
  createAsyncIdentityRepository,
  linkRequestDetails,
  type IdentityTables,
} from '../../postgres/repositories/identity.ts'
import * as mysqlSchema from '../schema.ts'
import type { IdentityRepository } from '../../../repositories/identity.ts'

export const createMysqlIdentityRepository = (db: MysqlDb): IdentityRepository =>
  // The query builders of the two dialects take the same calls; only their types differ.
  createAsyncIdentityRepository(db as unknown as PostgresDb, mysqlSchema as unknown as IdentityTables, {
    provisioned: (_, record) => db.insert(mysqlSchema.provisionedUsers).values(record).onDuplicateKeyUpdate({ set: record }),
    linkRequest: (_, record) => db.insert(mysqlSchema.identityLinkRequests).values(record)
      .onDuplicateKeyUpdate({ set: linkRequestDetails(record) }),
  })
