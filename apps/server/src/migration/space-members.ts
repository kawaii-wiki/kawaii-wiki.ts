/**
 * The space permissions of a source become the members of a space here, which
 * is for members only. A space that cannot be given exactly that is not
 * touched, and its pages are held back until an administrator says otherwise.
 *
 * A space that an import closed is noted as an origin of the kind `space`. Only
 * such a space is ever changed again, and only where nobody here has changed it.
 */
import { highestSpaceRole, normalizePath, spaceKeyOf, type SpaceMember, type SpaceRole } from '@kawaii-wiki/core'
import type { ContentOriginRecord, ContentOriginRepository, MigrationRepository } from '../repositories/migrations.ts'
import type { MigrationIssue, SourcePrincipal, SourceSpaceRights } from './adapter.ts'
import { sha256Hex } from './files.ts'
import { itemIdOf, originIdOf, parseJson, stableJson, type StagedPage } from './staged.ts'
import type { MigrationTarget } from './target.ts'

/** Why the pages of a space of the source do not go into a space here. */
export type SpaceBlock = 'not-closable' | 'in-use' | 'other-members' | 'opened' | 'outside' | 'not-prepared'

type Member = Pick<SpaceMember, 'subjectType' | 'subjectId' | 'role'>

/** What an import noted about a space that it closed. */
interface SpaceNote {
  readonly createdAt: number
  /** The job that made the space. */
  readonly createdByJob?: string
  /** The members as the source had them, as far as they were connected, when this was last noted. */
  readonly base: readonly Member[]
  /** The members that the last job to change them wrote, what was there before, and the base then. */
  readonly written: readonly Member[]
  readonly previous: readonly Member[]
  readonly previousBase: readonly Member[]
}

interface SpaceWrite {
  /** The space as it was looked at. Left out: there is none yet. */
  readonly existing?: { readonly version: number; readonly members: readonly Member[] }
  /** The members that are to be there. Left out: they stay, and only the note changes. */
  readonly members?: readonly Member[]
  readonly base: readonly Member[]
  readonly note?: SpaceNote
}

export interface SpaceDecision {
  /** The key of the space here, and in the source. */
  readonly key: string
  readonly sourceKey: string
  /** What the source calls it. */
  readonly name?: string
  /** Everybody, signed in or not, could view it in the source. */
  readonly isForEverybody: boolean
  /** Those connected here whom the source let in, and the names of those who are not connected. */
  readonly meant: readonly Member[]
  readonly unconnected: readonly string[]
  /** Those in the space whom the source did not let in, which is why nothing goes into it. */
  readonly extra?: readonly Member[]
  /** Why its pages are held back. Left out: the space takes them. */
  readonly why?: SpaceBlock
  /** What an import has to write before anything goes into the space. */
  readonly write?: SpaceWrite
  /** What is said about the space as a whole. */
  readonly report: readonly MigrationIssue[]
}

/** What it takes to say what becomes of a space. Nothing here writes. */
export interface SpaceLookDeps {
  readonly jobs: Pick<MigrationRepository, 'findItem'>
  readonly origins: Pick<ContentOriginRepository, 'find' | 'listByTargets'>
  readonly target: Pick<MigrationTarget, 'spaces' | 'pageIdsIn' | 'isAdministrator'>
}

/** The accounts and groups that are connected to these, and the names of those that are not. */
type Connect = (principals: readonly SourcePrincipal[]) => Promise<{ readonly members: readonly SpaceMember[]; readonly missing: readonly string[] }>

const SPACE_KIND = 'space'
const ADMINS: Member = { subjectType: 'group', subjectId: 'admins', role: 'full' }
const ROLES: readonly SpaceRole[] = ['viewer', 'editor', 'full']
const NAMED = 20
const CHUNK = 400

