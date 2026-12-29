import { and, asc, eq, gt, inArray, lt, ne, notInArray, or } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { MysqlDb } from '../client.ts'
import { collabChanges, collabSessions } from '../schema.ts'
import type { CollabStore } from '../../../repositories/collab.ts'

/** MySQL implementation of the driver-neutral shared editing store. */
export const createMysqlCollabStore = (db: MysqlDb): CollabStore => ({
  async load(path) {
    const [session] = await db.select().from(collabSessions).where(eq(collabSessions.path, path)).limit(1)
    if (!session) return undefined
    const changes = await db.select().from(collabChanges)
      .where(eq(collabChanges.sessionId, session.id))
      .orderBy(asc(collabChanges.id))
    return { sessionId: session.id, changes }
  },
  async create(path, sessionId, first, replaces) {
    const session = { id: sessionId, activeAt: Date.now() }
    try {
      return await db.transaction(async (tx) => {
        if (replaces === null) await tx.insert(collabSessions).values({ path, ...session })
        else {
          const [replaced] = await tx.update(collabSessions).set(session)
            .where(and(eq(collabSessions.path, path), eq(collabSessions.id, replaces)))
          if (!replaced.affectedRows) return false
        }
        if (first.length) await tx.insert(collabChanges).values([...first])
        return true
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) return false // another process was first
      throw error
    }
  },
  async append(changes) {
    if (changes.length) await db.insert(collabChanges).values([...changes])
  },
  async listSince(sessions, exceptSourceId) {
    if (!sessions.length) return []
    return db.select().from(collabChanges)
      .where(and(
        or(...sessions.map(({ sessionId, afterId }) => and(eq(collabChanges.sessionId, sessionId), gt(collabChanges.id, afterId)))),
        ne(collabChanges.sourceId, exceptSourceId),
      ))
      .orderBy(asc(collabChanges.id))
  },
  async touch(sessionIds, now) {
    if (!sessionIds.length) return []
    await db.update(collabSessions).set({ activeAt: now }).where(inArray(collabSessions.id, [...sessionIds]))
    const alive = await db.select({ id: collabSessions.id }).from(collabSessions).where(inArray(collabSessions.id, [...sessionIds]))
    return alive.map(({ id }) => id)
  },
  async prune(before) {
    await db.delete(collabSessions).where(lt(collabSessions.activeAt, before))
    await db.delete(collabChanges).where(and(
      lt(collabChanges.createdAt, before),
      or(
        eq(collabChanges.kind, 'awareness'),
        notInArray(collabChanges.sessionId, db.select({ id: collabSessions.id }).from(collabSessions)),
      ),
    ))
  },
})
