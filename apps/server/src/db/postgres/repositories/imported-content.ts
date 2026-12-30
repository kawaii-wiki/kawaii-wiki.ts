import { and, asc, count, eq, inArray, isNull, ne, sql, type Column, type SQL } from 'drizzle-orm'
import type { PostgresDb } from '../client.ts'
import { contentAttributions, externalGroups, externalIdentities, groups, pageComments, pageRevisions, pages, users } from '../schema.ts'
import type { AttributionKind, ImportedContentRepository } from '../../../repositories/imported-content.ts'
import { deleteRevision } from './revisions.ts'

/** PostgreSQL implementation of the driver-neutral contract for imported authorship. */
export const createPostgresImportedContentRepository = (db: PostgresDb): ImportedContentRepository => {
  return {
    async saveIdentities(identities) {
      if (!identities.length) return
      await db.transaction(async (tx) => {
        for (const identity of identities) {
          await tx.insert(externalIdentities).values(identity).onConflictDoUpdate({
            target: externalIdentities.id,
            // A later read may not know the name; then the known one stays.
            set: {
              deactivated: identity.deactivated,
              ...(identity.name ? { name: identity.name } : {}),
            },
          })
        }
      })
    },
    async findIdentities(ids) {
      return ids.length ? db.select().from(externalIdentities).where(inArray(externalIdentities.id, [...ids])) : []
    },
    async listIdentities(limit, offset) {
      const found = await db.select().from(externalIdentities)
        .orderBy(asc(externalIdentities.name), asc(externalIdentities.id)).limit(limit).offset(offset)
      if (!found.length) return []
      const counts = new Map((await db.select({ id: contentAttributions.identityId, total: count() }).from(contentAttributions)
        .where(inArray(contentAttributions.identityId, found.map(({ id }) => id)))
        .groupBy(contentAttributions.identityId))
        .map(({ id, total }) => [id, Number(total)]))
      const accounts = found.flatMap(({ userId }) => userId ?? [])
      const names = new Map(accounts.length
        ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, accounts))).map(({ id, name }) => [id, name])
        : [])
      return found.map((identity) => ({
        ...identity,
        userName: identity.userId ? names.get(identity.userId) ?? null : null,
        contributions: counts.get(identity.id) ?? 0,
      }))
    },
    async countIdentities() {
      const [row] = await db.select({ total: count() }).from(externalIdentities)
      return row?.total ?? 0
    },
    async mapIdentity(id, userId, mappedBy, now) {
      await db.transaction(async (tx) => {
        const [identity] = await tx.select().from(externalIdentities).where(eq(externalIdentities.id, id)).for('update')
        if (!identity) return
        const before = (column: Column): SQL => (identity.userId === null ? isNull(column) : eq(column, identity.userId))
        const refsOf = (kind: AttributionKind) => tx.select({ id: contentAttributions.refId }).from(contentAttributions)
          .where(and(eq(contentAttributions.identityId, id), eq(contentAttributions.kind, kind)))
        // A comment that was deleted but keeps its replies has no author.
        await tx.update(pageComments).set({ authorId: userId })
          .where(and(inArray(pageComments.id, refsOf('comment')), ne(pageComments.body, ''), before(pageComments.authorId)))
        await tx.update(pageRevisions).set({ authorId: userId })
          .where(and(inArray(pageRevisions.id, refsOf('revision')), before(pageRevisions.authorId)))
        await tx.update(pages).set({ authorId: userId })
          .where(and(inArray(pages.id, refsOf('author')), before(pages.authorId)))
        await tx.update(pages).set({ ownerId: userId })
          .where(and(inArray(pages.id, refsOf('owner')), before(pages.ownerId)))
        await tx.update(externalIdentities)
          .set({ userId, mappedBy: userId === null ? null : mappedBy, mappedAt: userId === null ? null : now })
          .where(eq(externalIdentities.id, id))
      })
    },

    async saveGroups(found) {
      if (!found.length) return
      await db.transaction(async (tx) => {
        for (const group of found) {
          await tx.insert(externalGroups).values(group).onConflictDoUpdate({
            target: externalGroups.id,
            // A later read may not know the name; then the known one stays.
            set: { name: group.name || sql`${externalGroups.name}` },
          })
        }
      })
    },
    async findGroups(ids) {
      return ids.length ? db.select().from(externalGroups).where(inArray(externalGroups.id, [...ids])) : []
    },
    async listGroups(limit, offset) {
      const found = await db.select().from(externalGroups)
        .orderBy(asc(externalGroups.name), asc(externalGroups.id)).limit(limit).offset(offset)
      const keys = found.flatMap(({ groupKey }) => groupKey ?? [])
      const names = new Map(keys.length
        ? (await db.select({ key: groups.key, name: groups.name }).from(groups).where(inArray(groups.key, keys))).map(({ key, name }) => [key, name])
        : [])
      return found.map((group) => ({ ...group, groupName: group.groupKey ? names.get(group.groupKey) ?? null : null }))
    },
    async countGroups() {
      const [row] = await db.select({ total: count() }).from(externalGroups)
      return row?.total ?? 0
    },
    async mapGroup(id, groupKey, mappedBy, now) {
      await db.update(externalGroups)
        .set({ groupKey, mappedBy: groupKey === null ? null : mappedBy, mappedAt: groupKey === null ? null : now })
        .where(eq(externalGroups.id, id))
    },

    async listByPage(pageId) {
      return db.select().from(contentAttributions).where(eq(contentAttributions.pageId, pageId))
        .orderBy(asc(contentAttributions.createdAt), asc(contentAttributions.id))
    },
    async saveAttributions(attributions) {
      if (!attributions.length) return
      await db.transaction(async (tx) => {
        for (const attribution of attributions) await tx.insert(contentAttributions).values(attribution).onConflictDoNothing()
      })
    },
    async removeAttributions(ids) {
      if (!ids.length) return
      await db.delete(contentAttributions).where(inArray(contentAttributions.id, [...ids]))
    },
    async addRevisions(revisions) {
      if (!revisions.length) return
      await db.transaction(async (tx) => {
        for (const revision of revisions) await tx.insert(pageRevisions).values(revision).onConflictDoNothing()
      })
    },
    async removeRevisions(ids) {
      if (!ids.length) return []
      const kept = await db.transaction(async (tx) => {
        for (const id of ids) await deleteRevision(tx, id)
        const rows = await tx.select({ id: pageRevisions.id }).from(pageRevisions).where(inArray(pageRevisions.id, [...ids]))
        return new Set(rows.map(({ id }) => id))
      })
      return ids.filter((id) => !kept.has(id))
    },
  }
}
