/**
 * Checks and previews an import of a real Confluence without writing anything:
 * `bun scripts/verify-confluence.ts`. Settings come from environment variables;
 * run it without them to see which. See docs/CONFLUENCE.md.
 */
import { verifyConfluence } from '../apps/server/src/migration/confluence/verify.ts'

// An end in the middle still removes what was read.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit(130))

process.exit(await verifyConfluence({ env: process.env, print: (line) => console.log(line) }))
