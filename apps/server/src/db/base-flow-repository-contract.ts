/** What every driver must do for forms and automations of Bases. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { BaseAutomationRecord, BaseAutomationRunRecord, BaseFlowRepository, BaseFormRecord } from '../repositories/base-flows.ts'

const form: BaseFormRecord = {
  viewId: 'view', baseId: 'base', token: 'Token', audience: 'public', ownerId: 'ana', approved: 'hash',
  submissions: 0, maxSubmissions: 2, createdAt: 1, updatedAt: 1,
}
const automation: BaseAutomationRecord = {
  id: 'first', baseId: 'base', name: '魚'.repeat(200), enabled: true, config: JSON.stringify('魚'.repeat(30_000)), ownerId: 'ana', createdAt: 1, updatedAt: 1,
}
const run = (id: string, more: Partial<BaseAutomationRunRecord> = {}): BaseAutomationRunRecord => ({
  id, automationId: 'first', baseId: 'base', rowId: 'carp', actorId: null, originId: 'origin', chain: '[]', status: 'pending',
  attempts: 0, done: 0, nextAttemptAt: 10, errorKind: null, error: null, createdAt: 1, updatedAt: 1, ...more,
})

export const checkBaseFlowRepository = async (flows: BaseFlowRepository): Promise<void> => {
  await flows.saveForm(form)
  expect(await flows.findForm('view')).toEqual(form)
  // Addresses differ by the case of their letters.
  expect(await flows.findFormByToken('Token')).toEqual(form)
  expect(await flows.findFormByToken('token')).toBeUndefined()
  // Two who ask at once do not both get the last answer.
  expect((await Promise.all([flows.takeAnswer('view'), flows.takeAnswer('view'), flows.takeAnswer('view')])).filter(Boolean)).toHaveLength(2)
  expect((await flows.findForm('view'))?.submissions).toBe(2)
  await flows.saveForm({ ...form, submissions: 2, maxSubmissions: 3, updatedAt: 2 })
  expect(await flows.takeAnswer('view')).toBe(true)
  expect(await flows.takeAnswer('gone')).toBe(false)
  // One that made no row is given back, and never more than were taken.
  await flows.returnAnswer('view')
  expect((await flows.findForm('view'))?.submissions).toBe(2)
  for (let times = 0; times < 3; times += 1) await flows.returnAnswer('view')
  expect((await flows.findForm('view'))?.submissions).toBe(0)
  await flows.saveForm({ ...form, approved: 'digest '.repeat(20_000) })
  expect((await flows.findForm('view'))?.approved).toHaveLength(140_000)
  await flows.removeForm('view')
  expect(await flows.findForm('view')).toBeUndefined()

  await flows.saveAutomation(automation)
  await flows.saveAutomation({ ...automation, id: 'second', name: 'Second', createdAt: 2 })
  await flows.saveAutomation({ ...automation, enabled: false, updatedAt: 3 })
  expect(await flows.findAutomation('first')).toEqual({ ...automation, enabled: false, updatedAt: 3 })
  expect((await flows.listAutomations('base')).map(({ id }) => id)).toEqual(['first', 'second'])
  expect(await flows.listAutomations('other')).toEqual([])

  expect(await flows.addRun(run('a'))).toBe(true)
  // The same run is noted once.
  expect(await flows.addRun(run('a', { rowId: 'eel' }))).toBe(false)
  expect(await flows.addRun(run('b', { createdAt: 2, nextAttemptAt: 20 }))).toBe(true)
  expect(await flows.addRun(run('c', { createdAt: 3, status: 'skipped', nextAttemptAt: null, errorKind: 'loop', originId: 'other' }))).toBe(true)
  expect((await flows.findRun('a'))?.rowId).toBe('carp')
  expect(await flows.countRunsOfOrigin('origin')).toBe(2)
  expect((await flows.listRuns('base', 2)).map(({ id }) => id)).toEqual(['c', 'b'])
  expect((await flows.listDueRuns(15, 10)).map(({ id }) => id)).toEqual(['a'])
  expect((await flows.listDueRuns(25, 10)).map(({ id }) => id)).toEqual(['a', 'b'])
  expect([await flows.claimRun('a', 15, 100), await flows.claimRun('a', 15, 100), await flows.claimRun('c', 15, 100)]).toEqual([true, false, false])
  await flows.updateRun('a', { status: 'failed', attempts: 3, done: 1, nextAttemptAt: null, errorKind: 'internal', error: '壊れた', updatedAt: 5 })
  expect(await flows.findRun('a')).toEqual(run('a', { status: 'failed', attempts: 3, done: 1, nextAttemptAt: null, errorKind: 'internal', error: '壊れた', updatedAt: 5 }))

  // Only what ended is forgotten.
  await flows.pruneRuns(4)
  expect((await flows.listRuns('base', 10)).map(({ id }) => id)).toEqual(['b', 'a'])
  await flows.removeAutomation('first')
  expect(await flows.findAutomation('first')).toBeUndefined()
  expect(await flows.listRuns('base', 10)).toEqual([])
}
