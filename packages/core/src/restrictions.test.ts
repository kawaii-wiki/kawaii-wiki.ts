/** The permission matrix of restrictions. Its expected values are the tables of docs/PAGE_ACCESS.md, in both languages. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  accessBasis, can, canRestrict, isHidden, isHiddenByRestriction, isHiddenBySpace,
  type Action, type PageRule, type PermissionPolicy, type Principal, type Role,
} from './permissions.ts'
import { cleanRestrictionMembers, parseRestrictionMembers, restrictionMapOf, restrictionsAt, type PageRestriction } from './restrictions.ts'
import type { SpaceMember, SpaceRole, SpaceRules } from './spaces.ts'

const PERSONAL = '~0123456789abcdef'
const ROLES = [null, 'viewer', 'editor', 'full'] as const
const RANK: Readonly<Record<SpaceRole, number>> = { viewer: 1, editor: 2, full: 3 }

const SPACE_ACTIONS: readonly Action[] = [
  'page:read', 'page:create', 'page:update', 'page:write', 'page:delete', 'page:move', 'page:review',
  'asset:read', 'asset:write', 'asset:delete', 'comment:read', 'comment:write', 'search:read', 'space:manage',
]

const team = (changes: Partial<SpaceRules> = {}): SpaceRules =>
  ({ type: 'team', access: 'site', state: 'active', ownerId: null, members: [], ...changes })
const mine = (ownerId: string): SpaceRules => ({ type: 'personal', access: 'members', state: 'active', ownerId, members: [] })
const person = (role: Role): Principal => ({ id: 'me', role, groups: ['writers'] })
const asUser = (role: SpaceRole, id = 'me'): SpaceMember => ({ subjectType: 'user', subjectId: id, role })
const asGroup = (role: SpaceRole, id = 'writers'): SpaceMember => ({ subjectType: 'group', subjectId: id, role })
const asEveryone = (role: SpaceRole): SpaceMember => ({ subjectType: 'everyone', subjectId: null, role })
const spaceMembers = (role: SpaceRole | null): SpaceMember[] => (role ? [asUser(role)] : [])
/** A restriction that names somebody else, and this person with `role` if there is one. */
const restriction = (path: string, scope: PageRestriction['scope'], ...own: readonly (SpaceMember | null)[]): PageRestriction =>
  ({ path, scope, members: [asUser('full', 'somebody'), ...own.flatMap((member) => member ?? [])] })
const policyOf = (space: SpaceRules, restrictions: readonly PageRestriction[] = [], pageRules: readonly PageRule[] = []): PermissionPolicy =>
  ({ spaces: new Map([['docs', space]]), restrictions: restrictionMapOf(restrictions), pageRules })
const allowed = (principal: Principal | null, path: string, policy: PermissionPolicy): Action[] =>
  SPACE_ACTIONS.filter((action) => can(principal, action, { path }, policy))

const LANGUAGES = [
  {
    file: 'PAGE_ACCESS.md', yes: 'yes', no: 'no',
    restrictionRoles: { 'Left out': null, 'Can view': 'viewer', 'Can edit': 'editor', 'Full access': 'full' },
    spaceRoles: { 'Not signed in': 'anonymous', Viewer: 'viewer', 'Can edit': 'editor', 'Full access': 'full' },
    unrestricted: 'No restriction',
    levels: { None: 'none', View: 'view', Edit: 'edit', Restrict: 'restrict' },
  },
  {
    file: 'PAGE_ACCESS.ja.md', yes: '可', no: '不可',
    restrictionRoles: { 対象外: null, 閲覧のみ: 'viewer', 編集可: 'editor', フルアクセス: 'full' },
    spaceRoles: { 未ログイン: 'anonymous', 閲覧のみ: 'viewer', 編集可: 'editor', フルアクセス: 'full' },
    unrestricted: '制限なし',
    levels: { なし: 'none', 閲覧: 'view', 編集: 'edit', 制限: 'restrict' },
  },
] as const

