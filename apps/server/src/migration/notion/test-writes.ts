/**
 * What the fake of `api.notion.com` does when it is written to, so that what
 * this wiki sends can be read back and imported again. Written from Notion's
 * description of its API; no real workspace was used.
 *
 * https://developers.notion.com/reference/create-database
 * https://developers.notion.com/reference/post-page
 */
type Item = Record<string, any>

export interface WritableSpace {
  pages: Item[]
  databases: Item[]
  sources: Array<Item & { id: string }>
  rows: Record<string, string[]>
  blocks: Record<string, Item[]>
}

export class Invalid extends Error {}

const uuid = (n: number): string => `${String(n).padStart(8, 'b')}-0000-4000-8000-${String(n).padStart(12, '0')}`
const TEXT_PIECE = 2_000

const need = (condition: unknown, message: string): void => {
  if (!condition) throw new Invalid(message)
}

const textItems = (items: unknown): Item[] => {
  need(Array.isArray(items) && items.length <= 100, 'rich text is an array of 100 elements at most')
  return (items as Item[]).map((item) => {
    const content = item.text?.content as string
    need(typeof content === 'string' && content.length <= TEXT_PIECE, 'text.content is 2000 characters at most')
    const link = item.text.link?.url ?? null
    return {
      type: 'text', text: { content, link: link ? { url: link } : null }, plain_text: content, href: link,
      annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' },
    }
  })
}