const BLOCKS: Readonly<Record<SpaceBlock, (key: string) => string>> = {
  'not-closable': (key) => `The space “${key}” cannot be for members only here: it holds the home page, or the server uses that name.`,
  'in-use': (key) => `There are pages in “${key}” already that did not come from this source, so it is not closed around them. To bring these, make “${key}” a space for members only under Spaces, let in only those whom the source let in, and preview again.`,
  'other-members': (key) => `The space “${key}” is there already and lets in others than the source does. Make it a space for members only that lets in only those whom the source let in, and preview again.`,
  opened: (key) => `The space “${key}” was closed by an import and has been opened here since, so nothing more goes into it.`,
  outside: (key) => `This would not be in the space “${key}”, whose members are those of its space in the source.`,
  'not-prepared': (key) => `The space “${key}” could not be closed, so nothing goes into it.`,
}

const listed = (names: readonly string[]): string =>
  `${names.slice(0, NAMED).join(', ')}${names.length > NAMED ? ` and ${names.length - NAMED} more` : ''}`
const info = (code: string, message: string): MigrationIssue => ({ severity: 'info', code, message })
const lossy = (code: string, message: string): MigrationIssue => ({ severity: 'lossy', code, message })

export const blockIssue = (why: SpaceBlock, key: string): MigrationIssue => lossy(`space-${why}`, BLOCKS[why](key))

/** The remarks that say why something is held back for its space. */
export const SPACE_BLOCK_CODES: ReadonlySet<string> = new Set(Object.keys(BLOCKS).map((why) => `space-${why}`))

/** Every code of a remark about a space. They are said anew at each plan, because connections and spaces change. */
export const SPACE_CODES: readonly string[] = [
  'space-members', 'space-members-none', 'space-members-left-out', 'space-members-deactivated', 'space-members-anonymous',
  'space-members-signed-in', 'space-members-unnamed', 'space-members-narrowed', 'space-members-unknown', 'space-members-existing',
  'space-members-kept-changes', ...Object.keys(BLOCKS).map((why) => `space-${why}`),
]

const subjectOf = ({ subjectType, subjectId }: Member): string => `${subjectType}:${subjectId ?? ''}`
const bySubject = (members: readonly Member[]): Map<string, Member> => new Map(members.map((member) => [subjectOf(member), member]))
const ordered = (members: readonly Member[]): Member[] =>
  members.map(({ subjectType, subjectId, role }) => ({ subjectType, subjectId, role })).sort((left, right) => subjectOf(left).localeCompare(subjectOf(right)))
const areSame = (left: readonly Member[], right: readonly Member[]): boolean => stableJson(ordered(left) as never) === stableJson(ordered(right) as never)

/**
 * What the members become: as the source has them now, where nobody here has changed them since the
 * last import. Whoever the source no longer lets in leaves, whatever was done with them here.
 */
export const mergedMembers = (base: readonly Member[], current: readonly Member[], wanted: readonly Member[]): Member[] => {
  const [was, is, now] = [bySubject(base), bySubject(current), bySubject(wanted)]
  return ordered([...new Set([...is.keys(), ...now.keys()])].flatMap((subject) => {
    if (was.has(subject) && !now.has(subject)) return []
    const member = is.get(subject)?.role === was.get(subject)?.role ? now.get(subject) : is.get(subject)
    return member ? [member] : []
  }))
}

/** What a rollback leaves: what was there before, where nobody has changed what the job wrote. */
export const undoneMembers = (written: readonly Member[], current: readonly Member[], previous: readonly Member[]): Member[] => {
  const [did, is, was] = [bySubject(written), bySubject(current), bySubject(previous)]
  return ordered([...new Set([...did.keys(), ...is.keys(), ...was.keys()])].flatMap((subject) => {
    const member = is.get(subject)?.role === did.get(subject)?.role ? was.get(subject) : is.get(subject)
    return member ? [member] : []
  }))
}

const externalIdOf = (sourceKey: string): string => `space:${sourceKey}`

