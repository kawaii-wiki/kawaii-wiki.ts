import type { MigrationAdapter } from '../adapter.ts'
import { markdownZipAdapter } from './markdown-zip.ts'

/** Add an adapter here, and its texts to `apps/web/src/lib/migrations.ts`. */
export const migrationAdapters: readonly MigrationAdapter[] = [markdownZipAdapter]
