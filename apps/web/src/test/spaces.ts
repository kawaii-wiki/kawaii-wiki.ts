import type { MovePreview, SpaceView } from '@/lib/api'

/** A set-up team space. */
export const spaceView = (key: string, changes: Partial<SpaceView> = {}): SpaceView => ({
  key,
  name: key,
  description: '',
  icon: '',
  type: 'team',
  access: 'site',
  state: 'active',
  owner: null,
  role: 'viewer',
  publicSharing: true,
  aiPolicy: 'off',
  position: 0,
  pages: 0,
  createdAt: 1,
  updatedAt: 1,
  ...changes,
})

/** A move that changes nothing but the address. */
export const movePreview = (from: string, to: string, changes: Partial<MovePreview> = {}): MovePreview => ({
  from,
  to,
  fromSpace: from.split('/')[0]!,
  toSpace: to.split('/')[0]!,
  crossesSpaces: from.split('/')[0] !== to.split('/')[0],
  pages: [{ from, to, title: from }],
  subpages: 0,
  conflicts: [],
  refused: [],
  links: { rewritten: [], redirected: [], broken: [], toPersonal: [], redirects: true },
  access: { gainReading: 0, loseReading: 0, gainEditing: 0, loseEditing: 0, publicBefore: false, publicAfter: false },
  shares: [],
  leavingShares: [],
  endedRows: [],
  historyHidden: false,
  restrictionProblem: null,
  ...changes,
})
