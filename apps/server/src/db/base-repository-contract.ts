/** What every driver must do for Bases. Called from each driver's own test file. */
import { expect } from 'bun:test'
import type { BaseFlowRepository } from '../repositories/base-flows.ts'
import { type BaseCell, type BaseLink, type BasePropertyRecord, type BaseRecord, type BaseRepository, type BaseRowWrite, type BaseViewRecord, BaseChangedError } from '../repositories/bases.ts'
import type { PageRecord, PageRevisionRecord, PageWriteRepository } from '../repositories/pages.ts'

const pageOf = (id: string, path: string): PageRecord => ({
  id, path, title: `Title of ${id}`, description: '', content: 'text', icon: '', coverUrl: '', coverPosition: '',
  renderedHtml: '<p>text</p>', toc: '[]', contentType: 'markdown', lifecycle: 'active', labels: '[]', status: 'verified',
  ownerId: null, reviewAt: null, publishAt: null, navOrder: null, pinned: false, spaceKey: 'main', locale: 'und',
  authorId: 'ana', createdAt: 1, updatedAt: 1,
})
const revisionOf = (page: PageRecord): PageRevisionRecord => ({
  id: `revision-${page.id}`, pageId: page.id, path: page.path, title: page.title, description: '', content: page.content,
  authorId: 'ana', action: 'created', createdAt: 1,
})
const base: BaseRecord = {
  id: 'base', pageId: 'home', name: 'Fish', description: '', kind: 'page', lifecycle: 'active', schemaVersion: 1,
  createdBy: 'ana', createdAt: 1, updatedAt: 1,
}
const property = (id: string, position: string, more: Partial<BasePropertyRecord> = {}): BasePropertyRecord =>
  ({ id, baseId: 'base', name: id, type: 'text', config: '{}', position, createdAt: 1, updatedAt: 1, ...more })
const view: BaseViewRecord = {
  id: 'view', baseId: 'base', pageId: null, name: 'All', type: 'table', config: '{}', position: 'a', version: 1,
  createdBy: 'ana', createdAt: 1, updatedAt: 1,
}
const cell = (rowId: string, propertyId: string, value: string): BaseCell => ({ rowId, propertyId, value })
const rowWrite = (pageId: string, position: string, cells: readonly BaseCell[] = []): BaseRowWrite =>
  ({ row: { pageId, baseId: 'base', position, version: 1, updatedBy: 'ana', updatedAt: 1 }, cells, schemaVersion: 1 })
const current = { id: 'base', schemaVersion: 1 }
const sorted = (cells: readonly BaseCell[]): string[] => cells.map(({ rowId, propertyId, value }) => `${rowId} ${propertyId} ${value}`).sort()

