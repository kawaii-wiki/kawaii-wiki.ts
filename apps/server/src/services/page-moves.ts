/**
 * What a move or copy would do, before anybody decides about it. The plan comes
 * from the page service, which follows the same one when it moves the pages.
 *
 * Only what the person may know is in the answer: people are counted, not named,
 * and a page that they cannot see does not appear.
 */
import {
  type AppError,
  type Principal,
  type Result,
  can,
  extractPageLinks,
  isPersonalPath,
  isPersonalSpaceKey,
  normalizeLinkPath,
  ok,
  restrictionsAt,
  spaceKeyOf,
} from '@kawaii-wiki/core'
import type { AdminRepository } from '../repositories/admin.ts'
import { restrictionsAfterMove } from '../repositories/page-restrictions.ts'
import type { PageRecord } from '../repositories/pages.ts'
import type { AuthzService } from './authz.ts'
import type { PageAccessService } from './page-access.ts'
import type { PageMove, PageService, RestrictionProblem } from './pages.ts'
import type { PageShareService } from './shares.ts'
import type { SpaceService } from './spaces.ts'
import { isUserActive } from './users.ts'

export interface MovePreviewPage {
  readonly path: string
  readonly title: string
}

/** How many people win or lose something with at least one of the pages. */
export interface AccessEffect {
  readonly gainReading: number
  readonly loseReading: number
  readonly gainEditing: number
  readonly loseEditing: number
  /** Whether somebody who is not signed in can read at least one of the pages. */
  readonly publicBefore: boolean
  readonly publicAfter: boolean
}

export interface MovePreview {
  readonly from: string
  readonly to: string
  readonly fromSpace: string
  readonly toSpace: string
  readonly crossesSpaces: boolean
  readonly pages: ReadonlyArray<{ readonly from: string; readonly to: string; readonly title: string }>
  /** How many pages lie below that could go along. */
  readonly subpages: number
  /** What stands in the way. With an entry in one of these the move is refused. */
  readonly conflicts: ReadonlyArray<{ readonly path: string; readonly inTrash: boolean }>
  readonly refused: readonly MovePreviewPage[]
  readonly links: {
    /** Other pages whose links will follow. */
    readonly rewritten: readonly MovePreviewPage[]
    /** Other pages whose links keep the old path, which leads everybody to the new one who can open it. */
    readonly redirected: readonly MovePreviewPage[]
    /** Other pages whose links will lead nowhere. */
    readonly broken: readonly MovePreviewPage[]
    /** Pages of this move that link into a personal space, where nobody else can follow. */
    readonly toPersonal: readonly MovePreviewPage[]
    /** Whether the old paths lead to the new ones. */
    readonly redirects: boolean
  }
  readonly access: AccessEffect
  /** Pages whose public link stops working. */
  readonly shares: readonly MovePreviewPage[]
  /** Pages that a public link of a page above stops opening. */
  readonly leavingShares: readonly MovePreviewPage[]
  /** Pages that stop being rows of their Base, and lose their values there. */
  readonly endedRows: readonly MovePreviewPage[]
  /** Whether versions from before the move are only shown to people who are in the old space. */
  readonly historyHidden: boolean
  /** Why the restrictions cannot go along. The move is refused then. */
  readonly restrictionProblem: RestrictionProblem | null
}

export interface CopyPreview extends Pick<MovePreview, 'from' | 'to' | 'pages' | 'subpages' | 'conflicts' | 'refused' | 'restrictionProblem'> {
  /** Whether somebody who is not signed in will be able to read a copy once it is published. */
  readonly publicAfter: boolean
}

export interface PageMoveService {
  previewMove(principal: Principal | null, from: string, to: string, subtree?: boolean): Promise<Result<MovePreview, AppError>>
  previewCopy(principal: Principal | null, from: string, to: string, subtree?: boolean): Promise<Result<CopyPreview, AppError>>
}

export interface PageMoveServiceOptions {
  readonly pages: Pick<PageService, 'planMove' | 'planCopy' | 'allActive'>
  readonly access: Pick<PageAccessService, 'visible' | 'canReadPath'>
  readonly shares: Pick<PageShareService, 'isShared' | 'closedByMoving'>
  readonly users: Pick<AdminRepository, 'listUsers' | 'listGroupMemberships'>
  readonly authz: Pick<AuthzService, 'principalsForUsers' | 'policy'>
  readonly spaces: Pick<SpaceService, 'isClosed'>
}

const summary = ({ path, title }: Pick<PageRecord, 'path' | 'title'>): MovePreviewPage => ({ path, title })
const stepOf = ({ page, newPath }: PageMove) => ({ from: page.path, to: newPath, title: page.title })
const linkedPaths = ({ content }: PageRecord): string[] => extractPageLinks(content).map(({ path }) => path)
const obstacleOf = ({ path, lifecycle }: PageRecord) => ({ path, inTrash: lifecycle !== 'active' })

