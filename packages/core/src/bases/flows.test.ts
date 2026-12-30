import { describe, expect, test } from 'bun:test'
import {
  type BaseProperty,
  type Result,
  askedFields,
  canAsk,
  parseAutomation,
  parseForm,
  parseViewConfig,
  readForm,
  readViewConfig,
  triggers,
} from '../index.ts'

const property = (id: string, type: BaseProperty['type'], config: BaseProperty['config'] = {}): BaseProperty => ({ id, name: id, type, config })
const options = [{ id: 'a', name: 'A', color: 'red' as const }, { id: 'b', name: 'B', color: 'gray' as const }]
const properties = [
  property('notes', 'text'), property('flag', 'checkbox'), property('tags', 'multi_select', { options }), property('who', 'person'),
  property('files', 'file'), property('link', 'relation'), property('total', 'formula'),
]

const refusal = (result: Result<unknown, { message: string }>): string => (result.ok ? 'ok' : result.error.message)

describe('the settings of a form', () => {
  test('name only what can be asked, once each', () => {
    expect(['notes', 'flag', 'tags', 'files', 'who', 'link', 'total'].filter((id) => canAsk(properties.find((item) => item.id === id)!)))
      .toEqual(['notes', 'flag', 'tags', 'files'])
    expect(canAsk(property('files', 'file'), 'public')).toBe(false)
    for (const field of ['who', 'link', 'total', 'gone']) {
      expect(refusal(parseForm({ fields: [{ property: field }] }, properties))).toBe('The form names a property that it cannot ask for')
    }
    expect(refusal(parseForm({ fields: [{ property: 'notes' }, { property: 'notes' }] }, properties))).toBe('The form names a property that it cannot ask for')
    expect(refusal(parseForm({ fields: [], respondent: 'notes' }, properties))).toBe('The form names a property that it cannot ask for')
    expect(refusal(parseForm({ fields: Array(51).fill({ property: 'notes' }) }, properties))).toBe('A form has at most 50 fields')
    expect(refusal(parseForm('form', properties))).toBe('The settings of the view are malformed')
  })

  test('ask for the title first unless it has a place of its own, and keep only what they know', () => {
    const parsed = parseForm({
      title: '  Ask us  ', description: '', fields: [{ property: 'notes', label: ' What? ', required: true, extra: 1 }], respondent: 'who', ownerId: 'x',
    }, properties)
    expect(parsed).toEqual({ ok: true, value: { title: 'Ask us', fields: [{ property: 'notes', label: 'What?', required: true }], respondent: 'who' } })
    expect(askedFields(parsed.ok ? parsed.value : { fields: [] }).map((field) => field.property)).toEqual(['title', 'notes'])
    expect(askedFields({ fields: [{ property: 'notes' }, { property: 'title' }] }).map((field) => field.property)).toEqual(['notes', 'title'])
  })

  test('leave out what is gone when they are read, and are part of the view', () => {
    expect(readForm({ fields: [{ property: 'gone' }, { property: 'flag' }, { property: 'flag' }], respondent: 'gone' }, properties)).toEqual({ fields: [{ property: 'flag' }] })
    const view = parseViewConfig({ form: { fields: [{ property: 'notes' }] } }, properties)
    expect(view).toEqual({ ok: true, value: { form: { fields: [{ property: 'notes' }] } } })
    expect(readViewConfig({ form: { fields: [{ property: 'gone' }] } }, properties)).toEqual({ form: { fields: [] } })
  })
})

describe('the settings of an automation', () => {
  const action = { type: 'set', property: 'notes', value: 'x' }
  const parse = (trigger: unknown, actions: unknown = [action]) => parseAutomation({ trigger, actions }, properties)

  test('watch what a row holds', () => {
    expect(parse({ type: 'row_added', property: 'notes' })).toMatchObject({ ok: true, value: { trigger: { type: 'row_added' } } })
    for (const trigger of [{ type: 'row_removed' }, { type: 'row_changed', property: 'total' }, { type: 'row_changed', property: 'who', value: 'me' }, null]) {
      expect(refusal(parse(trigger))).toBe('The automation watches something that it cannot watch')
    }
    expect(refusal(parse({ type: 'row_changed', property: 'flag', value: 'yes' }))).toBe('The automation watches something that it cannot watch')
  })

  test('take one to ten actions, of which one may tell the webhooks, and no address of its own', () => {
    const added = { type: 'row_added' }
    expect(parse(added, [{ type: 'webhook', url: 'http://10.0.0.1/', secret: 's' }])).toEqual({ ok: true, value: { trigger: added, actions: [{ type: 'webhook' }] } } as never)
    for (const actions of [[], [{ type: 'webhook' }, { type: 'webhook' }], Array(11).fill(action), 'all']) {
      expect(refusal(parse(added, actions))).toBe('An automation has 1 to 10 actions')
    }
    expect(refusal(parse(added, [{ type: 'fetch', url: 'http://10.0.0.1/' }]))).toBe('The settings of the automation are malformed')
  })

  test('are set off by the change that they wait for', () => {
    const trigger = (input: unknown) => {
      const parsed = parse(input)
      if (!parsed.ok) throw new Error(parsed.error.message)
      return parsed.value.trigger
    }
    const unchecked = trigger({ type: 'row_changed', property: 'flag', value: false })
    expect([triggers(unchecked, 'changed', { flag: null }), triggers(unchecked, 'changed', { flag: true }), triggers(unchecked, 'changed', { notes: 'x' })]).toEqual([true, false, false])
    const tagged = trigger({ type: 'row_changed', property: 'tags', value: 'b' })
    expect([triggers(tagged, 'changed', { tags: ['a', 'b'] }), triggers(tagged, 'changed', { tags: ['a'] }), triggers(tagged, 'added', { tags: ['b'] })]).toEqual([true, false, false])
    const any = trigger({ type: 'row_changed', property: 'notes' })
    expect([triggers(any, 'changed', { notes: null }), triggers({ type: 'row_added' }, 'added', {}), triggers({ type: 'row_added' }, 'changed', {})]).toEqual([true, true, false])
  })
})
