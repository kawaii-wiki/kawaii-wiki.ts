/**
 * A Notion export that an administrator uploads: Markdown and CSV, or HTML.
 * `docs/NOTION.md` says what it brings and what an export does not hold.
 * https://www.notion.com/help/export-your-content
 */
import { ok } from '@kawaii-wiki/core'
import type {
  ArchiveAdapter, ArchiveContext, MigrationBatch, MigrationFinding, MigrationInventory, MigrationItem,
} from '../adapter.ts'
import { type Entry, inBatches } from '../confluence/batch.ts'
import { assetItem, type EmitSettings, pageItems } from '../notion/emit.ts'
import { type ExportPlan, planExport } from '../notion/export-files.ts'
import { exportFile, exportPage, exportSettings } from '../notion/export-pages.ts'
import { countFinding, isTooMany, notionCapabilities, notionInventory } from '../notion/shared.ts'

interface Options {
  readonly allPagesOpen: boolean
}

type Context = ArchiveContext<Options>

/** The pages, then the files that none of them holds. The same archive gives the same list. */
async function* allItems(context: Context, plan: ExportPlan, from: number): AsyncGenerator<{ items: MigrationItem[]; at: number }> {
  const settings = exportSettings(plan, context.options.allPagesOpen)
  const emit: EmitSettings = { restrictAll: !context.options.allPagesOpen, pageBytes: context.limits.pageBytes }
  for (let at = from; at < plan.order.length; at += 1) {
    context.signal.throwIfAborted()
    yield { items: pageItems(await exportPage(plan, plan.order[at]!, settings), emit), at: at + 1 }
  }
  for (let at = Math.max(from, plan.order.length); at < plan.order.length + plan.loose.length; at += 1) {
    context.signal.throwIfAborted()
    yield { items: [assetItem(null, exportFile(plan, plan.loose[at - plan.order.length]!), emit)], at: at + 1 }
  }
}

async function* entries(context: Context, cursor: string | null): AsyncGenerator<Entry> {
  const plan = await planExport(context.archive, context.signal)
  for await (const { items, at } of allItems(context, plan, Number(cursor) || 0)) {
    const [first] = items
    const size = first?.kind === 'page' ? first.content.length + (first.row ? JSON.stringify(first.row).length : 0) : 0
    yield { items: () => items, size, cursor: String(at) }
  }
}

async function* read(context: Context, cursor: string | null): AsyncGenerator<MigrationBatch> {
  yield* inBatches(entries(context, cursor), context.signal)
}

const preflight = async (context: Context): Promise<MigrationInventory> => {
  const plan = await planExport(context.archive, context.signal)
  const counted = { pages: 0, assets: 0, bases: 0, bytes: 0 }
  let unreadable = 0
  let missing = 0
  for await (const { items } of allItems(context, plan, 0)) {
    for (const item of items) {
      if (item.kind === 'page' || (item.kind === 'unreadable' && item.of === 'page')) counted.pages += 1
      else if (item.kind === 'base') counted.bases += 1
      else counted.assets += 1
      if (item.kind === 'unreadable') {
        if (item.of === 'page') unreadable += 1
        else missing += 1
      }
    }
    if (isTooMany(counted, context.limits)) break
  }
  for (const path of [...plan.holds.values(), plan.loose].flat()) counted.bytes += plan.files.get(path)?.size ?? 0
  const findings: MigrationFinding[] = [
    ...context.archive.findings,
    ...(plan.nodes.size
      ? []
      : [{
          severity: 'blocker' as const, code: 'not-notion-export',
          message: 'The archive holds no page of a Notion export. Export from Notion as “Markdown & CSV” or “HTML”, and upload the file as it is.',
        }]),
    {
      severity: 'info', code: 'notion-export-limits',
      message: 'A Notion export holds no comments, no history, no permissions, no authors, no dates, no views of databases and no kinds of properties, and it does not say which values are computed.',
    },
    ...(!plan.hasFolders && plan.order.length > 1
      ? [{
          severity: 'info' as const, code: 'notion-flat-export',
          message: 'The export has no folders, so no page stands below another. Export with “Create folders for subpages” to keep the hierarchy.',
        }]
      : []),
    ...countFinding('warning', 'notion-ambiguous-folder', 'Some folders could belong to several pages with the same name; check where their pages stand.', plan.ambiguous),
    ...countFinding('warning', 'notion-pages-unreadable', 'Some pages or databases cannot be read and are reported as failed.', unreadable),
    ...countFinding('warning', 'notion-files-missing', 'Some files that pages link to are not in the archive.', missing),
  ]
  return notionInventory(counted, context.limits, context.options.allPagesOpen, findings, { sourceVersion: 'Notion export' })
}

export const notionExportAdapter: ArchiveAdapter<Options> = {
  id: 'notion-export',
  version: 1,
  input: 'archive',
  fields: [{ name: 'allPagesOpen', kind: 'flag' }],
  capabilities: notionCapabilities({ comments: 'none', authors: 'none', icons: 'partial' }),
  parseOptions: (values) => ok({ allPagesOpen: values.allPagesOpen === true }),
  preflight,
  read,
}
