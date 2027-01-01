/**
 * How a database that this wiki sent to Notion says so: sending again finds it
 * by this, and an import leaves it out.
 */

/** The column that holds the id of a row here, so that sending again finds it. */
export const MARKER_COLUMN = 'kawaii-wiki ID'
/** A line of the description of the database, with the id of its Base. */
export const MARKER_PREFIX = 'kawaii-wiki base:'
export const MARKER = /kawaii-wiki base:([\w-]{1,100})/
