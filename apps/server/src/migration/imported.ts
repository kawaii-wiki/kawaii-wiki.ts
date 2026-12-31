/**
 * What stands beside the text of an imported page: who wrote it, its earlier
 * versions and its comments. Everything gets an id that follows from the page
 * and the source, so that doing it again adds nothing, and is noted with the
 * job, so that a rollback can tell it from what people wrote.
 */
import {
  anchorAt, findAnchor, listBlocks, type AnchorPlace, type CommentAnchor, type ContentBlock, type Principal,
} from '@kawaii-wiki/core'
import type { AttributionKind, ContentAttributionRecord } from '../repositories/imported-content.ts'
import type { MigrationItemRecord } from '../repositories/migrations.ts'
import type { PageRecord, PageRevisionRecord } from '../repositories/pages.ts'
import type { CommentState } from '../services/comments.ts'
import type { TransferredComment } from '../services/comment-transfer.ts'
import type { ImportedAuthorship } from '../services/pages.ts'
import { isCovered } from './access.ts'
import type { SourceComment, SourcePerson, SourceRevision } from './adapter.ts'
import { sha256Hex } from './files.ts'
import type { ItemDeps } from './items.ts'
import type { Planner } from './plan.ts'
import type { JobRun } from './run.ts'
import {
  boundToSpace, historyFileOf, identityIdOf, originIdOf, parseJson, sourceTime, stableId, stableJson, threadRootsOf,
  type JobOptions, type StagedPage,
} from './staged.ts'

const MAX_COMMENT = 5000
const MAX_NAME = 255

/** The account and the name that stand for a person of the source. */
interface Person {
  readonly identityId: string | null
  readonly authorName: string | null
  /** Set only when an administrator has said which account it is. */
  readonly userId: string | null
}

export interface ImportedAuthors {
  readonly ownerId: string | null
  readonly page: ImportedAuthorship
}

export interface ImportedWork {
  /** How a new page, or a new version of one, is to be attributed. Null when the source does not say. */
  authorshipOf(item: MigrationItemRecord, pageId: string): Promise<ImportedAuthors | null>
  /** `written`: this job wrote the text of the page. Otherwise it was as the source has it already. */
  add(item: MigrationItemRecord, page: PageRecord, principal: Principal, written: boolean): Promise<void>
  /** Whether every comment on the page is one that this job brought and nobody has touched. */
  hasOnlyImportedComments(pageId: string): Promise<boolean>
  /** Removes the comments and versions that this job added. What people wrote or changed stays. */
  takeBack(pageId: string, principal: Principal): Promise<void>
}

/** The version that a new page begins with, or that an update brings. */
const currentRevisionId = (pageId: string, { provenance, times }: StagedPage): string =>
  stableId(`${pageId}\nversion ${provenance?.version ?? `at ${times?.updatedAt ?? 0}`}`)

const stateOf = ({ body, resolvedAt, updatedAt }: Pick<CommentState, 'body' | 'resolvedAt' | 'updatedAt'>): string =>
  sha256Hex(stableJson([body, resolvedAt, updatedAt]))

/**
 * The only place of the marked words, when they are on the page just once. The
 * page as it was converted holds names that the source does not spell out, such
 * as those of links, so what stands around the words may look different.
 */
const onlyPlace = ({ exact }: CommentAnchor, blocks: readonly ContentBlock[]): AnchorPlace | null => {
  if (!exact) return null
  const found = blocks.flatMap((block) => {
    const start = block.text.indexOf(exact)
    if (start < 0) return []
    const place = { block, range: { start, end: start + exact.length } }
    return block.text.indexOf(exact, start + 1) < 0 ? [place] : [place, place]
  })
  return found.length === 1 ? found[0]! : null
}

/** Where the words of a comment are on the page, or the words alone when they are not there. */
const placed = (anchor: CommentAnchor, marked: boolean, blocks: readonly ContentBlock[]): CommentAnchor => {
  const place = findAnchor(anchor, blocks) ?? (marked ? onlyPlace(anchor, blocks) : null)
  return place && (place.range || !anchor.exact) ? anchorAt(place, anchor.quote) : { ...anchor, lost: true }
}