const cellsOf = (line: string): string[] => line.split('|').slice(1, -1).map((cell) => cell.trim())

/** The table that follows a `<!-- matrix: name -->` marker. */
const readTable = (file: string, name: string): { columns: string[]; rows: string[][] } => {
  const lines = readFileSync(join(import.meta.dir, '../../../docs', file), 'utf8').split('\n')
  const start = lines.indexOf(`<!-- matrix: ${name} -->`) + 1
  const table = lines.slice(start, lines.findIndex((line, index) => index >= start && !line.startsWith('|')))
  return { columns: cellsOf(table[0]!).slice(1), rows: table.slice(2).map(cellsOf) }
}
const lookUp = <T>(names: Readonly<Record<string, T>>, name: string): T => {
  if (!(name in names)) throw new Error(`"${name}" is not a role`)
  return names[name]!
}

describe.each(LANGUAGES)('the restriction matrix in $file', ({ file, yes, no, restrictionRoles, spaceRoles, unrestricted, levels }) => {
  test('a role in a restriction lets through exactly what the table says', () => {
    const { columns, rows } = readTable(file, 'actions')
    expect(columns.map((column) => lookUp<SpaceRole | null>(restrictionRoles, column))).toEqual([...ROLES])
    expect(rows.map(([cell]) => cell!.match(/`(.+)`/)![1]).sort())
      .toEqual(SPACE_ACTIONS.filter((action) => action !== 'page:write').toSorted())
    for (const [index, column] of columns.entries()) {
      const role = lookUp<SpaceRole | null>(restrictionRoles, column)
      // Somebody with full access to the space would not be held, so this one only edits there.
      const policy = policyOf(team({ access: 'members', members: [asUser('editor')] }), [restriction('docs/page', 'page', role && asUser(role))])
      for (const [cell, ...values] of rows) {
        expect([yes, no]).toContain(values[index] as never)
        const action = cell!.match(/`(.+)`/)![1] as Action
        // What the space role itself does not include, no restriction can give.
        const inSpace = can(person('viewer'), action, { path: 'docs/page' }, policyOf(policy.spaces!.get('docs')!))
        // Managing the space is not something that a role in a restriction reaches.
        if (action === 'space:manage') continue
        expect([column, action, can(person('viewer'), action, { path: 'docs/page' }, policy)])
          .toEqual([column, action, values[index] === yes && inSpace])
      }
    }
  })

  test('every role in a space with every role in a restriction ends as the table says', () => {
    const { columns, rows } = readTable(file, 'effective')
    expect(columns).toEqual([unrestricted, ...Object.keys(restrictionRoles)])
    expect(rows.map(([cell]) => lookUp<string>(spaceRoles, cell!))).toEqual(['anonymous', 'viewer', 'editor', 'full'])
    for (const [spaceName, ...expected] of rows) {
      const spaceRole = lookUp<'anonymous' | SpaceRole>(spaceRoles, spaceName!)
      const principal = spaceRole === 'anonymous' ? null : person('viewer')
      const members = spaceRole === 'anonymous' ? [] : spaceMembers(spaceRole)
      const levelOf = (restrictions: readonly PageRestriction[]): string => {
        const policy = policyOf(team({ members }), restrictions)
        if (canRestrict(principal, 'docs/page', policy)) return 'restrict'
        if (can(principal, 'page:update', { path: 'docs/page' }, policy)) return 'edit'
        return can(principal, 'page:read', { path: 'docs/page' }, policy) ? 'view' : 'none'
      }
      const seen = [levelOf([]), ...ROLES.map((role) => levelOf([restriction('docs/page', 'page', role && asUser(role))]))]
      expect([spaceName, seen]).toEqual([spaceName, expected.map((cell) => lookUp<string>(levels, cell))])
    }
  })
})