const noteOf = (record: ContentOriginRecord | undefined, key: string): SpaceNote | undefined =>
  (record?.kind === SPACE_KIND && record.targetId === key ? parseJson<SpaceNote>(record.metadata) : undefined)

export const createSpaceMembers = (
  { jobs, origins, target }: SpaceLookDeps,
  job: { readonly id: string; readonly source: string },
  connect: Connect,
) => {
  /** Listing the pages of a space is work that one plan need not do for each of its pages. */
  const inUse = new Map<string, Promise<boolean>>()

  const hasOtherPages = async (key: string): Promise<boolean> => {
    const ids = await target.pageIdsIn(key)
    for (let start = 0; start < ids.length; start += CHUNK) {
      const chunk = ids.slice(start, start + CHUNK)
      const own = new Set((await origins.listByTargets(chunk)).flatMap((origin) => (origin.source === job.source ? [origin.targetId] : [])))
      if (!chunk.every((id) => own.has(id))) return true
    }
    return false
  }

  /** The members that the source means, and what is left out of them. */
  const wantedBy = async (rights: SourceSpaceRights, key: string) => {
    const active = rights.grants.filter(({ deactivated }) => !deactivated)
    const members = new Map<string, Member>()
    const missing: string[] = []
    for (const role of ROLES) {
      const grants = active.filter((grant) => grant.role === role)
      if (!grants.length) continue
      const found = await connect(grants)
      missing.push(...found.missing)
      for (const member of found.members) {
        const known = members.get(subjectOf(member))
        members.set(subjectOf(member), { ...member, role: highestSpaceRole([role, ...(known ? [known.role] : [])])! })
      }
    }
    const meant = ordered([...members.values()])
    const names = (grants: typeof active): string[] => grants.map(({ name, key: id }) => name || id)
    const given = names(active).filter((name) => !missing.includes(name))
    const narrowed = names(active.filter(({ partial }) => partial)).filter((name) => !missing.includes(name))
    const deactivated = names(rights.grants.filter((grant) => grant.deactivated))
    const others = rights.others ?? []
    const wanted = [...members.values()]
    // Somebody has to be able to manage it, and administrators read everything as it is.
    if (!wanted.some(({ role }) => role === 'full')) wanted.push(ADMINS)
    const report = [
      given.length
        ? info('space-members', `The space “${key}” is for members only. Given access: ${listed(given)}`)
        : info('space-members-none', `The space “${key}” is for members only, and only administrators can open it until somebody is added.`),
      ...(missing.length ? [lossy('space-members-left-out',
        `These are not connected here, so they cannot open the space “${key}”: ${listed(missing)}`)] : []),
      ...(deactivated.length ? [lossy('space-members-deactivated',
        `Deactivated in the source, so they are not given the space “${key}”: ${listed(deactivated)}`)] : []),
      ...(others.includes('anonymous') ? [lossy('space-members-anonymous',
        `Visitors who are not signed in can view the space “${key}” in the source. Here only its members can, and visitors never. To let everybody who is signed in view it, add Everyone to it as a viewer.`)] : []),
      ...(others.includes('signed-in') ? [lossy('space-members-signed-in',
        `Everybody who is signed in can view the space “${key}” in the source. Here only its members can. To let everybody who is signed in view it, add Everyone to it as a viewer.`)] : []),
      ...(others.includes('unnamed') ? [lossy('space-members-unnamed',
        `The source lets others view the space “${key}” whom it gives no name for. They are not given it here.`)] : []),
      ...(narrowed.length ? [lossy('space-members-narrowed',
        `They only view the space “${key}” here, although they can change some things in the source: ${listed(narrowed)}`)] : []),
    ]
    return { wanted: ordered(wanted), meant, unconnected: missing, report }
  }

  const decide = async (
    key: string, sourceKey: string, rights: SourceSpaceRights | undefined, isPrepared: boolean, name: string | undefined,
  ): Promise<SpaceDecision> => {
    const { closable, space } = await target.spaces.look(key)
    const [record] = await origins.find([originIdOf(job.source, externalIdOf(sourceKey))])
    const note = noteOf(record, key)
    const meant = rights ? await wantedBy(rights, key) : undefined
    const unknown = [lossy('space-members-unknown',
      `The source does not say who may view the space “${key}”, so nobody is given access to it from there.`)]
    const isForEverybody = rights?.others?.some((other) => other === 'signed-in' || other === 'anonymous') ?? false
    const of = (more: Partial<SpaceDecision> = {}): SpaceDecision => ({
      key, sourceKey, ...(name ? { name } : {}), isForEverybody,
      meant: meant?.meant ?? [], unconnected: meant?.unconnected ?? [], report: meant?.report ?? unknown, ...more,
    })
    const blocked = (why: SpaceBlock): SpaceDecision => of({ why, report: [blockIssue(why, key)] })
    if (!closable) return blocked('not-closable')

    if (!space) {
      let used = inUse.get(key)
      if (!used) inUse.set(key, used = hasOtherPages(key))
      if (await used) return blocked('in-use')
      if (isPrepared) return blocked('not-prepared')
      const members = meant?.wanted ?? [ADMINS]
      return of({ write: { members, base: members } })
    }

    if (note && note.createdAt === space.createdAt) {
      if (!space.isClosed) return blocked('opened')
      // Where the source does not say any more, the members are left as they are.
      if (!meant) return of()
      const members = mergedMembers(note.base, space.members, meant.wanted)
      const changes = !areSame(members, space.members)
      if (changes && isPrepared) return blocked('not-prepared')
      const report = areSame(members, meant.wanted)
        ? meant.report
        : [...meant.report, info('space-members-kept-changes', `Changes made here to the members of the space “${key}” are kept.`)]
      return of({
        report,
        ...(changes || !areSame(note.base, meant.wanted)
          ? { write: { existing: space, ...(changes ? { members } : {}), base: meant.wanted, note } }
          : {}),
      })
    }

    // A space that somebody set up here is used as it is, when it lets in nobody whom the source does not.
    if (!space.isClosed) return blocked('other-members')
    // Where everybody who was signed in could view it, whoever has been let in here is nobody more than that.
    const meantSubjects = bySubject(meant?.wanted ?? [ADMINS])
    const extra: Member[] = []
    for (const member of isForEverybody ? [] : space.members) {
      if (!meantSubjects.has(subjectOf(member)) && subjectOf(member) !== subjectOf(ADMINS) && !await target.isAdministrator(member)) {
        extra.push(member)
      }
    }
    if (extra.length) return { ...blocked('other-members'), extra }
    return of({
      report: [
        info('space-members-existing', `The space “${key}” was for members only already, and its members are left as they are.`),
        ...meant?.report.filter(({ code }) => code !== 'space-members' && code !== 'space-members-none') ?? [],
      ],
    })
  }

  return {
    /**
     * What becomes of the space of a page. Null when its source has no spaces. `isPrepared` says that the
     * job has written the spaces it needs, as it has before it writes anything into them.
     */
    async of(staged: StagedPage, isPrepared: boolean): Promise<SpaceDecision | null> {
      const { space } = staged
      if (!space) return null
      const home = space.home ? await jobs.findItem(itemIdOf(job.id, space.home)) : undefined
      // The home page says where the space is here, also when its path was taken.
      // The space that an earlier import made of this one stays the one that the rights of the source go to,
      // also when the home page has been moved out of it here: what has been taken away there is taken away here.
      const [record] = await origins.find([originIdOf(job.source, externalIdOf(space.key))])
      const made = record?.kind === SPACE_KIND ? record.targetId : undefined
      const key = made && (await target.spaces.look(made)).space ? made : spaceKeyOf(home?.targetPath ?? normalizePath(space.key))
      const rights = home?.data ? parseJson<StagedPage>(home.data).space?.rights : undefined
      return await decide(key, space.key, rights, isPrepared, space.name)
    },
  }
}