export const createImportedWork = (
  run: JobRun, { content, files, target }: Pick<ItemDeps, 'content' | 'files' | 'target'>,
  planner: Pick<Planner, 'resolve' | 'accessOf' | 'mapsRestrictions'>,
): ImportedWork => {
  const source = run.job.source ?? ''
  const { restrictedSpace } = parseJson<JobOptions>(run.job.options).target

  /** The ids of what imports have noted on a page, of one kind, with the job that noted each. */
  const notedOn = async (pageId: string, wanted: AttributionKind): Promise<Map<string, string | null>> =>
    new Map((await content.listByPage(pageId)).flatMap(({ kind, refId, jobId }) => (kind === wanted ? [[refId, jobId] as const] : [])))

  const peopleOf = async (people: ReadonlyArray<SourcePerson | undefined>): Promise<(person: SourcePerson | undefined) => Person> => {
    const ids = [...new Set(people.flatMap((person) => (person?.key ? [identityIdOf(source, person.key)] : [])))]
    const known = new Map((await content.findIdentities(ids)).map((identity) => [identity.id, identity]))
    return (person) => {
      const identity = person?.key ? known.get(identityIdOf(source, person.key)) : undefined
      const authorName = (identity?.name || person?.name || '').slice(0, MAX_NAME).toWellFormed() || null
      return { identityId: identity?.id ?? null, authorName, userId: identity?.userId ?? null }
    }
  }

  const attribution = (
    kind: AttributionKind, refId: string, pageId: string, by: Person, sourceCreatedAt: number | null, stateHash: string | null = null,
  ): ContentAttributionRecord => ({
    id: `${kind}:${refId}`, kind, refId, pageId, identityId: by.identityId, authorName: by.authorName, sourceCreatedAt, stateHash,
    jobId: run.job.id, createdAt: Date.now(),
  })

  const historyOf = async (item: MigrationItemRecord): Promise<SourceRevision[]> => {
    const bytes = await files.getFile(run.job.sourceKey, historyFileOf(item.id))
    return bytes ? parseJson<SourceRevision[]>(new TextDecoder().decode(bytes)) : []
  }

  /** The versions of the source before the one that the page has now. */
  const addHistory = async (item: MigrationItemRecord, staged: StagedPage, page: PageRecord): Promise<void> => {
    const { times } = staged
    // Without a date of its own a version would look as if it was written today.
    if (!staged.revisions || !times) return
    const history = await historyOf(item)
    const texts = await planner.resolve(history.map((revision) => revision.content), page)
    const by = await peopleOf(history.map(({ author }) => author))
    const now = Date.now()
    let latest = 0
    const revisions = history.map((revision, index) => {
      const written = sourceTime(revision.createdAt, now)
      // The list is in the order of these times, so each is after the one before and before the current version.
      latest = Math.min(Math.max(written ?? times.createdAt, latest + 1), times.updatedAt - (history.length - index))
      const person = by(revision.author)
      const record: PageRevisionRecord = {
        id: stableId(`${page.id}\nversion ${revision.version}`), pageId: page.id, path: page.path, title: revision.title,
        description: '', content: texts[index] ?? '', authorId: person.userId, action: revision.version === 1 ? 'created' : 'updated',
        createdAt: latest,
      }
      return { record, person, written: written ?? null }
    })
    // A version that was imported before and is not there any more was removed here, and stays removed.
    const known = await notedOn(page.id, 'revision')
    const fresh = revisions.filter(({ record }) => !known.has(record.id))
    await content.addRevisions(fresh.map(({ record }) => record))
    await content.saveAttributions(fresh.map(({ record, person, written }) => attribution('revision', record.id, page.id, person, written)))
  }

  const addAuthors = async (item: MigrationItemRecord, staged: StagedPage, page: PageRecord): Promise<void> => {
    const { provenance, times } = staged
    if (!provenance) return
    const by = await peopleOf([provenance.author, provenance.editor, provenance.owner])
    // Nobody is named when the source does not say who wrote this version.
    const editor = by(provenance.editor)
    const id = currentRevisionId(page.id, staged)
    const records = [attribution('revision', id, page.id, editor, times?.updatedAt ?? null)]
    if (item.action === 'create') {
      if (provenance.author) records.push(attribution('author', page.id, page.id, by(provenance.author), times?.createdAt ?? null))
      if (provenance.owner) records.push(attribution('owner', page.id, page.id, by(provenance.owner), null))
    } else if (times) {
      // A new version of a page: the history of the wiki keeps who replaced the old text, and this keeps who wrote the new one.
      await content.addRevisions([{
        id, pageId: page.id, path: page.path, title: page.title, description: page.description, content: page.content,
        authorId: editor.userId, action: 'updated', createdAt: times.updatedAt,
      }])
    }
    await content.saveAttributions(records)
  }

  const addComments = async (staged: StagedPage, page: PageRecord, principal: Principal): Promise<void> => {
    const comments = staged.comments ?? []
    if (!comments.length || !await target.accepts(page.path)) return
    const now = Date.now()
    const texts = await planner.resolve(comments.map(({ body }) => body), page)
    const blocks = listBlocks(page.renderedHtml)
    const by = await peopleOf(comments.map(({ author }) => author))
    const idOf = ({ key }: SourceComment): string => stableId(originIdOf(source, `comment:${key}`))
    const roots = threadRootsOf(comments, ({ key }) => key, ({ parentKey }) => parentKey)
    const values: Array<{ value: TransferredComment; person: Person; written: number | null }> = []
    for (const [index, comment] of comments.entries()) {
      // Finding the words of a comment on a long page takes a moment, and there may be thousands.
      await run.pause()
      const root = roots.get(comment.key) ?? comment
      const written = sourceTime(comment.createdAt, now)
      const createdAt = written ?? staged.times?.updatedAt ?? now
      const updatedAt = Math.max(createdAt, sourceTime(comment.updatedAt, now) ?? createdAt)
      const person = by(comment.author)
      const value: TransferredComment = {
        id: idOf(comment),
        threadId: root === comment ? null : idOf(root),
        body: (texts[index] ?? '').slice(0, MAX_COMMENT).trim() || '(no text)',
        authorId: person.userId,
        authorName: person.authorName,
        // The source says that it is resolved, not when.
        resolvedAt: root === comment && comment.resolved ? updatedAt : null,
        createdAt,
        updatedAt,
        anchor: root === comment && comment.anchor ? placed(comment.anchor, Boolean(comment.marked), blocks) : null,
      }
      values.push({ value, person, written: written ?? null })
    }
    const there = new Set((await target.commentsOf(page.id)).map(({ id }) => id))
    // What an earlier job brought and is not there any more was deleted here. It stays deleted, with its replies.
    const known = await notedOn(page.id, 'comment')
    const deleted = new Set([...known].flatMap(([id, jobId]) => (jobId !== run.job.id && !there.has(id) ? [id] : [])))
    const wanted = values.filter(({ value }) => !deleted.has(value.id) && !deleted.has(value.threadId ?? ''))
    // Noted first: a comment without this note would count as written here, and could not be rolled back.
    await content.saveAttributions(wanted.filter(({ value }) => !there.has(value.id))
      .map(({ value, person, written }) => attribution('comment', value.id, page.id, person, written, stateOf(value))))
    await target.addComments(page, wanted.map(({ value }) => value), principal)
  }

  /** What this job added to the page, and which of its comments can go. */
  const addedTo = async (pageId: string) => {
    const attributions = (await content.listByPage(pageId)).filter(({ jobId }) => jobId === run.job.id)
    const imported = new Map(attributions.flatMap(({ kind, refId, stateHash }) => (kind === 'comment' ? [[refId, stateHash] as const] : [])))
    const comments = await target.commentsOf(pageId)
    const untouched = new Set(comments.filter((comment) => imported.get(comment.id) === stateOf(comment)).map(({ id }) => id))
    // A thread in which somebody else said something stays as a whole.
    const peoples = new Set(comments.filter(({ id }) => !untouched.has(id)).map(({ id, threadId }) => threadId ?? id))
    const removable = comments.filter(({ id, threadId }) => untouched.has(id) && !peoples.has(threadId ?? id))
      // Replies go first, so that no thread is left without its beginning.
      .sort((a, b) => Number(!a.threadId) - Number(!b.threadId))
    return { attributions, removable, isAll: removable.length === comments.length }
  }

  return {
    async authorshipOf(item, pageId) {
      const staged = parseJson<StagedPage>(item.data)
      const { provenance, times } = staged
      if (!provenance) return null
      const by = await peopleOf([provenance.author, provenance.editor, provenance.owner])
      const now = Date.now()
      const createdAt = times?.createdAt ?? now
      const updatedAt = times?.updatedAt ?? now
      return {
        ownerId: by(provenance.owner).userId,
        page: {
          authorId: by(provenance.author).userId,
          createdAt,
          updatedAt,
          revision: {
            id: currentRevisionId(pageId, staged),
            action: updatedAt > createdAt || staged.revisions ? 'updated' : 'created',
            authorId: by(provenance.editor).userId,
          },
        },
      }
    },

    async add(item, page, principal, written) {
      const staged = parseJson<StagedPage>(item.data)
      // Only an administrator puts what some people may see where others can read it, and then it is written.
      // Asked again here: the space may have been opened, or the page moved, since its text was written.
      if (staged.restricted && !await target.isPrivatePlace(page.path)) {
        if (planner.mapsRestrictions && !staged.includedByAdmin) {
          // The restriction of the source has to hold here, or nothing is added.
          const access = await planner.accessOf({ ...item, targetPath: page.path })
          if (access.kind !== 'restrict' || !isCovered(await target.restrictionsHolding(page.path), access.views)) return
        } else if (!written || boundToSpace(restrictedSpace, staged.restricted, staged, page.path)) return
      }
      if (written) await addAuthors(item, staged, page)
      await addHistory(item, staged, page)
      await addComments(staged, page, principal)
    },

    async hasOnlyImportedComments(pageId) {
      return (await addedTo(pageId)).isAll
    },

    async takeBack(pageId, principal) {
      const { attributions, removable } = await addedTo(pageId)
      const gone: string[] = []
      for (const { id } of removable) {
        if ((await target.removeComment(id, principal)).ok) gone.push(`comment:${id}`)
      }
      const versions = attributions.flatMap(({ kind, refId }) => (kind === 'revision' ? [refId] : []))
      gone.push(...(await content.removeRevisions(versions)).map((id) => `revision:${id}`))
      await content.removeAttributions(gone)
    },
  }
}