export const checkBaseRepository = async (bases: BaseRepository, pages: PageWriteRepository, flows: BaseFlowRepository): Promise<void> => {
  const addPage = async (id: string, asRow?: BaseRowWrite): Promise<void> => {
    const page = pageOf(id, `fish/${id}`)
    await pages.create(page, revisionOf(page), asRow)
  }
  await addPage('home')
  await bases.create(base, [property('water', 'b'), property('size', 'a', { type: 'number' })], [view])
  expect(await bases.find('base')).toEqual(base)
  expect(await bases.find('other')).toBeUndefined()
  expect((await bases.listProperties('base')).map(({ id }) => id)).toEqual(['size', 'water'])
  expect(await bases.listViews('base')).toEqual([view])

  // A page and its row appear together or not at all.
  const large = JSON.stringify('魚'.repeat(30_000))
  await addPage('carp', rowWrite('carp', 'i', [cell('carp', 'water', large), cell('carp', 'size', '40')]))
  await addPage('eel', rowWrite('eel', 'c', [cell('eel', 'size', '70')]))
  await addPage('koi')
  await bases.addRows([rowWrite('koi', 'i')])
  expect(pages.create(pageOf('twin', 'fish/twin'), revisionOf(pageOf('twin', 'fish/twin')), rowWrite('carp', 'z'))).rejects.toThrow()
  expect(await pages.findById('twin')).toBeUndefined()

  // Rows come in one order without gaps or repeats, even where two have the same position.
  const first = await bases.listRows('base', null, 2)
  expect(first.map(({ id }) => id)).toEqual(['eel', 'carp'])
  expect((await bases.listRows('base', first[1]!, 2)).map(({ id }) => id)).toEqual(['koi'])
  expect(first[1]).toMatchObject({ baseId: 'base', path: 'fish/carp', title: 'Title of carp', status: 'verified', lifecycle: 'active', authorId: 'ana', version: 1 })
  expect((await bases.findRows(['koi', 'gone', 'eel'])).map(({ id }) => id).sort()).toEqual(['eel', 'koi'])
  expect(await bases.lastPosition('base')).toBe('i')
  expect(await bases.lastPosition('other')).toBeNull()
  // The row in front of another, also where both have the same position.
  expect(await bases.previousRow('base', { position: 'i', id: 'koi' }, 'none')).toEqual({ position: 'i', id: 'carp' })
  expect(await bases.previousRow('base', { position: 'i', id: 'koi' }, 'carp')).toEqual({ position: 'c', id: 'eel' })
  expect(await bases.previousRow('base', { position: 'c', id: 'eel' }, 'none')).toBeNull()
  expect(sorted(await bases.cellsOfRows(['carp', 'koi']))).toEqual(['carp size 40', `carp water ${large}`])
  expect(sorted(await bases.cellsOfProperties(['size']))).toEqual(['carp size 40', 'eel size 70'])
  expect(await bases.cellsOfProperties([])).toEqual([])
  expect(await bases.cellsOfRows([])).toEqual([])

  // Of two people who change the same version of a row, one is told to look again.
  const change = (expectedVersion: number | undefined, value: string | null) =>
    bases.changeRow({ rowId: 'eel', base: current, expectedVersion, now: 5, updatedBy: 'ben', cells: [{ propertyId: 'size', value }] })
  expect((await Promise.all([change(1, '71'), change(1, '72')])).sort()).toEqual([2, null])
  expect(await change(1, '73')).toBeNull()
  expect(await change(undefined, null)).toBe(3)
  expect(await bases.cellsOfRows(['eel'])).toEqual([])
  expect(await bases.changeRow({ rowId: 'eel', base: current, now: 6, updatedBy: 'ben', position: 'x' })).toBe(4)
  expect(await bases.changeRow({ rowId: 'gone', base: current, now: 6, updatedBy: 'ben' })).toBeNull()
  expect((await bases.listRows('base', null, 9)).map(({ id }) => id)).toEqual(['carp', 'koi', 'eel'])
  await bases.setPositions([{ id: 'eel', position: 'a' }])
  expect((await bases.findRows(['eel']))[0]).toMatchObject({ position: 'a', version: 4, updatedBy: 'ben', updatedAt: 6 })

  // Editing the text of a row counts as editing the row, but does not disturb who edits its cells.
  await pages.writeExisting({ pageId: 'eel', changes: { content: 'new', updatedAt: 9 }, revision: null, editorId: 'cho' })
  expect((await bases.findRows(['eel']))[0]).toMatchObject({ version: 4, updatedBy: 'cho', updatedAt: 9, pageUpdatedAt: 9 })

  // The properties change as a whole, and only for whoever saw the current ones.
  const converted = { ...property('size', 'a', { type: 'text', name: 'Length' }), updatedAt: 7 }
  // Cells that changed since they were read are not overwritten with what they said before.
  expect(await bases.changeSchema({
    baseId: 'base', expectedVersion: 1, now: 7, put: [converted], refill: { propertyId: 'size', from: [cell('carp', 'size', '39')], cells: [] },
  })).toBe(false)
  expect(await bases.find('base')).toMatchObject({ schemaVersion: 1 })
  const from = await bases.cellsOfProperties(['size'])
  const schema = await Promise.all([1, 1].map((expectedVersion) => bases.changeSchema({
    baseId: 'base', expectedVersion, now: 7, put: [converted, property('note', 'c')], remove: ['water'],
    refill: { propertyId: 'size', from, cells: [cell('carp', 'size', '"40"')] },
  })))
  expect(schema.sort()).toEqual([false, true])
  expect(await bases.listProperties('base')).toEqual([converted, property('note', 'c')])
  expect(sorted(await bases.cellsOfProperties(['size', 'water']))).toEqual(['carp size "40"'])
  expect(await bases.find('base')).toMatchObject({ schemaVersion: 2, updatedAt: 7 })
  // Nothing of a change stays when a part of it fails.
  expect(bases.changeSchema({ baseId: 'base', expectedVersion: 2, now: 8, put: [property('extra', 'd'), property('extra', 'e')] })).rejects.toThrow()
  expect(await bases.find('base')).toMatchObject({ schemaVersion: 2 })

  expect(await bases.updateView('view', 1, { name: 'Every fish', config: '{"a":1}', updatedAt: 8 })).toBe(true)
  expect(await bases.updateView('view', 1, { name: 'Late' })).toBe(false)
  expect(await bases.findView('view')).toEqual({ ...view, name: 'Every fish', config: '{"a":1}', version: 2, updatedAt: 8 })
  await bases.createView({ ...view, id: 'embedded', pageId: 'koi' })
  await bases.createView({ ...view, id: 'spare' })
  expect(await bases.removeView('spare')).toBe(true)
  // The last of the Base's own views stays; the one in a text does not count.
  expect(await bases.removeView('view')).toBe(false)
  // What was checked against earlier properties is not written.
  expect(await bases.changeRow({ rowId: 'koi', base: current, now: 9, updatedBy: null })).toBeNull()
  await addPage('late')
  expect(await bases.addRows([rowWrite('late', 'k')])).toBe(false)
  const lateRow = pageOf('later', 'fish/later')
  expect(pages.create(lateRow, revisionOf(lateRow), rowWrite('later', 'k'))).rejects.toBeInstanceOf(BaseChangedError)
  expect(await pages.findById('later')).toBeUndefined()
  expect((await bases.listRowPaths(['base'])).sort()).toEqual(['fish/carp', 'fish/eel', 'fish/koi'])

  // Settings and templates are written over by their ids.
  expect(await bases.findSettings('base')).toBeUndefined()
  await bases.saveSettings({ baseId: 'base', locked: true, defaultTemplate: null })
  await bases.saveSettings({ baseId: 'base', locked: false, defaultTemplate: 'weekly' })
  expect(await bases.findSettings('base')).toEqual({ baseId: 'base', locked: false, defaultTemplate: 'weekly' })
  // The layout of the pages of rows: written over, and taken away.
  expect(await bases.findRowLayout('base')).toBeUndefined()
  await bases.saveRowLayout('base', '[{"property":"a","hidden":true}]')
  // As long as the layout of a Base with the most properties that one can have.
  const longest = JSON.stringify(Array.from({ length: 200 }, (_, index) => ({ property: `0199aaaa-bbbb-7ccc-8ddd-${String(index).padStart(12, '0')}`, hidden: true })))
  await bases.saveRowLayout('base', longest)
  expect(await bases.findRowLayout('base')).toBe(longest)
  await bases.saveRowLayout('base', null)
  expect(await bases.findRowLayout('base')).toBeUndefined()
  await bases.saveRowLayout('right', '[]')

  const template = { id: 'weekly', baseId: 'base', name: 'Weekly', title: '', content: large, cells: '{}', position: 'b', createdAt: 1, updatedAt: 1 }
  await bases.saveTemplate(template)
  await bases.saveTemplate({ ...template, id: 'daily', position: 'a' })
  await bases.saveTemplate({ ...template, name: 'Every week', updatedAt: 2 })
  expect((await bases.listTemplates('base')).map(({ id, name }) => `${id} ${name}`)).toEqual(['daily Weekly', 'weekly Every week'])
  expect((await bases.listTemplates('base'))[1]).toEqual({ ...template, name: 'Every week', updatedAt: 2 })
  await bases.removeTemplate('daily')
  expect((await bases.listTemplates('base')).map(({ id }) => id)).toEqual(['weekly'])

  // Deleting a page for good takes its row and the views in its text along. A page in the trash keeps them.
  await bases.changeRow({ rowId: 'koi', base: { id: 'base', schemaVersion: 2 }, now: 9, updatedBy: null, cells: [{ propertyId: 'note', value: '"calm"' }] })
  await pages.purge('koi', 'fish/koi')
  expect(await bases.findRows(['koi'])).toEqual([])
  expect(await bases.cellsOfRows(['koi'])).toEqual([])
  expect((await bases.listViews('base')).map(({ id }) => id)).toEqual(['view'])
  await bases.removeRow('eel')
  expect(await pages.findById('eel')).toBeDefined()
  expect((await bases.listRows('base', null, 9)).map(({ id }) => id)).toEqual(['carp'])

  // A move can end the row together with its values. The page stays.
  expect(await bases.addRows([{ ...rowWrite('late', 'k', [cell('late', 'note', '"soon"')]), schemaVersion: 2 }])).toBe(true)
  const late = { ...pageOf('late', 'pond/late'), updatedAt: 9 }
  await pages.move({
    pages: [{ pageId: 'late', oldPath: 'fish/late', newPath: late.path, spaceKey: 'pond', updatedAt: 9, revision: { ...revisionOf(late), id: 'revision-moved', action: 'moved' } }],
    rewrittenPages: [], leaveRedirects: false, endedRows: ['late'],
    root: { from: 'fish/late', to: late.path },
  })
  expect(await bases.findRows(['late'])).toEqual([])
  expect(await bases.cellsOfRows(['late'])).toEqual([])
  expect(await pages.findById('late')).toMatchObject({ path: 'pond/late' })

  // Without its page a Base has no place. The pages of its rows stay.
  await bases.update('base', { name: 'Fishes', lifecycle: 'archived', updatedAt: 10 })
  expect(await bases.list()).toEqual([{ ...base, name: 'Fishes', lifecycle: 'archived', schemaVersion: 2, updatedAt: 10 }])
  await pages.purge('home', 'fish/home')
  expect(await bases.list()).toEqual([])
  expect(await bases.listProperties('base')).toEqual([])
  expect(await bases.listViews('base')).toEqual([])
  expect(await bases.listTemplates('base')).toEqual([])
  expect(await bases.findSettings('base')).toBeUndefined()
  expect(await bases.cellsOfRows(['carp'])).toEqual([])
  expect(await pages.findById('carp')).toBeDefined()

  await checkLinks(bases, pages, flows)
}

