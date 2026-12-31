import { normalizePath, spaceKeyOf } from '@kawaii-wiki/core'
import type { MovePreview } from './api'
import { t } from './i18n'

export const parentFolder = (path: string): string => path.split('/').slice(0, -1).join('/')

/** Path a page gets when it is moved into a folder; its own last segment is kept. */
export const pathInFolder = (sourcePath: string, folder: string): string => {
  const parent = normalizePath(folder)
  const name = sourcePath.split('/').filter(Boolean).at(-1) ?? sourcePath
  return parent ? `${parent}/${name}` : name
}

/** The same path in another space, or at the top level when `key` is empty. */
export const pathInSpace = (path: string, key: string): string =>
  [key, ...path.split('/').slice(spaceKeyOf(path) === path ? 0 : 1)].filter(Boolean).join('/')

export const isInsideItself = (sourcePath: string, destination: string): boolean =>
  destination.startsWith(`${sourcePath}/`)

export interface MoveEffect {
  readonly text: string
  /** The pages it is about, when they are others than the ones that move. */
  readonly pages?: ReadonlyArray<{ readonly path: string; readonly title: string }>
}

/** Why a move or copy would be refused for the restrictions that go with it. */
export const restrictionObstacle = (problem: NonNullable<MovePreview['restrictionProblem']>): string =>
  t(problem === 'space' ? 'restrictionWouldCloseSpace' : 'restrictionWouldTakePages')

const when = (condition: unknown, effect: () => MoveEffect): MoveEffect[] => condition ? [effect()] : []

/** Whether somebody, signed in or not, can no longer read what moves. */
export const losesReaders = ({ access }: MovePreview): boolean =>
  Boolean(access.loseReading) || (access.publicBefore && !access.publicAfter)

/** What a move does apart from the new address, first what somebody loses by it. `unseen` is about synced blocks. */
export const moveEffects = (preview: MovePreview, nameOf: (spaceKey: string) => string, unseen = ''): MoveEffect[] => {
  const { access, endedRows, leavingShares, links, shares } = preview
  return [
    ...when(preview.crossesSpaces, () => ({ text: t('moveChangesSpace', { from: nameOf(preview.fromSpace), to: nameOf(preview.toSpace) }) })),
    ...when(access.loseReading, () => ({ text: t('moveLosesReading', { count: access.loseReading }) })),
    ...when(access.publicBefore && !access.publicAfter, () => ({ text: t('moveLosesPublic') })),
    ...when(access.loseEditing, () => ({ text: t('moveLosesEditing', { count: access.loseEditing }) })),
    ...when(access.gainReading, () => ({ text: t('moveGainsReading', { count: access.gainReading }) })),
    ...when(!access.publicBefore && access.publicAfter, () => ({ text: t('moveGainsPublic') })),
    ...when(access.gainEditing, () => ({ text: t('moveGainsEditing', { count: access.gainEditing }) })),
    // Who can no longer read what moves no longer sees its blocks in other pages either.
    ...when(unseen, () => ({ text: unseen })),
    ...when(shares.length, () => ({ text: t('moveEndsShares', { count: shares.length }), pages: shares })),
    ...when(leavingShares.length, () => ({ text: t('moveLeavesShares', { count: leavingShares.length }), pages: leavingShares })),
    ...when(endedRows.length, () => ({ text: t('moveEndsRows', { count: endedRows.length }), pages: endedRows })),
    ...when(links.broken.length, () => ({ text: t('moveBreaksLinks', { count: links.broken.length }), pages: links.broken })),
    ...when(links.toPersonal.length, () => ({ text: t('moveLinksToPersonal', { count: links.toPersonal.length }), pages: links.toPersonal })),
    ...when(preview.historyHidden, () => ({ text: t('moveHidesHistory', { name: nameOf(preview.fromSpace) }) })),
    ...when(links.redirected.length, () => ({ text: t('moveKeepsLinks', { count: links.redirected.length }), pages: links.redirected })),
    ...when(links.rewritten.length, () => ({ text: t('moveRewritesLinks', { count: links.rewritten.length }), pages: links.rewritten })),
    { text: t(links.redirects ? 'moveKeepsRedirects' : 'moveLeavesNoRedirects') },
  ]
}