/** Markdown as blocks: enough of it for the text of a row page. */
export const blocksOfMarkdown = (markdown: string, nextId: () => string): Item[] => {
  const made: Item[] = []
  const add = (type: string, text: string, extra: Item = {}): void => void made.push({
    object: 'block', id: nextId(), type, has_children: false, [type]: { rich_text: textItems([{ text: { content: text } }]), ...extra },
  })
  let code: { language: string; lines: string[] } | null = null
  for (const line of markdown.split('\n')) {
    if (code) {
      if (line.startsWith('```')) {
        add('code', code.lines.join('\n'), { language: code.language || 'plain text', caption: [] })
        code = null
      } else code.lines.push(line)
      continue
    }
    const heading = /^(#{1,3}) (.*)$/.exec(line)
    const todo = /^- \[([ x])\] (.*)$/.exec(line)
    if (line.startsWith('```')) code = { language: line.slice(3).trim(), lines: [] }
    else if (heading) add(`heading_${heading[1]!.length}`, heading[2]!, { is_toggleable: false })
    else if (todo) add('to_do', todo[2]!, { checked: todo[1] === 'x' })
    else if (line.startsWith('- ')) add('bulleted_list_item', line.slice(2))
    else if (/^\d+\. /.test(line)) add('numbered_list_item', line.replace(/^\d+\. /, ''))
    else if (line.startsWith('> ')) add('quote', line.slice(2))
    else if (line.trim()) add('paragraph', line)
  }
  return made
}

export interface FakeWrites {
  createDatabase(body: Item): Item
  updateSource(sourceId: string, body: Item): Item | null
  createPage(body: Item): Item
  updatePage(pageId: string, body: Item): Item | null
}

export const writesOf = (space: WritableSpace): FakeWrites => {
  let made = space.pages.length + space.databases.length * 1_000
  const nextId = (): string => uuid((made += 1) + 5_000)
  const now = '2026-12-01T00:00:00.000Z'
  const by = { object: 'user', id: uuid(1) }

  const optionsOf = (options: Item[]): Item[] => options.map((option) => {
    need(typeof option.name === 'string' && !option.name.includes(','), 'an option has a name without commas')
    return { id: `o-${(made += 1)}`, name: option.name, color: option.color ?? 'default' }
  })

  const propertyOf = (name: string, config: Item): Item => {
    const [type] = Object.keys(config)
    need(type, `the property ${name} has no type`)
    const id = type === 'title' ? 'title' : `p%3A${(made += 1)}`
    const data = config[type!]
    if (type === 'select' || type === 'multi_select') return { id, name, type, [type]: { options: optionsOf(data.options ?? []) } }
    if (type === 'status') {
      const options = optionsOf(data.options ?? [])
      const groups = ['To-do', 'In progress', 'Complete'].map((group) => ({
        name: group,
        option_ids: options.filter((_, index) => (data.options[index].group ?? 'To-do') === group).map((option) => option.id),
      }))
      return { id, name, type, status: { options, groups } }
    }
    if (type === 'relation') {
      need(space.sources.some((source) => source.id.replaceAll('-', '') === String(data.data_source_id).replaceAll('-', '')), 'the data source of a relation is there')
    }
    return { id, name, type, [type!]: data }
  }

  const sourceWith = (id: string) => space.sources.find((source) => source.id.replaceAll('-', '') === id.replaceAll('-', ''))
  const emptyOf = (type: string): unknown =>
    type === 'title' || type === 'rich_text' || type === 'multi_select' || type === 'people' || type === 'relation' || type === 'files'
      ? []
      : type === 'checkbox' ? false : null

  /** A value as Notion gives it back. */
  const valueOf = (property: Item, value: Item): unknown => {
    const type = property.type as string
    need(type in value, `${property.name} is expected to be ${type}`)
    const data = value[type]
    const option = (wanted: Item): Item => {
      const known = property[type].options.find((item: Item) => item.name === wanted.name)
      if (known) return known
      need(type !== 'status', `there is no status ${wanted.name}`)
      const [added] = optionsOf([wanted])
      property[type].options.push(added)
      return added!
    }
    switch (type) {
      case 'title':
      case 'rich_text': return textItems(data)
      case 'number': need(typeof data === 'number', 'a number'); return data
      case 'checkbox': need(typeof data === 'boolean', 'a boolean'); return data
      case 'select':
      case 'status': return option(data)
      case 'multi_select': need(data.length <= 100, '100 options at most'); return data.map(option)
      case 'date': need(typeof data.start === 'string', 'a start'); return { start: data.start, end: data.end ?? null, time_zone: data.time_zone ?? null }
      case 'people': return data.map((person: Item) => ({ object: 'user', id: person.id }))
      case 'relation': need(data.length <= 100, '100 related pages at most'); return data.map((page: Item) => ({ id: page.id }))
      case 'url':
      case 'email':
      case 'phone_number': need(typeof data === 'string' && data.length <= (type === 'url' ? 2_000 : 200), 'too long'); return data
      default: throw new Invalid(`${type} cannot be written`)
    }
  }

  const write = (schema: Item, properties: Item, values: Item): void => {
    for (const [name, value] of Object.entries(values)) {
      const property = schema[name] as Item | undefined
      need(property, `${name} is not a property that exists`)
      properties[name] = { id: property!.id, type: property!.type, [property!.type]: valueOf(property!, value as Item), ...(property!.type === 'relation' ? { has_more: false } : {}) }
    }
  }

  return {
    createDatabase(body) {
      const pageId = String(body.parent.page_id)
      const holder = space.pages.find((page) => page.id.replaceAll('-', '') === pageId.replaceAll('-', ''))
      need(holder, 'the parent page is there')
      const id = nextId()
      const sourceId = nextId()
      const title = textItems(body.title ?? [])
      const name = title.map((item) => item.plain_text).join('')
      const parent = { type: 'page_id', page_id: holder!.id }
      const properties = Object.fromEntries(Object.entries(body.initial_data_source.properties as Item)
        .map(([key, config]) => [key, propertyOf(key, config as Item)]))
      need(Object.values(properties).filter((property) => property.type === 'title').length === 1, 'one title')
      const database = {
        object: 'database', id, parent, in_trash: false, title, description: textItems(body.description ?? []),
        url: `https://www.notion.so/${id.replaceAll('-', '')}`, created_time: now, last_edited_time: now, created_by: by, last_edited_by: by,
        data_sources: [{ id: sourceId, name }],
      }
      space.databases.push(database)
      space.sources.push({
        object: 'data_source', id: sourceId, parent: { type: 'database_id', database_id: id }, database_parent: parent,
        title, created_time: now, properties,
      })
      space.rows[sourceId] = []
      space.blocks[id] = []
      ;(space.blocks[holder!.id] ??= []).push({ object: 'block', id, type: 'child_database', has_children: false, child_database: { title: name } })
      return database
    },

    updateSource(sourceId, body) {
      const source = sourceWith(sourceId)
      if (!source) return null
      for (const [name, config] of Object.entries(body.properties as Item)) {
        need(!source.properties[name], `${name} is there already`)
        source.properties[name] = propertyOf(name, config as Item)
      }
      return source
    },

    createPage(body) {
      const source = sourceWith(String(body.parent.data_source_id))
      need(source, 'the data source is there')
      need(body.markdown === undefined || body.markdown_version === 'v2', 'markdown_version v2')
      const properties: Item = Object.fromEntries(Object.entries(source!.properties as Item)
        .map(([name, property]) => [name, { id: property.id, type: property.type, [property.type]: emptyOf(property.type), ...(property.type === 'relation' ? { has_more: false } : {}) }]))
      write(source!.properties, properties, body.properties)
      const id = nextId()
      const page = {
        object: 'page', id, parent: { type: 'data_source_id', data_source_id: source!.id, database_id: source!.parent.database_id },
        url: `https://www.notion.so/${id.replaceAll('-', '')}`, created_time: now, last_edited_time: now, created_by: by, last_edited_by: by,
        in_trash: false, is_archived: false, icon: null, cover: null, properties,
      }
      space.blocks[id] = body.markdown ? blocksOfMarkdown(body.markdown, nextId) : []
      space.pages.push(page)
      space.rows[source!.id]!.push(id)
      return page
    },

    updatePage(pageId, body) {
      const page = space.pages.find((item) => item.id.replaceAll('-', '') === pageId.replaceAll('-', ''))
      const source = page && sourceWith(page.parent.data_source_id)
      if (!page || !source) return null
      write(source.properties, page.properties, body.properties)
      return page
    },
  }
}