const link = (propertyId: string, rowId: string, targetId: string): BaseLink => ({ propertyId, rowId, targetId })
const linksOf = (links: readonly BaseLink[]): string[] => links.map(({ propertyId, rowId, targetId }) => `${propertyId} ${rowId} ${targetId}`).sort()

/** The links of relations: made with rows, turned round or taken away with their properties and rows. */
const checkLinks = async (bases: BaseRepository, pages: PageWriteRepository, flows: BaseFlowRepository): Promise<void> => {
  const addPage = async (id: string, asRow?: BaseRowWrite): Promise<void> => {
    const page = pageOf(id, `linked/${id}`)
    await pages.create(page, revisionOf(page), asRow)
  }
  const make = async (id: string, relation: string): Promise<void> => {
    await addPage(`${id}-home`)
    await bases.create({ ...base, id, pageId: `${id}-home` }, [property(relation, 'a', { baseId: id, type: 'relation' })], [{ ...view, id: `${id}-view`, baseId: id }])
  }
  const write = (pageId: string, baseId: string, links: readonly BaseLink[] = []): BaseRowWrite =>
    ({ row: { pageId, baseId, position: pageId, version: 1, updatedBy: 'ana', updatedAt: 1 }, cells: [], schemaVersion: 1, links })
  await make('left', 'likes')
  await make('right', 'liked')
  await addPage('x', write('x', 'right'))
  await addPage('y', write('y', 'right'))
  await addPage('a', write('a', 'left', [link('likes', 'a', 'x')]))
  await addPage('b', write('b', 'left'))
  const all = async (): Promise<string[]> => linksOf(await bases.listLinks(['likes', 'liked']))
  expect(await all()).toEqual(['likes a x'])
  expect((await bases.listPropertiesOfType('relation')).map(({ id }) => id).sort()).toEqual(['liked', 'likes'])

  // A link is made once, and only between rows that are still there.
  const change = (add: readonly BaseLink[], remove: readonly BaseLink[] = []) =>
    bases.changeRow({ rowId: 'b', base: { id: 'left', schemaVersion: 1 }, now: 2, updatedBy: 'ana', links: { add, remove } })
  expect(await change([link('likes', 'b', 'x'), link('likes', 'b', 'y'), link('likes', 'b', 'nothing')])).toBe(2)
  expect(await change([link('likes', 'b', 'x')])).toBe(3)
  expect(linksOf(await bases.listLinks(['likes'], ['b']))).toEqual(['likes b x', 'likes b y'])
  expect(linksOf(await bases.listBackLinks(['likes'], ['x']))).toEqual(['likes a x', 'likes b x'])
  expect(await change([], [link('likes', 'b', 'y'), link('likes', 'b', 'nothing')])).toBe(4)
  expect(await all()).toEqual(['likes a x', 'likes b x'])
  expect(await bases.listLinks([])).toEqual([])
  expect(await bases.listBackLinks(['likes'], [])).toEqual([])

  // Written again, as from a backup, a Base keeps what other Bases link to.
  const settings = { baseId: 'right', locked: true, defaultTemplate: 'first' }
  const templates = [{ id: 'first', baseId: 'right', name: 'First', title: 'New', content: '', cells: '{}', position: 'a', createdAt: 1, updatedAt: 1 }]
  // Writing a Base again closes its forms: which ones are open is no part of a backup.
  await flows.saveForm({
    viewId: 'asked', baseId: 'right', token: 'asked', audience: 'public', ownerId: 'ana', approved: 'digest',
    submissions: 0, maxSubmissions: 1, createdAt: 1, updatedAt: 1,
  })
  await bases.replace((await bases.find('right'))!, await bases.listProperties('right'), await bases.listViews('right'), [write('x', 'right'), write('y', 'right')], { settings, templates, rowLayout: '[{"property":"liked","hidden":false}]' })
  expect(await flows.findForm('asked')).toBeUndefined()
  expect(await all()).toEqual(['likes a x', 'likes b x'])
  expect(await bases.findSettings('right')).toEqual(settings)
  expect(await bases.findRowLayout('right')).toBe('[{"property":"liked","hidden":false}]')
  expect(await bases.listTemplates('right')).toEqual(templates)

  // The property on the other side takes over, with every link turned round.
  const version = async (id: string): Promise<number> => (await bases.find(id))!.schemaVersion
  expect(await bases.changeSchema({
    baseId: 'left', expectedVersion: await version('left'), now: 3, remove: ['likes'], turn: { from: 'likes', to: 'liked' },
    related: [property('liked', 'a', { baseId: 'right', type: 'relation', config: '{"turned":true}', updatedAt: 3 })],
  })).toBe(true)
  expect(await all()).toEqual(['liked x a', 'liked x b'])
  expect((await bases.listProperties('right'))[0]).toMatchObject({ config: '{"turned":true}' })
  expect([await version('left'), await version('right')]).toEqual([2, 2])

  // A row that leaves takes its links along, whichever side stores them.
  await bases.removeRow('a')
  expect(await all()).toEqual(['liked x b'])
  await pages.purge('x', 'linked/x')
  expect(await all()).toEqual([])
  await bases.changeRow({ rowId: 'y', base: { id: 'right', schemaVersion: 2 }, now: 4, updatedBy: null, links: { add: [link('liked', 'y', 'b')], remove: [] } })
  expect(await all()).toEqual(['liked y b'])

  // Before a row goes into a cell that holds one, the cell is emptied. So are the cells that held a row
  // that only one cell may hold. A new row does the same.
  await addPage('c', { ...write('c', 'left'), schemaVersion: 2 })
  await bases.changeRow({
    rowId: 'y', base: { id: 'right', schemaVersion: 2 }, now: 5, updatedBy: null,
    links: { add: [link('liked', 'y', 'c')], remove: [], clear: [{ propertyId: 'liked', rowId: 'y' }] },
  })
  expect(await all()).toEqual(['liked y c'])
  await addPage('z', { ...write('z', 'right', [link('liked', 'z', 'c')]), schemaVersion: 2, clear: [{ propertyId: 'liked', targetId: 'c' }] })
  expect(await all()).toEqual(['liked z c'])
  // So does a Base that goes: what linked to its rows leads nowhere.
  await bases.remove('left')
  expect(await all()).toEqual([])
}