describe('restrictions, for every principal and every way to inherit', () => {
  const SITE_ROLES: readonly (Role | null)[] = [null, 'viewer', 'editor', 'admin']
  const SPACES = [
    ['open', (members: SpaceMember[]) => team({ members })],
    ['members only', (members: SpaceMember[]) => team({ access: 'members', members })],
    ['archived', (members: SpaceMember[]) => team({ state: 'archived', members })],
    ['deleted', (members: SpaceMember[]) => team({ state: 'deleted', members })],
  ] as const
  const PATH = 'docs/a/b'
  type Held = SpaceRole | null | undefined
  /** Where a restriction can stand, and whether it then holds at `docs/a/b`. */
  const PLACES = [
    ['docs/a/b', 'page', true],
    ['docs/a/b', 'subtree', true],
    ['docs/a', 'subtree', true],
    ['docs', 'subtree', true],
    ['docs/a', 'page', false],
    ['docs/a/b/c', 'subtree', false],
    ['docs/x', 'subtree', false],
  ] as const
  const naming = [['by name', asUser], ['through a group', asGroup], ['as everyone', asEveryone]] as const
  const lowest = (roles: readonly (SpaceRole | null)[]): SpaceRole | null =>
    roles.some((role) => role === null) ? null : (roles as SpaceRole[]).toSorted((a, b) => RANK[a] - RANK[b])[0]!

  test('a restriction only takes away, the lowest of those that hold counts, and managers are held by none', () => {
    let checked = 0
    for (const siteRole of SITE_ROLES) {
      for (const [spaceName, space] of SPACES) {
        for (const spaceRole of siteRole === null ? [null] : ROLES) {
          const principal = siteRole && person(siteRole)
          const rules = space(spaceMembers(spaceRole))
          const open = policyOf(rules)
          const isManager = principal !== null && (siteRole === 'admin' || spaceRole === 'full')
          // One restriction anywhere, then two at once.
          for (const [path, scope, holds] of PLACES) {
            for (const [how, member] of naming) {
              for (const role of ROLES) {
                const restrictions = [restriction(path, scope, role && member(role))]
                const policy = policyOf(rules, restrictions)
                const held: Held = holds && !isManager ? (principal && role) : undefined
                const expected = held === undefined ? allowed(principal, PATH, open)
                  : allowed(principal, PATH, open).filter((action) => includes(held, action))
                expect({ siteRole, spaceName, spaceRole, path, scope, how, role, actions: allowed(principal, PATH, policy) })
                  .toEqual({ siteRole, spaceName, spaceRole, path, scope, how, role, actions: expected })
                expect(isHiddenByRestriction(principal, PATH, policy)).toBe(held === null)
                expect(isHidden(principal, PATH, policy)).toBe(held === null || isHiddenBySpace(principal, PATH, open))
                checked += 1
              }
            }
          }
          for (const above of ROLES) {
            for (const own of ROLES) {
              const policy = policyOf(rules, [
                restriction('docs/a', 'subtree', above && asUser(above)),
                restriction(PATH, 'page', own && asGroup(own)),
              ])
              const held: Held = isManager ? undefined : principal && lowest([above, own])
              const expected = held === undefined ? allowed(principal, PATH, open)
                : allowed(principal, PATH, open).filter((action) => includes(held, action))
              expect({ siteRole, spaceName, spaceRole, above, own, actions: allowed(principal, PATH, policy) })
                .toEqual({ siteRole, spaceName, spaceRole, above, own, actions: expected })
              checked += 1
            }
          }
        }
      }
    }
    expect(checked).toBe((1 + 3 * 4) * SPACES.length * (PLACES.length * naming.length * ROLES.length + ROLES.length ** 2))
  })

  test('a rule that denies still wins, and one that allows does not open a restricted page', () => {
    const rule = (effect: 'allow' | 'deny'): PageRule => ({ subjectType: 'user', subjectId: 'me', action: 'page:update', effect, matcher: 'prefix', pattern: 'docs' })
    const members = [asUser('editor')]
    const inside = restriction('docs/a', 'page', asUser('editor'))
    const outside = restriction('docs/a', 'page')
    expect([
      can(person('viewer'), 'page:update', { path: 'docs/a' }, policyOf(team({ members }), [inside], [rule('deny')])),
      can(person('editor'), 'page:update', { path: 'docs/a' }, policyOf(team({ members }), [outside], [rule('allow')])),
      can(person('viewer'), 'page:update', { path: 'docs/a' }, policyOf(team({ access: 'members', members }), [outside], [rule('allow')])),
    ]).toEqual([false, false, false])
  })

  test('a limited key is held like its role, and never gets more than its scopes', () => {
    const key: Principal = { id: 'api-key:1', role: 'editor', groups: ['editors'], limitedTo: ['page:read'] }
    const byName = policyOf(team(), [restriction('docs/a', 'page', asUser('full'))])
    const byGroup = policyOf(team(), [restriction('docs/a', 'page', asGroup('full', 'editors'))])
    expect([allowed(key, 'docs/a', byName), allowed(key, 'docs/a', byGroup)]).toEqual([[], ['page:read']])
  })

  test('a personal space is its owner\'s whatever a restriction says, and nobody restricts anything there', () => {
    const policy: PermissionPolicy = {
      spaces: new Map([[PERSONAL, mine('me')]]),
      restrictions: restrictionMapOf([restriction(`${PERSONAL}/a`, 'page')]),
    }
    expect(can(person('viewer'), 'page:update', { path: `${PERSONAL}/a` }, policy)).toBe(true)
    expect(canRestrict(person('viewer'), `${PERSONAL}/a`, policy)).toBe(false)
    expect(can({ id: 'other', role: 'admin' }, 'page:read', { path: `${PERSONAL}/a` }, policy)).toBe(false)
  })

  test('explains which restrictions hold and what each of them gives', () => {
    const policy = policyOf(team({ members: [asUser('editor')] }), [
      restriction('docs', 'subtree', asGroup('viewer')),
      restriction(PATH, 'page', asUser('editor')),
      restriction('docs/x', 'subtree'),
    ])
    expect(accessBasis(person('viewer'), PATH, policy)).toMatchObject({
      siteRole: 'viewer',
      spaceRole: 'editor',
      passesRestrictions: false,
      restrictions: [{ path: 'docs', scope: 'subtree', role: 'viewer' }, { path: PATH, scope: 'page', role: 'editor' }],
    })
  })
})