export const createPageMoveService = ({ pages, access, shares, users, authz, spaces }: PageMoveServiceOptions): PageMoveService => {
  const isPublicAt = async (paths: readonly string[]): Promise<boolean> =>
    (await Promise.all(paths.map((path) => access.canReadPath(null, path)))).some(Boolean)

  const accessEffect = async (from: string, to: string, moves: readonly PageMove[]): Promise<AccessEffect> => {
    const people = await authz.principalsForUsers((await users.listUsers()).filter(isUserActive), await users.listGroupMemberships())
    // Restrictions go along with the pages that they are on.
    const moving = new Set(moves.map(({ page }) => page.id))
    const after = restrictionsAfterMove(
      (await authz.policy()).restrictions,
      { from, to },
      moves.map(({ page }) => page.path),
      (await pages.allActive()).filter(({ id }) => !moving.has(id)).map(({ path }) => path),
    )
    const count = (action: 'page:read' | 'page:update', wins: boolean): number =>
      people.filter((person) => moves.some(({ page, newPath }) =>
        can(person, action, { path: page.path }) !== wins
        && can(person, action, { path: newPath }, { ...person.policy, restrictions: after }) === wins)).length
    return {
      gainReading: count('page:read', true),
      loseReading: count('page:read', false),
      gainEditing: count('page:update', true),
      loseEditing: count('page:update', false),
      publicBefore: await isPublicAt(moves.map(({ page }) => page.path)),
      // No restriction lets in somebody who is not signed in.
      publicAfter: await isPublicAt(moves.map(({ newPath }) => newPath).filter((path) => !restrictionsAt(path, after).length)),
    }
  }

  return {
    async previewMove(principal, oldPath, newPath, subtree = false) {
      const plan = await pages.planMove(oldPath, newPath, principal, { subtree })
      if (!plan.ok) return plan
      const { from, to, pages: moves, subpages, conflicts, refused, relinked, parted, restrictionProblem } = plan.value
      const [fromSpace, toSpace] = [spaceKeyOf(from), spaceKeyOf(to)]
      const moving = new Set(moves.map(({ page }) => page.id))
      const oldPaths = new Set(moves.map(({ page }) => normalizeLinkPath(page.path)))
      const others = (await access.visible(principal, await pages.allActive())).filter(({ id }) => !moving.has(id))
      const following = new Set(relinked.map(({ page }) => page.id))
      const linking = others.filter((page) => linkedPaths(page).some((path) => oldPaths.has(path)))
      const [rewritten, left] = [linking.filter(({ id }) => following.has(id)), linking.filter(({ id }) => !following.has(id))]
      const redirects = !(fromSpace !== toSpace && isPersonalSpaceKey(toSpace))
      const shared = await Promise.all(moves.map(async ({ page }) => await shares.isShared(page.path) ? [page] : []))
      const closed = await shares.closedByMoving(moves.map(({ page, newPath }) => ({ pageId: page.id, oldPath: page.path, newPath })))
      return ok({
        from,
        to,
        fromSpace,
        toSpace,
        crossesSpaces: fromSpace !== toSpace,
        pages: moves.map(stepOf),
        subpages,
        conflicts: conflicts.map(obstacleOf),
        refused: refused.map(summary),
        links: {
          rewritten: rewritten.map(summary),
          redirected: redirects ? left.map(summary) : [],
          broken: redirects ? [] : left.map(summary),
          toPersonal: isPersonalSpaceKey(toSpace) ? [] : moves
            .filter(({ page }) => linkedPaths(page).some((path) => isPersonalPath(path) && !oldPaths.has(path)))
            .map(({ page }) => summary(page)),
          redirects,
        },
        access: await accessEffect(from, to, moves),
        shares: shared.flat().map(summary),
        leavingShares: moves.filter(({ page }) => closed.has(page.id)).map(({ page }) => summary(page)),
        endedRows: (await access.visible(principal, parted)).map(summary),
        historyHidden: fromSpace !== toSpace && await spaces.isClosed(fromSpace),
        restrictionProblem,
      })
    },

    async previewCopy(principal, fromPath, newPath, subtree = false) {
      const plan = await pages.planCopy(fromPath, newPath, principal, { subtree })
      if (!plan.ok) return plan
      const { from, to, pages: copies, subpages, conflicts, refused, restrictionProblem } = plan.value
      return ok({
        from,
        to,
        pages: copies.map(stepOf),
        subpages,
        conflicts: conflicts.map(obstacleOf),
        refused: refused.map(summary),
        restrictionProblem,
        // A copy is restricted like its source.
        publicAfter: await (async () => {
          const { restrictions } = await authz.policy()
          return await isPublicAt(copies.filter(({ page }) => !restrictionsAt(page.path, restrictions).length).map((copy) => copy.newPath))
        })(),
      })
    },
  }
}
