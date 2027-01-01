import { and, desc, eq, lt, lte, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { auditLog } from '../schema.ts'
import type { AuditLogRepository } from '../../repositories/audit-log.ts'

/** SQLite/libSQL implementation of the driver-neutral audit-log contract. */
export const createSqliteAuditLogRepository = (db: DB): AuditLogRepository => ({
  async record(entry, policy) {
    db.insert(auditLog).values(entry).run()
    db.delete(auditLog).where(lte(auditLog.createdAt, entry.createdAt - policy.retentionMs)).run()
    // The newest row that is one too many. Looked up from the end of the index, so that a full log
    // does not cost a read and a sort of all of it with every entry.
    const over = db
      .select({ id: auditLog.id, createdAt: auditLog.createdAt })
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(1)
      .offset(policy.maxRows)
      .get()
    if (over) {
      db.delete(auditLog)
        .where(or(lt(auditLog.createdAt, over.createdAt), and(eq(auditLog.createdAt, over.createdAt), lte(auditLog.id, over.id))))
        .run()
    }
  },
})