describe('restriction members', () => {
  test('what cannot be read lets fewer people in, never more', () => {
    expect(parseRestrictionMembers('not json')).toEqual([])
    expect(parseRestrictionMembers('{"subjectType":"everyone","role":"editor"}')).toEqual([])
    expect(cleanRestrictionMembers([
      null,
      { subjectType: 'user', subjectId: '', role: 'full' },
      { subjectType: 'user', subjectId: 'a', role: 'owner' },
      { subjectType: 'role', subjectId: 'a', role: 'full' },
      { subjectType: 'everyone', subjectId: 'a', role: 'viewer' },
    ])).toEqual([{ subjectType: 'everyone', subjectId: null, role: 'viewer' }])
    // A restriction without members leaves everybody out who does not manage the space.
    const policy = policyOf(team(), [{ path: 'docs/a', scope: 'page', members: [] }])
    expect(can(person('editor'), 'page:read', { path: 'docs/a' }, policy)).toBe(false)
    expect(can(person('admin'), 'page:read', { path: 'docs/a' }, policy)).toBe(true)
    expect(restrictionsAt('docs/a', policy.restrictions)).toHaveLength(1)
  })
})

const VIEWER: ReadonlySet<Action> = new Set(['page:read', 'search:read', 'asset:read', 'comment:read', 'comment:write'])
function includes(role: SpaceRole | null, action: Action): boolean {
  if (role === null) return false
  if (role === 'full') return true
  if (role === 'viewer') return VIEWER.has(action)
  return action !== 'space:manage'
}