/** Makes or changes a space, and notes it. False when the space is not as it was looked at. */
export const writeSpace = async (
  { origins, target }: {
    readonly origins: Pick<ContentOriginRepository, 'find' | 'save' | 'remove'>
    readonly target: Pick<MigrationTarget, 'spaces' | 'settleSpace'>
  },
  job: { readonly id: string; readonly source: string },
  actorId: string,
  { key, sourceKey, name, write }: SpaceDecision,
): Promise<boolean> => {
  if (!write) return true
  const { existing, members, base, note } = write
  const id = originIdOf(job.source, externalIdOf(sourceKey))
  const save = (kept: SpaceNote, version: number, jobId: string | null): Promise<void> => origins.save({
    id, source: job.source, externalId: externalIdOf(sourceKey), kind: SPACE_KIND, targetId: key, targetVersion: version,
    sourceHash: sha256Hex(stableJson(kept.base as never)), appliedHash: sha256Hex(stableJson(kept.written as never)),
    url: null, metadata: JSON.stringify(kept), jobId, importedAt: Date.now(),
  })
  if (!existing) {
    const createdAt = Date.now()
    // Noted first: a space that a stopped job made is then known as its own, and only that one.
    await save({ createdAt, createdByJob: job.id, base, written: members!, previous: [], previousBase: [] }, 1, job.id)
    if (!await target.spaces.create(key, createdAt, actorId, members!, name)) {
      await origins.remove(id)
      return false
    }
    await target.settleSpace(key)
    return true
  }
  const [record] = await origins.find([id])
  const isUntouched = record?.targetVersion === existing.version
  if (members && !await target.spaces.setMembers(key, existing.version, members, actorId)) return false
  await save({
    ...note!,
    base,
    ...(members ? { written: members, previous: existing.members, previousBase: note!.base } : {}),
  }, members && isUntouched ? existing.version + 1 : record?.targetVersion ?? existing.version, members ? job.id : record?.jobId ?? null)
  return true
}

