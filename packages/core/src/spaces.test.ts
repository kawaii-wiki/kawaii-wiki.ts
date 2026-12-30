/** The permission matrix. Its expected values are the tables of docs/SPACES.md, in both languages. */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { can, canOnSite, isClosedSpace, isHiddenBySpace, spaceRoleAt, type Action, type PageRule, type PermissionGrant, type PermissionPolicy, type Principal, type Role } from './permissions.ts'
import { cleanSpaceSettings, isPersonalSpaceKey, personalSpaceKey, type SpaceRole, type SpaceRules, type SpaceState } from './spaces.ts'

const PERSONAL = '~0123456789abcdef'
const MINE = '~fedcba9876543210'
const team = (changes: Partial<SpaceRules> = {}): SpaceRules =>
  ({ type: 'team', access: 'site', state: 'active', ownerId: null, members: [], ...changes })
const personal = (ownerId: string): SpaceRules => ({ type: 'personal', access: 'members', state: 'active', ownerId, members: [] })
const person = (role: Role): Principal => ({ id: 'me', role })
const memberWith = (role: SpaceRole | null): SpaceRules['members'] =>
  role ? [{ subjectType: 'user', subjectId: 'me', role }] : []

/** Every action. The compiler complains when one is missing here, and the test when one is missing in the docs. */
const ACTIONS = {
  'page:read': 'space',
  'page:create': 'space',
  'page:update': 'space',
  'page:write': 'alias',
  'page:delete': 'space',
  'page:move': 'space',
  'page:review': 'space',
  'asset:read': 'space',
  'asset:write': 'space',
  'asset:delete': 'space',
  'comment:read': 'space',
  'comment:write': 'space',
  'search:read': 'space',
  'space:manage': 'space',
  'git:sync': 'site',
  'automation:manage': 'site',
  'admin:access': 'site',
} as const satisfies Record<Action, 'space' | 'site' | 'alias'>
const SPACE_ACTIONS = (Object.keys(ACTIONS) as Action[]).filter((action) => ACTIONS[action] === 'space').sort()

