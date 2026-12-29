// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { parse } from 'vue/compiler-sfc'
import { locales } from '.'

const sourceRoot = resolve(import.meta.dirname, '..')
const sources = readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })
  .filter((file) => ['.ts', '.vue'].includes(extname(file)) && !file.endsWith('.test.ts') && !file.startsWith('locales'))
  .map((file) => ({ file, text: readFileSync(join(sourceRoot, file), 'utf8') }))

type Message = string | Readonly<Record<string, string>>
const variants = (message: Message): string[] => (typeof message === 'string' ? [message] : Object.values(message))
const placeholders = (message: Message): string[] =>
  [...new Set(variants(message).flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)))].sort()
const catalogs = Object.entries(locales).map(([name, locale]) => ({ name, messages: locale.messages as Record<string, Message> }))
const [reference] = catalogs

/** Product names, formats and sample values that read the same in every language. */
const untranslated = new Set([
  'Powered by kawaii-wiki.ts', 'REST API', 'OpenAPI JSON', 'GraphQL', 'HEAD', 'MB', 'Atom', '.ics',
  'sqlite', 'libsql', 'postgres', 'mysql', 'fts5', 'elasticsearch', 'local',
  'home', 'journal', 'en', 'UTC', 'viewers', 'group-key', 'docs/folder', 'docs/private', 'default/path', 'old/path', 'target/path',
  '/assets/cover.jpg', '/assets/background.jpg', '/assets/logo.png', '/assets/favicon.png',
  'https://...', 'https://example.com/webhook', 'linear-gradient(...)', ':root { --radius: 0.75rem; }',
  'changes|true\nevents|true\ngraph|true\nredirects|true\ntemplates|true\nnew|true',
  '<script defer data-domain="wiki.example.com" src="https://plausible.io/js/script.js"></script>',
])
const visibleAttributes = new Set(['alt', 'aria-description', 'aria-label', 'data-tooltip', 'description', 'label', 'message', 'placeholder', 'title'])
const isProse = (text: string): boolean => /[A-Za-z]{2,}/.test(text) && !/^#[0-9a-f]{3,8}$/i.test(text) && !untranslated.has(text)
const withoutInterpolation = (text: string): string => text.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '').trim()
/** String literals in an expression that are neither catalog keys nor values being compared. */
const proseIn = (expression: string): string[] =>
  [...expression.matchAll(/(['"`])((?:(?!\1).)+)\1/g)]
    .filter((match) => /\s/.test(withoutInterpolation(match[2]!)) || /^[A-Z][a-z]+$/.test(match[2]!))
    .map((match) => match[2]!)
    .filter(isProse)

interface TemplateNode {
  type: number
  content?: string | { loc: { source: string } }
  loc: { start: { line: number } }
  props?: Array<{
    type: number
    name: string
    value?: { content: string }
    arg?: { content?: string }
    exp?: { loc: { source: string } }
    loc: { start: { line: number } }
  }>
  children?: TemplateNode[]
}

const templateProse = (node: TemplateNode): Array<{ line: number; text: string }> => {
  const found: Array<{ line: number; text: string }> = []
  const add = (line: number, texts: string[]): void => texts.forEach((text) => found.push({ line, text }))
  if (node.type === 2 && typeof node.content === 'string') add(node.loc.start.line, [node.content.trim()].filter(isProse))
  if (node.type === 5 && typeof node.content === 'object') add(node.loc.start.line, proseIn(node.content.loc.source))
  for (const prop of node.props ?? []) {
    if (prop.type === 6 && prop.value && visibleAttributes.has(prop.name)) add(prop.loc.start.line, [prop.value.content].filter(isProse))
    if (prop.type === 7 && prop.name === 'bind' && prop.exp && visibleAttributes.has(prop.arg?.content ?? '')) add(prop.loc.start.line, proseIn(prop.exp.loc.source))
  }
  return [...found, ...(node.children ?? []).flatMap(templateProse)]
}

describe('message catalogs', () => {
  test.each(catalogs)('$name keeps the placeholders of every message', ({ messages }) => {
    const mismatched = Object.keys(reference!.messages)
      .filter((key) => placeholders(messages[key]!).join() !== placeholders(reference!.messages[key]!).join())
    expect(mismatched).toEqual([])
  })

  test.each(catalogs)('$name has no empty message', ({ messages }) => {
    expect(Object.keys(messages).filter((key) => variants(messages[key]!).some((text) => !text.trim()))).toEqual([])
  })

  test('every message is used', () => {
    const literals = new Set(sources.flatMap(({ text }) => [...text.matchAll(/['"](\w+)['"]/g)].map((match) => match[1]!)))
    expect(Object.keys(reference!.messages).filter((key) => !literals.has(key))).toEqual([])
  })
})

describe('interface text', () => {
  test('templates take their text from the catalog', () => {
    const hardcoded = sources.filter(({ file }) => file.endsWith('.vue')).flatMap(({ file, text }) => {
      const ast = parse(text, { filename: file }).descriptor.template?.ast
      return ast
        ? templateProse(ast as unknown as TemplateNode).map((found) => `${relative(sourceRoot, join(sourceRoot, file))}:${found.line} ${found.text}`)
        : []
    })
    expect(hardcoded).toEqual([])
  })

  test('dialogs, toasts and status messages take their text from the catalog', () => {
    const call = /(?:toast\.\w+\(|(?:message|title|inputLabel|confirmLabel)\s*:|(?:error|message|notice|resultMessage)\.value\s*=)\s*(['"`])((?:(?!\1).)+)\1/g
    const hardcoded = sources
      .filter(({ file }) => file.endsWith('.vue') || file.startsWith('composables'))
      .flatMap(({ file, text }) => [...text.matchAll(call)]
        .map((match) => withoutInterpolation(match[2]!))
        .filter((literal) => /\s/.test(literal) && isProse(literal))
        .map((literal) => `${file} ${literal}`))
    expect(hardcoded).toEqual([])
  })
})
