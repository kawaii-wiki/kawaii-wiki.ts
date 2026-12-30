import { and, asc, count, eq, inArray, isNull, ne, sql, type Column, type SQL } from 'drizzle-orm'
import type { DB } from '../client.ts'
import { contentAttributions, externalGroups, externalIdentities, groups, pageComments, pageRevisions, pages, users } from '../schema.ts'
import type { AttributionKind, ImportedContentRepository } from '../../repositories/imported-content.ts'
import { deleteRevision } from './revisions.ts'

/** SQLite/libSQL implementation of the driver-neutral contract for imported authorship. */
export const createSqliteImportedContentRepository = (db: DB): ImportedContentRepository => {
  const synced = async (): Promise<void> => {
    await db.$syncAfterWrite?.()
  }
  return {
    async saveIdentities(identities) {
      if (!identities.length) return
      db.transaction((tx) => {
        for (const identity of identities) {
          tx.insert(externalIdentities).values(identity).onConflictDoUpdate({
            target: externalIdentities.id,
            // A later read may not know the name; then the known one stays.
            set: {
              deactivated: identity.deactivated,
              ...(identity.name ? { name: identity.name } : {}),
            },
          }).run()
        }
      })
      await synced()
    },
    async findIdentities(ids) {
      return ids.length ? db.select().from(externalIdentities).where(inArray(externalIdentities.id, [...ids])).all() : []
    },
    async listIdentities(limit, offset) {
      const found = db.select().from(externalIdentities)
        .orderBy(asc(externalIdentities.name), asc(externalIdentities.id)).limit(limit).offset(offset).all()
      if (!found.length) return []
      const counts = new Map(db.select({ id: contentAttributions.identityId, total: count() }).from(contentAttributions)
        .where(inArray(contentAttributions.identityId, found.map(({ id }) => id)))
        .groupBy(contentAttributions.identityId).all()
        .map(({ id, total }) => [id, Number(total)]))
      const accounts = found.flatMap(({ userId }) => userId ?? [])
      const names = new Map(accounts.length
        ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, accounts)).all().map(({ id, name }) => [id, name])
        : [])
      return found.map((identity) => ({
        ...identity,
        userName: identity.userId ? names.get(identity.userId) ?? null : null,
        contributions: counts.get(identity.id) ?? 0,
      }))
    },
    async countIdentities() {
      return db.select({ total: count() }).from(externalIdentities).get()?.total ?? 0
    },
    async mapIdentity(id, userId, mappedBy, now) {
      db.transaction((tx) => {
        const identity = tx.select().from(externalIdentities).where(eq(externalIdentities.id, id)).get()
        if (!identity) return
        const before = (column: Column): SQL => (identity.userId === null ? isNull(column) : eq(column, identity.userId))
        const refsOf = (kind: AttributionKind) => tx.select({ id: contentAttributions.refId }).from(contentAttributions)
          .where(and(eq(contentAttributions.identityId, id), eq(contentAttributions.kind, kind)))
        // A comment that was deleted but keeps its replies has no author.
        tx.update(pageComments).set({ authorId: userId })
          .where(and(inArray(pageComments.id, refsOf('comment')), ne(pageComments.body, ''), before(pageComments.authorId))).run()
        tx.update(pageRevisions).set({ authorId: userId })
          .where(and(inArray(pageRevisions.id, refsOf('revision')), before(pageRevisions.authorId))).run()
        tx.update(pages).set({ authorId: userId })
          .where(and(inArray(pages.id, refsOf('author')), before(pages.authorId))).run()
        tx.update(pages).set({ ownerId: userId })
          .where(and(inArray(pages.id, refsOf('owner')), before(pages.ownerId))).run()
        tx.update(externalIdentities)
          .set({ userId, mappedBy: userId === null ? null : mappedBy, mappedAt: userId === null ? null : now })
          .where(eq(externalIdentities.id, id)).run()
      })
      await synced()
    },

    async saveGroups(found) {
      if (!found.length) return
      db.transaction((tx) => {
        for (const group of found) {
          tx.insert(externalGroups).values(group).onConflictDoUpdate({
            target: externalGroups.id,
            // A later read may not know the name; then the known one stays.
            set: { name: group.name || sql`${externalGroups.name}` },
          }).run()
        }
      })
      await synced()
    },
    async findGroups(ids) {
      return ids.length ? db.select().from(externalGroups).where(inArray(externalGroups.id, [...ids])).all() : []
    },
    async listGroups(limit, offset) {
      const found = db.select().from(externalGroups)
        .orderBy(asc(externalGroups.name), asc(externalGroups.id)).limit(limit).offset(offset).all()
      const keys = found.flatMap(({ groupKey }) => groupKey ?? [])
      const names = new Map(keys.length
        ? db.select({ key: groups.key, name: groups.name }).from(groups).where(inArray(groups.key, keys)).all().map(({ key, name }) => [key, name])
        : [])
      return found.map((group) => ({ ...group, groupName: group.groupKey ? names.get(group.groupKey) ?? null : null }))
    },
    async countGroups() {
      return db.select({ total: count() }).from(externalGroups).get()?.total ?? 0
    },
    async mapGroup(id, groupKey, mappedBy, now) {
      db.update(externalGroups)
        .set({ groupKey, mappedBy: groupKey === null ? null : mappedBy, mappedAt: groupKey === null ? null : now })
        .where(eq(externalGroups.id, id)).run()
      await synced()
    },

    async listByPage(pageId) {
      return db.select().from(contentAttributions).where(eq(contentAttributions.pageId, pageId))
        .orderBy(asc(contentAttributions.createdAt), sql`rowid`).all()
    },
    async saveAttributions(attributions) {
      if (!attributions.length) return
      db.transaction((tx) => {
        for (const attribution of attributions) tx.insert(contentAttributions).values(attribution).onConflictDoNothing().run()
      })
      await synced()
    },
    async removeAttributions(ids) {
      if (!ids.length) return
      db.delete(contentAttributions).where(inArray(contentAttributions.id, [...ids])).run()
      await synced()
    },
    async addRevisions(revisions) {
      if (!revisions.length) return
      db.transaction((tx) => {
        for (const revision of revisions) tx.insert(pageRevisions).values(revision).onConflictDoNothing().run()
      })
      await synced()
    },
    async removeRevisions(ids) {
      if (!ids.length) return []
      const kept = db.transaction((tx) => {
        for (const id of ids) deleteRevision(tx, id)
        return new Set(tx.select({ id: pageRevisions.id }).from(pageRevisions).where(inArray(pageRevisions.id, [...ids])).all().map(({ id }) => id))
      })
      await synced()
      return ids.filter((id) => !kept.has(id))
    },
  }
}
