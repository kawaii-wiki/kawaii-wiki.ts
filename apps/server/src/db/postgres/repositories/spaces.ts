import { and, asc, eq } from 'drizzle-orm'
import { isUniqueConstraintError } from '../../errors.ts'
import type { PostgresDb } from '../client.ts'
import { siteSettings, spaceMembers, spaces } from '../schema.ts'
import { ACCESS_REVISION_KEY, type SpaceMemberRecord, type SpaceRepository } from '../../../repositories/spaces.ts'

type Writer = Pick<PostgresDb, 'insert' | 'delete'>

/** Makes every process read the rules of access again. */
export const newRevision = async (tx: Writer): Promise<void> => {
  const revision = { value: crypto.randomUUID(), updatedAt: Date.now() }
  await tx.insert(siteSettings).values({ key: ACCESS_REVISION_KEY, ...revision })
    .onConflictDoUpdate({ target: siteSettings.key, set: revision })
}

const insertMembers = async (tx: Writer, members: readonly SpaceMemberRecord[]): Promise<void> => {
  if (members.length) await tx.insert(spaceMembers).values(members.map((member) => ({ ...member, subjectId: member.subjectId ?? '' })))
}

/** PostgreSQL implementation of the driver-neutral space contract. */
export const createPostgresSpaceRepository = (db: PostgresDb): SpaceRepository => ({
  async list() {
    return db.select().from(spaces).orderBy(asc(spaces.position), asc(spaces.key))
  },
  async listMembers() {
    const rows = await db.select().from(spaceMembers)
      .orderBy(asc(spaceMembers.spaceKey), asc(spaceMembers.subjectType), asc(spaceMembers.createdAt), asc(spaceMembers.subjectId))
    return rows.map((member) => ({ ...member, subjectId: member.subjectId || null }))
  },
  async insert(space, members) {
    try {
      await db.transaction(async (tx) => {
        await tx.insert(spaces).values(space)
        await insertMembers(tx, members)
        await newRevision(tx)
      })
      return true
    } catch (error) {
      if (isUniqueConstraintError(error)) return false
      throw error
    }
  },
  async update(key, version, changes, members) {
    return db.transaction(async (tx) => {
      const found = await tx.update(spaces).set({ ...changes, version: version + 1 })
        .where(and(eq(spaces.key, key), eq(spaces.version, version)))
        .returning({ key: spaces.key })
      if (!found.length) return false
      if (members) {
        await tx.delete(spaceMembers).where(eq(spaceMembers.spaceKey, key))
        await insertMembers(tx, members)
      }
      await newRevision(tx)
      return true
    })
  },
  async remove(key) {
    await db.transaction(async (tx) => {
      await tx.delete(spaceMembers).where(eq(spaceMembers.spaceKey, key))
      await tx.delete(spaces).where(eq(spaces.key, key))
      await newRevision(tx)
    })
  },
  async accessRevision() {
    const [row] = await db.select({ value: siteSettings.value }).from(siteSettings).where(eq(siteSettings.key, ACCESS_REVISION_KEY)).limit(1)
    return row?.value ?? null
  },
  async touchAccess() {
    await newRevision(db)
  },
})
