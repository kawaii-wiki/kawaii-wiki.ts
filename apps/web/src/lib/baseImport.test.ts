import { beforeEach, describe, expect, test, vi } from 'vitest'
import { parseCsv } from '@kawaii-wiki/core'
import { Api, ApiClientError, type BaseDetail, type CsvImportAnswer } from './api'
import { type ImportPlan, detectEncoding, decode, guessTargets, newNames, runImport } from './baseImport'

const importCsv = vi.fn()
const addProperty = vi.fn()
const updateProperty = vi.fn()

const base = {
  id: 'b1', schemaVersion: 1, properties: [
    { id: 'p', name: 'Price', type: 'number', config: {} },
    { id: 's', name: 'Kind', type: 'select', config: { options: [{ id: 'o1', name: 'Old', color: 'gray' }] } },
  ],
} as unknown as BaseDetail
const format = { dateOrder: 'ymd', decimal: '.', timeZone: 'UTC' } as const
const table = (text: string) => {
  const parsed = parseCsv(text)
  if (!parsed.ok) throw new Error(parsed.error.message)
  return parsed.value
}
const answer = (rows: number): CsvImportAnswer => ({ created: rows, skipped: 0, problems: [], problemCount: 0, newOptions: [] })
const on = { changed: () => {}, progress: () => {}, stopped: () => false }

beforeEach(() => {
  vi.useRealTimers()
  importCsv.mockReset()
  addProperty.mockReset()
  updateProperty.mockReset()
  Object.assign(Api.bases, { importCsv, addProperty, updateProperty })
})

describe('a CSV file in the browser', () => {
  test('is read as UTF-8 when it is, and as Shift_JIS otherwise', () => {
    expect(detectEncoding(new TextEncoder().encode('題名'))).toBe('utf-8')
    expect(detectEncoding(new Uint8Array([0x91, 0xe8, 0x96, 0xbc]))).toBe('shift_jis')
    expect(decode(new Uint8Array([0x91, 0xe8, 0x96, 0xbc]), 'shift_jis')).toBe('題名')
    expect(detectEncoding(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('utf-16le')
  })

  test('has its columns matched to the Base, and the rest made new', () => {
    const file = table('価格メモ,Name,price,Empty,Due\nmemo one,First,1,,2026-01-02\nmemo two,Second,2,,2026-02-03')
    expect(guessTargets(file, base.properties, format)).toEqual(['new:text', 'title', 'property:p', '', 'new:date'])
    // Without a column that is called like a title, the first one that fits nothing else is used.
    expect(guessTargets(table('Price,What\n1,a'), base.properties, format)).toEqual(['property:p', 'title'])
  })

  test('gives new properties names that are not taken', () => {
    expect(newNames(['Price', 'Price', ''], ['new:text', 'new:text', 'new:number'], base.properties, (number) => `Column ${number}`))
      .toEqual(['Price 2', 'Price 3', 'Column 3'])
  })
})

describe('an import', () => {
  const plan = (rows: number): ImportPlan => ({
    table: { delimiter: ',', header: ['t'], rows: Array.from({ length: rows }, (_, index) => [`Row ${index}`]) },
    targets: ['title'], names: [null], format,
  })

  test('sends the rows in parts, each with its place in the file and the same name for the whole', async () => {
    importCsv.mockImplementation(async (_id, body) => answer(body.rows.length))
    const result = await runImport(base, plan(250), [[]], on)
    expect(result).toMatchObject({ done: 250, created: 250 })
    const bodies = importCsv.mock.calls.map(([, body]) => body)
    expect(bodies.map(({ firstRow, rows }) => [firstRow, rows.length])).toEqual([[1, 100], [101, 100], [201, 50]])
    expect(new Set(bodies.map(({ importId }) => importId)).size).toBe(1)
  })

  test('sends the same part again when its answer got lost, but not when it was refused', async () => {
    vi.useFakeTimers()
    importCsv.mockRejectedValueOnce(new ApiClientError('gone', undefined, 502)).mockImplementation(async (_id, body) => answer(body.rows.length))
    const running = runImport(base, plan(2), [[]], on)
    await vi.runAllTimersAsync()
    expect(await running).toMatchObject({ created: 2 })
    expect(importCsv.mock.calls[0]).toEqual(importCsv.mock.calls[1])

    importCsv.mockReset().mockRejectedValue(new ApiClientError('no', 'validation', 422))
    await expect(runImport(base, plan(2), [[]], on)).rejects.toThrow('no')
    expect(importCsv).toHaveBeenCalledOnce()
  })

  test('stops between two parts when asked', async () => {
    let stop = false
    importCsv.mockImplementation(async (_id, body) => { stop = true; return answer(body.rows.length) })
    expect(await runImport(base, plan(150), [[]], { ...on, stopped: () => stop })).toMatchObject({ done: 100 })
  })

  test('makes new properties and missing options before the rows', async () => {
    const extra = { id: 'n', name: 'Color', type: 'select', config: { options: [] } }
    addProperty.mockResolvedValue({ base: { ...base, schemaVersion: 2 }, property: extra })
    updateProperty.mockResolvedValue({ base: { ...base, schemaVersion: 3 } })
    importCsv.mockImplementation(async (_id, body) => answer(body.rows.length))
    await runImport(base, {
      table: { delimiter: ',', header: ['t', 'Color', 'Kind'], rows: [['a', 'Red', 'New']] },
      targets: ['title', 'new:select', 'property:s'], names: [null, 'Color', null], format,
    }, [[], ['Red'], ['New']], on)
    expect(addProperty).toHaveBeenCalledWith('b1', expect.objectContaining({ name: 'Color', expectedVersion: 1, config: { options: [expect.objectContaining({ name: 'Red' })] } }))
    expect(updateProperty).toHaveBeenCalledWith('b1', 's', expect.objectContaining({
      expectedVersion: 2, config: { options: [{ id: 'o1', name: 'Old', color: 'gray' }, expect.objectContaining({ name: 'New' })] },
    }))
    expect(importCsv.mock.calls[0]![1].columns).toEqual(['title', 'n', 's'])
  })
})