const LANGUAGES = [
  {
    file: 'SPACES.md',
    yes: 'yes', no: 'no',
    siteRoles: { 'Not signed in': null, Viewer: 'viewer', Editor: 'editor', Administrator: 'admin' },
    spaceRoles: { none: null, Viewer: 'viewer', 'Can edit': 'editor', 'Full access': 'full' },
    nobody: 'None',
  },
  {
    file: 'SPACES.ja.md',
    yes: '可', no: '不可',
    siteRoles: { 未ログイン: null, 閲覧者: 'viewer', 編集者: 'editor', 管理者: 'admin' },
    spaceRoles: { なし: null, 閲覧のみ: 'viewer', 編集可: 'editor', フルアクセス: 'full' },
    nobody: 'なし',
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
const actionIn = (cell: string): Action => cell.match(/`(.+)`/)![1] as Action
const lookUp = <T>(names: Readonly<Record<string, T>>, name: string): T => {
  if (!(name in names)) throw new Error(`"${name}" is not a role`)
  return names[name]!
}

describe.each(LANGUAGES)('the permission matrix in $file', ({ file, yes, no, siteRoles, spaceRoles, nobody }) => {
  const isYes = (cell: string): boolean => {
    expect([yes, no]).toContain(cell as never)
    return cell === yes
  }
  /** What a column of the first table allows. */
  const roleTable = (): Map<string, Set<Action>> => {
    const { columns, rows } = readTable(file, 'roles')
    expect(rows.map(([cell]) => actionIn(cell!)).sort()).toEqual(SPACE_ACTIONS)
    return new Map([
      ...columns.map((column, index) =>
        [column, new Set(rows.filter((row) => isYes(row[index + 1]!)).map(([cell]) => actionIn(cell!)))] as const),
      [nobody, new Set<Action>()],
    ])
  }

  test('every combination of a site role and a space role allows exactly what the tables say', () => {
    const allowed = roleTable()
    const { rows } = readTable(file, 'effective')
    const expectedRows = Object.values(siteRoles).flatMap((site) =>
      site === null || site === 'admin' ? [`${site}/null`] : Object.values(spaceRoles).map((space) => `${site}/${space}`))
    expect(rows.map(([site, space]) => `${lookUp(siteRoles, site!)}/${lookUp(spaceRoles, space!)}`)).toEqual(expectedRows)

    for (const [siteName, spaceName, ...effective] of rows) {
      const site = lookUp<Role | null>(siteRoles, siteName!)
      const members = memberWith(lookUp<SpaceRole | null>(spaceRoles, spaceName!))
      const policy: PermissionPolicy = {
        spaces: new Map([
          ['open', team({ members })],
          ['closed', team({ access: 'members', members })],
          [PERSONAL, { ...personal('somebody'), members }],
        ]),
      }
      const principal = site && person(site)
      const seen = ['open', 'closed', PERSONAL].map((key) => ({
        actions: SPACE_ACTIONS.filter((action) => can(principal, action, { path: `${key}/page` }, policy)),
        isHidden: isHiddenBySpace(principal, `${key}/page`, policy),
      }))
      expect({ siteName, spaceName, seen }).toEqual({
        siteName,
        spaceName,
        seen: effective.map((role) => ({ actions: [...lookUp(Object.fromEntries(allowed), role)].sort(), isHidden: role === nobody })),
      })
    }
  })

  test('an archived or deleted space allows exactly what its table says', () => {
    const { rows } = readTable(file, 'states')
    expect(rows.map(([cell]) => actionIn(cell!)).sort()).toEqual(SPACE_ACTIONS)
    const states: SpaceState[] = ['archived', 'deleted']
    for (const [index, state] of states.entries()) {
      const expected = rows.filter((row) => isYes(row[index + 1]!)).map(([cell]) => actionIn(cell!)).sort()
      for (const [principal, members] of [[person('viewer'), memberWith('full')], [person('admin'), []]] as const) {
        const policy = { spaces: new Map([['old', team({ state, members })]]) }
        expect(SPACE_ACTIONS.filter((action) => can(principal, action, { path: 'old/page' }, policy))).toEqual(expected)
      }
    }
  })
})

describe('access in spaces', () => {
  const rule = (effect: 'allow' | 'deny', pattern: string, action: Action = 'page:update'): PageRule =>
    ({ subjectType: 'user', subjectId: 'me', action, effect, matcher: 'prefix', pattern })
  const grant = (effect: 'allow' | 'deny', action: Action): PermissionGrant => ({ subjectType: 'user', subjectId: 'me', action, effect })
  const inSpaces = (spaces: Record<string, SpaceRules>, more: Omit<PermissionPolicy, 'spaces'> = {}): PermissionPolicy =>
    ({ ...more, spaces: new Map(Object.entries(spaces)) })

  test('without configured spaces nothing changes for anybody', () => {
    for (const principal of [null, person('viewer'), person('editor'), person('admin')]) {
      for (const action of Object.keys(ACTIONS) as Action[]) {
        const before = can(principal, action)
        expect([action, can(principal, action, { path: 'docs/a' }), can(principal, action, { path: 'docs/a' }, inSpaces({ team: team({ access: 'members' }) }))])
          .toEqual([action, before, before])
      }
    }
  })

  test('the highest of several roles counts, from a person, a group and everyone', () => {
    const members: SpaceRules['members'] = [
      { subjectType: 'everyone', subjectId: null, role: 'viewer' },
      { subjectType: 'group', subjectId: 'writers', role: 'editor' },
      { subjectType: 'user', subjectId: 'boss', role: 'full' },
    ]
    const policy = inSpaces({ team: team({ access: 'members', members }) })
    expect([
      spaceRoleAt(null, 'team', policy),
      spaceRoleAt({ id: 'a', role: 'viewer' }, 'team', policy),
      spaceRoleAt({ id: 'a', role: 'viewer', groups: ['writers'] }, 'team', policy),
      spaceRoleAt({ id: 'boss', role: 'viewer', groups: ['writers'] }, 'team', policy),
    ]).toEqual([null, 'viewer', 'editor', 'full'])
  })

  test('a rule that denies wins over a role in the space', () => {
    const policy = inSpaces({ team: team({ members: memberWith('full') }) }, { pageRules: [rule('deny', 'team/locked')] })
    expect(['team/locked/a', 'team/a'].map((path) => can(person('viewer'), 'page:update', { path }, policy))).toEqual([false, true])
    const denied = inSpaces({ team: team({ members: memberWith('full') }) }, { grants: [grant('deny', 'page:delete')] })
    expect(can(person('viewer'), 'page:delete', { path: 'team/a' }, denied)).toBe(false)
  })

  test('a closed space lets nobody in through rules and grants, but members can get more', () => {
    const more = { pageRules: [rule('allow', 'team'), rule('allow', 'team', 'page:read')], grants: [grant('allow', 'page:update'), grant('allow', 'page:delete')] }
    const outside = inSpaces({ team: team({ access: 'members' }) }, more)
    expect((['page:read', 'page:update', 'page:delete'] as const).map((action) => can(person('editor'), action, { path: 'team/a' }, outside))).toEqual([false, false, false])
    const inside = inSpaces({ team: team({ access: 'members', members: memberWith('viewer') }) }, more)
    expect((['page:read', 'page:update', 'page:delete'] as const).map((action) => can(person('viewer'), action, { path: 'team/a' }, inside))).toEqual([true, true, false])
  })

  test('a personal space has only its owner, also when nobody knows the space', () => {
    const policy = inSpaces({ [MINE]: personal('me'), [PERSONAL]: { ...personal('other'), members: memberWith('full') } })
    expect(spaceRoleAt(person('viewer'), MINE, policy)).toBe('full')
    for (const key of [PERSONAL, '~aaaaaaaaaaaaaaaa']) {
      expect(spaceRoleAt(person('admin'), key, policy)).toBeNull()
      expect(isHiddenBySpace(person('admin'), `${key}/a`, policy)).toBe(true)
    }
    // A shared space at such a key would open it to the site, so it does not count.
    expect(spaceRoleAt(person('admin'), PERSONAL, inSpaces({ [PERSONAL]: team() }))).toBeNull()
  })

  test('a space is closed when only its members, or its owner, can open it', () => {
    const policy = inSpaces({ team: team(), hr: { ...team(), access: 'members' }, [MINE]: personal('me') })
    expect(['docs/a', 'team/a', 'hr', 'hr/a', 'hr2/a', `${MINE}/a`, '~aaaaaaaaaaaaaaaa/a'].map((path) => isClosedSpace(path, policy)))
      .toEqual([false, false, true, true, false, true, true])
  })

  test('a limited key stays within its scopes in every space', () => {
    const key: Principal = { ...person('admin'), limitedTo: ['page:read'] }
    const policy = inSpaces({ team: team({ members: memberWith('full') }), [MINE]: personal('me') })
    for (const path of ['team/a', `${MINE}/a`, 'docs/a']) {
      expect(SPACE_ACTIONS.filter((action) => can(key, action, { path }, policy))).toEqual(['page:read'])
    }
  })

  test('a role in one space gives nothing on the site as a whole', () => {
    const principal = { ...person('viewer'), policy: inSpaces({ team: team({ members: memberWith('full') }) }) }
    expect([can(principal, 'page:create'), canOnSite(principal, 'page:create'), can(principal, 'admin:access')]).toEqual([true, false, false])
    const archived = { ...person('viewer'), policy: inSpaces({ team: team({ state: 'archived', members: memberWith('full') }) }) }
    expect(can(archived, 'page:create')).toBe(false)
  })

  test('settings that are missing or unknown keep their defaults', () => {
    expect(cleanSpaceSettings(null)).toEqual({ publicSharing: true, aiPolicy: 'off' })
    expect(cleanSpaceSettings({ publicSharing: 'no', aiPolicy: 'cloud', extra: 1 })).toEqual({ publicSharing: true, aiPolicy: 'off' })
    expect(cleanSpaceSettings({ publicSharing: false, aiPolicy: 'local' })).toEqual({ publicSharing: false, aiPolicy: 'local' })
  })

  test('keys of personal spaces cannot be mistaken for others', () => {
    const key = personalSpaceKey(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 255]))
    expect(key).toBe('~00010203040506ff')
    expect([key, 'docs', '~short', 'x~0001020304050607'].map(isPersonalSpaceKey)).toEqual([true, false, false, false])
  })
})