/**
 * Takes back what a job did to spaces, after its pages are gone. A space that an import made and that
 * holds nothing goes again. One with something in it stays closed. Returns the keys of those that stay.
 */
export const rollBackSpaces = async (
  { origins, target }: {
    readonly origins: Pick<ContentOriginRepository, 'listBySource' | 'save' | 'remove'>
    readonly target: Pick<MigrationTarget, 'spaces' | 'pageIdsIn' | 'hasFilesIn'>
  },
  job: { readonly id: string; readonly source: string },
  actorId: string,
): Promise<string[]> => {
  const kept: string[] = []
  for (const record of await origins.listBySource(job.source, SPACE_KIND)) {
    const note = parseJson<SpaceNote>(record.metadata)
    if (record.jobId !== job.id && note.createdByJob !== job.id) continue
    const key = record.targetId
    const { space } = await target.spaces.look(key)
    if (!space || space.createdAt !== note.createdAt) {
      await origins.remove(record.id)
      continue
    }
    const isUntouched = space.version === record.targetVersion
    if (note.createdByJob && isUntouched && !(await target.pageIdsIn(key)).length && !await target.hasFilesIn(key)
      && await target.spaces.remove(key, space.version)) {
      await origins.remove(record.id)
      continue
    }
    if (record.jobId !== job.id || note.createdByJob === job.id) {
      kept.push(key)
      continue
    }
    const members = undoneMembers(note.written, space.members, note.previous)
    if (!areSame(members, space.members) && !await target.spaces.setMembers(key, space.version, members, actorId)) continue
    await origins.save({
      ...record,
      // A space that somebody else has changed stays marked as such, so that no later rollback takes it away.
      targetVersion: isUntouched ? space.version + (areSame(members, space.members) ? 0 : 1) : record.targetVersion,
      metadata: JSON.stringify({ ...note, base: note.previousBase, written: members, previous: note.previous }),
      jobId: null,
    })
  }
  return kept
}
