import type { MigrationAdapter } from '../adapter.ts'
import { confluenceCloudAdapter } from './confluence-cloud.ts'
import { confluenceDataCenterAdapter } from './confluence-datacenter.ts'
import { confluenceHtmlAdapter } from './confluence-html.ts'
import { confluenceXmlAdapter } from './confluence-xml.ts'
import { documentsAdapter } from './documents.ts'
import { markdownZipAdapter } from './markdown-zip.ts'
import { notionApiAdapter } from './notion-api.ts'
import { notionExportAdapter } from './notion-export.ts'

/** Add an adapter here, and its texts to `apps/web/src/lib/migrations.ts`. */
export const migrationAdapters: readonly MigrationAdapter[] = [
  markdownZipAdapter,
  documentsAdapter,
  confluenceCloudAdapter,
  confluenceDataCenterAdapter,
  confluenceHtmlAdapter,
  confluenceXmlAdapter,
  notionExportAdapter,
  notionApiAdapter,
]
