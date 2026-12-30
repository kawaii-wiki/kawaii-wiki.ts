import { and, asc, eq } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { isUniqueConstraintError } from '../errors.ts'
import { siteSettings, spaceMembers, spaces } from '../schema.ts'
import { ACCESS_REVISION_KEY, type SpaceMemberRecord, type SpaceRepository } from '../../repositories/spaces.ts'

type Writer = Pick<DB, 'insert' | 'delete'>

/** Makes every process read the rules of access again. */
export const newRevision = (tx: Writer): void => {
  const revision = { value: crypto.randomUUID(), updatedAt: Date.now() }
  tx.insert(siteSettings).values({ key: ACCESS_REVISION_KEY, ...revision })
    .onConflictDoUpdate({ target: siteSettings.key, set: revision }).run()
}

const insertMembers = (tx: Writer, members: readonly SpaceMemberRecord[]): void => {
  if (members.length) tx.insert(spaceMembers).values(members.map((member) => ({ ...member, subjectId: member.subjectId ?? '' }))).run()
}

/** SQLite/libSQL implementation of the driver-neutral space contract. */
export const createSqliteSpaceRepository = (db: DB): SpaceRepository => ({
  async list() {
    return db.select().from(spaces).orderBy(asc(spaces.position), asc(spaces.key)).all()
  },
  async listMembers() {
    return db.select().from(spaceMembers)
      .orderBy(asc(spaceMembers.spaceKey), asc(spaceMembers.subjectType), asc(spaceMembers.createdAt), asc(spaceMembers.subjectId))
      .all()
      .map((member) => ({ ...member, subjectId: member.subjectId || null }))
  },
  async insert(space, members) {
    try {
      db.transaction((tx) => {
        tx.insert(spaces).values(space).run()
        insertMembers(tx, members)
        newRevision(tx)
      })
    } catch (error) {
      if (isUniqueConstraintError(error)) return false
      throw error
    }
    await db.$syncAfterWrite?.()
    return true
  },
  async update(key, version, changes, members) {
    const updated = db.transaction((tx) => {
      const found = tx.update(spaces).set({ ...changes, version: version + 1 })
        .where(and(eq(spaces.key, key), eq(spaces.version, version)))
        .returning({ key: spaces.key }).all()
      if (!found.length) return false
      if (members) {
        tx.delete(spaceMembers).where(eq(spaceMembers.spaceKey, key)).run()
        insertMembers(tx, members)
      }
      newRevision(tx)
      return true
    })
    if (updated) await db.$syncAfterWrite?.()
    return updated
  },
  async remove(key) {
    db.transaction((tx) => {
      tx.delete(spaceMembers).where(eq(spaceMembers.spaceKey, key)).run()
      tx.delete(spaces).where(eq(spaces.key, key)).run()
      newRevision(tx)
    })
    await db.$syncAfterWrite?.()
  },
  async accessRevision() {
    return db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, ACCESS_REVISION_KEY)).get()?.value ?? null
  },
  async touchAccess() {
    newRevision(db)
    await db.$syncAfterWrite?.()
  },
})
