import { and, asc, eq, gt, inArray, lt, ne, notInArray, or } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { collabChanges, collabSessions } from '../schema.ts'
import type { CollabStore } from '../../repositories/collab.ts'

export const createSqliteCollabStore = (db: DB): CollabStore => ({
  async load(path) {
    const session = db.select().from(collabSessions).where(eq(collabSessions.path, path)).get()
    if (!session) return undefined
    const changes = db.select().from(collabChanges)
      .where(eq(collabChanges.sessionId, session.id))
      .orderBy(asc(collabChanges.id))
      .all()
    return { sessionId: session.id, changes }
  },
  async create(path, sessionId, first, replaces) {
    const session = { id: sessionId, activeAt: Date.now() }
    return db.transaction((tx) => {
      const started = replaces === null
        ? tx.insert(collabSessions).values({ path, ...session }).onConflictDoNothing().returning({ id: collabSessions.id }).all()
        : tx.update(collabSessions).set(session)
          .where(and(eq(collabSessions.path, path), eq(collabSessions.id, replaces)))
          .returning({ id: collabSessions.id }).all()
      if (!started.length) return false
      if (first.length) tx.insert(collabChanges).values([...first]).run()
      return true
    })
  },
  async append(changes) {
    if (changes.length) db.insert(collabChanges).values([...changes]).run()
  },
  async listSince(sessions, exceptSourceId) {
    if (!sessions.length) return []
    return db.select().from(collabChanges)
      .where(and(
        or(...sessions.map(({ sessionId, afterId }) => and(eq(collabChanges.sessionId, sessionId), gt(collabChanges.id, afterId)))),
        ne(collabChanges.sourceId, exceptSourceId),
      ))
      .orderBy(asc(collabChanges.id))
      .all()
  },
  async touch(sessionIds, now) {
    if (!sessionIds.length) return []
    return db.update(collabSessions).set({ activeAt: now })
      .where(inArray(collabSessions.id, [...sessionIds]))
      .returning({ id: collabSessions.id }).all()
      .map(({ id }) => id)
  },
  async prune(before) {
    db.delete(collabSessions).where(lt(collabSessions.activeAt, before)).run()
    db.delete(collabChanges).where(and(
      lt(collabChanges.createdAt, before),
      or(
        eq(collabChanges.kind, 'awareness'),
        notInArray(collabChanges.sessionId, db.select({ id: collabSessions.id }).from(collabSessions)),
      ),
    )).run()
  },
})
