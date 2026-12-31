<!-- i18n: language-switcher -->
[English](MIGRATION.md) | [日本語](MIGRATION.ja.md)

# Import jobs

An import job brings many pages and files into the wiki in the background. It
shows what would change before it writes anything, goes on where it stopped when
the server restarts, and can be rolled back. Only administrators can use it:
**Admin → Import jobs**, or the [HTTP API](#http-api).

To move a Confluence that people are using, follow the
[cut-over runbook](MIGRATION_CUTOVER.md).

The first half of this document is for people who import. The second half, from
[Write an adapter](#write-an-adapter), is for people who add a kind of source.

| Source | What to upload |
| --- | --- |
| Markdown files in a ZIP archive | A Markdown ZIP from this wiki, or a folder of notes from another tool |
| [Word and PDF files](DOCUMENTS.md) | The `.docx` and `.pdf` files, or one ZIP of them |
| [Confluence Cloud (REST API)](CONFLUENCE.md#confluence-cloud) | Nothing: the address of the site, the spaces and a token |
| [Confluence Data Center or Server (REST API)](CONFLUENCE.md#confluence-data-center-and-server) | Nothing: the address of the server, the spaces and a token |
| [Confluence XML export](CONFLUENCE.md#exports) | The ZIP file of a space export or site backup |
| [Confluence HTML export](CONFLUENCE.md#exports) | The ZIP file of a space export |
| [Notion (API)](NOTION.md#notion-api) | Nothing: a token of a connection, and the pages if not all |
| [Notion export](NOTION.md#notion-export) | The ZIP file of a Markdown & CSV or HTML export |

This does not bring Bases, comments, accounts or the history of pages. The report
names the Bases and the pages with comments that an archive from a wiki contains.
To move a whole wiki, restore a [backup](UPGRADING.md#backup-and-restore-matrix)
instead.

## Import

1. **Create an import job.** Choose the source and, for an archive, its file. What
   the source brings is listed as what comes, what comes in part and what does not.
   For a source that cannot say who read its pages (Notion, and the HTML export of
   Confluence), choose **Who may read the imported pages**. Name, folder, what
   happens to a page that exists already and the status of new pages are only
   there to open when you want them otherwise: the job takes the name of the file,
   and when an export was [imported before](#import-the-same-source-again), that
   import is chosen as **Newer version of**. Where there are several, you choose
   one of them or none. The preview says so when not one page of the file is in
   the chosen import.
2. **The check and the preview run on their own.** The wiki checks the source,
   reads everything into a space of its own and shows what would happen, counted
   and item by item. A connection that breaks during the upload does not matter:
   it goes on where it stopped. Nothing is written to the wiki yet, and nothing of
   what was read is visible outside the job: not in the navigation, the search,
   the feeds or the file list. You can leave single items out, or give a page
   another path.
3. **Import into the wiki.** Read what will be written, and what will be replaced
   if anything, and confirm that you have a backup. Pages are written the same way
   as by people, so links, search, webhooks, automation rules and the Git mirror
   work for them. Nobody is notified because an imported text mentions them.
4. **Work through what is left.** The [checks](#checks-before-a-cut-over) on the
   job list what to put right and what to look at. Pages that arrived as drafts
   can be published together from there, from the newest import of a source. A
   draft that was changed here since the import may be one on purpose, such as a
   page taken back to draft: it is published only when you choose it, after its
   path is shown to you.
5. **Hand on the report.** **Report for the team (HTML)** is one file, in your
   language, with whether to switch over and what is still open. There are also a
   table (CSV) and a report for programs (JSON).

### Pages that exist already

| The page in the wiki | Keep | Replace |
| --- | --- | --- |
| None at this path | Create | Create |
| Came from the same source, and nobody changed it since | Update | Update |
| Came from the same source, and is the same there | Leave it alone | Leave it alone |
| Came from the same source, and people changed it | Leave it alone | Update, if the source changed too |
| Came from somewhere else: people wrote it, or another import brought it | Leave it alone | Update |
| Is in the trash or archived | Leave it alone | Leave it alone |
| Was imported before and has been deleted here | Do not bring it back | Do not bring it back |

An archive counts as the same source only when you choose the earlier import, as
described in the next section. An updated page keeps its history. The decision is
made again right before each page is written, because someone may have edited it
since the preview.

A third choice, **Keep it, and hold the release until each conflict is decided**
(`review`), writes what "Keep" writes. The [checks](#checks-before-a-cut-over) then
stop the release until every conflict has been decided; until then the drafts are not published either.

**Deciding a conflict.** For a page that was changed here, or whose path is
taken, **Compare and decide** in the list of pages shows how this wiki and the
source differ and asks what it should be: **Keep what is here** or **Take what the
source has**. **Take the source for all conflicts** decides those that are still
open in one go, and replaces cells of databases that were changed here as well.
This works with all three choices above. The
decision is about the page as it is then; when somebody changes it again before
the job writes, it is a conflict again. A page that was kept by decision is not
asked about again until the source changes it once more. The one exception: a
kept page whose path was taken and that no import had brought is asked about
again by every newer import, because nothing here came from the source. Links to
it from imported pages lead to the page that is here.

What was imported and then deleted here, in the trash or for good, is never
brought back, whatever the choice: not the page, not the file, and no new file of
a deleted page. The same file, by name and content, on several unrestricted
pages of a space is one file here: deleted, it stays deleted for all of them. To
bring something again, roll back the import that brought it, then import.

### Spaces

The first part of a path is the [space](SPACES.md) of the page. An import does not
set one up or change who can open it, unless it
[carries space members over](CONFLUENCE.md#carry-space-members-over)
(`target.mapSpacePermissions`, for Confluence; the import screen has it ticked).
Without that, prepare the space first when the pages are not for everybody.

- **Members-only spaces:** when the folder of the import is in one, the files of
  the import belong to it from the start, like its pages. Without a folder, a file
  belongs to the space that its own folder in the archive names, and otherwise to
  the space of the page that uses it, once that page is written.
- **Archived and deleted spaces:** nothing is written there. The preview says so.
- **A space for restricted content** (`target.restrictedSpace`, for Confluence
  and Notion sources): a team space for members only, where every member is an
  administrator. What only some people may see in the source is imported there,
  with the folder of the import below it, instead of being held back. See
  [Confluence](CONFLUENCE.md#restricted-content) and
  [Notion](NOTION.md#who-may-read-the-imported-pages), which says nothing about
  who may see a page.
- **Carry page restrictions over** (`target.mapRestrictions`, for Confluence):
  what only some people may view or edit in the source gets a
  [page restriction](PAGE_ACCESS.md) here that names the accounts and groups that
  an administrator has connected. See
  [Confluence](CONFLUENCE.md#carry-restrictions-over).
- **Personal spaces:** no import goes there, not even into your own, because every
  administrator can read a job with the text of its pages. A page that somebody
  moved into their personal space after an import counts as deleted here: a newer
  version does not bring a new one, a rollback leaves the moved one alone, and no
  job says where it is.

### Import the same source again

Every imported page and file remembers its source and its id there. When you
import a newer version of an archive, choose the earlier import under **Newer
version of**. The new job then finds the pages by their id, also when they were
renamed or moved here, and puts new pages into the folder that you set. In an
archive of Markdown files, the id is the name of the file with its folders.

Items that did not change are not written, so they get no new revision and nobody
is notified. A page that is missing in the newer version stays in the wiki, and
the job's log and checks name it.

A newer version is read in full, files included, and asks a connected source as
much as the first import did. Only what changed is written. It never takes away a
restriction, and a page that somebody restricted here stays restricted: a new
file of such a page comes only where the text of the page shows it, so that the
same people can open it. Another page that shows the file keeps the earlier
version until a later import, or has no link to it when there is none. A job that
stops in the middle goes on where it stopped, also this one.

Without that choice, the archive counts as another source, even if its files have
the same names: many folders of notes contain a `README.md`. A page at the same
path is then in the way, and "Keep" leaves it alone. When the same archive was
imported before with the same settings, the job says so.

### The result

| Result | Meaning |
| --- | --- |
| Everything that was read is imported | Every page and file that the job read is in the wiki. What the account cannot see, or the source does not give, is not counted |
| Imported, some content simplified | Every page and file came, but some details did not, such as an unknown value at the top of a file, or the wiki has no place for something in the source |
| Imported, with some left out | Some pages or files did not come: they failed, were left out, or a page of the wiki was in the way |

The report names each item with its result and the reason. An item that failed for
a passing reason can be tried again with **Continue**. Pages that should link to
it get the link then, unless people have changed them since the import; their
report keeps the remark that a link leads nowhere. Everything else is not touched.

### Checks before a cut-over

**Checks before a cut-over** on the job compares what the source has with what is
in the wiki, or will be once the plan is applied, and lists what to see to. It
writes nothing, so run it as often as you like: on the preview, after the import,
and in the weeks after a [cut-over](MIGRATION_CUTOVER.md).

The counts are of pages, files and their size, databases where the source has
them, comments, earlier versions, restricted pages, and the people and groups
that the source names. Each says **Matched**, **Fewer**, **Unknown** or **Not
imported**. There is no overall percentage: what the account that read the
source cannot see is not counted, and a source that does not tell a number gets
**Unknown**, never **Matched**.

| Severity | What it says |
| --- | --- |
| Stops the release | `readable-by-more` (restricted in the source and readable by more people here), `restriction-pending` (the same, until the job is applied, which restricts them), `space-readers-wider` (only some could view the space, and here it is open), `reading-incomplete` (the source was not read to the end), `details-removed` (the content of the job was deleted, so the other checks cannot tell), `file-missing` (not imported, or not in the wiki as it came), `page-failed`, `database-failed`, `not-written`, `broken-link` (a link that leads nowhere, also one that was broken in the source and is text now), `needs-review` (a conflict that waits for a decision), and blockers of the check of the source |
| Warning | `drafts` (only those who can edit them can read them), `overwrites-changed` (applying replaces what was changed here), `conflict`, `deleted-here`, `deleted-after-import`, `gone-from-source`, `restricted-left-out` (not imported because only some people could read it in the source), `left-out`, `link-anchor`, `simplified`, `unsupported`, `space-readers-check` (compare the members of the space with those who could view it), `restriction-unverified`, and warnings of the check of the source, as `source-…` |
| Note | `kept-by-decision`, `changed-after-import`, `people-unconnected`, `groups-unconnected` |

The checks look at the wiki as it is when they run: a restriction that
somebody takes off later shows as `readable-by-more` the next time, and a
broken link that somebody takes out of its page is gone. A link that had no
target in the source became text, so it counts until somebody edits the page.
Only pages are decided: an archived database, and a cell of a database that
was changed here, show as `conflict`. A conflict is decided in a preview: once
a job is applied, decide it in the preview of a newer import that continues
that job. Once a job is applied and its files are at most 1 GiB together, each
file is read from the storage and compared with the SHA-256 of what came from
the source. Above that only the sizes are compared, and **Compare the contents of
the files too** reads them back.

The reports hold the same. JSON has `checks` after `items`, and each item its
`severity`, the codes in `checks`, the `links` of a page and the `sha256` of a
file. CSV has the columns `severity`, `checks` and `sha256`; the checks alone,
with `section=checks`, are a table of their own. The web page ends with them.

### Cancel, resume and restart

You can cancel a job at any time. What it has written so far stays, and you can
resume the job or roll it back. A server that stops in the middle is no problem:
the job goes on at the next start or in another server process, and does nothing
twice. After five attempts without progress it stops and waits for you.

When the source is busy, the job waits and tries again by itself.

### Roll back

A rollback takes back what the job brought, and nothing else. Before it starts,
the job says how many pages go, how many are put back, and what stays and why.

| What the job did | What the rollback does |
| --- | --- |
| Created a page | Deletes it for good |
| Updated a page | Restores what it was before, as a new revision |
| Added a file | Moves it to the trash of the files |
| Added earlier versions and comments | Removes them; a version that a review is about, and a comment that someone edited or answered, stay |
| Made a [Base](BASES.md) | Removes it when nobody changed it and it has no rows, templates, automations or relations of other Bases left |
| Added rows and values to a Base | Takes back the values that nobody changed since. Properties and views that it added to an older Base stay |
| Set or tightened a page restriction | Puts back what stood there. It stays when somebody changed it here, or while something that it protects is left |

It leaves these alone and names them in the report:

- pages that people changed, moved or deleted after the import
- new pages that have a comment somebody wrote, edited or answered here, a
  review, a share link, a redirect, or that have become part of a Base
- pages that a later job imported again; roll that job back first
- files that were renamed, or moved to another folder
- files that are still in use: in a page or its cover, also when that page is in
  the trash, in a comment, a template or a Base, or as the logo of the wiki

A rollback is not a backup. Notifications and webhooks that were sent stay sent.
Restore the backup if the import itself went wrong in a way that you cannot see
through.

### Backups and exports

`GET /api/export/site` contains `origins` for each page: where it was imported
from. After `POST /api/import/site`, you can still choose that import under
**Newer version of**; only its name is gone. The export of a single space has no
`origins`. The jobs themselves, their reports
and their credentials are not part of an export. A backup of the database
contains the jobs, with encrypted credentials.

## What is kept, and for how long

The content of a job is deleted 30 days after anyone last used it: the upload and
the preview. After that it can no longer be applied or rolled back. The job, its
numbers, and its report without the staged text stay until you delete the job.
Its [checks](#checks-before-a-cut-over) then stop the release with
`details-removed`, and show what is in the wiki as **Unknown**: most of them need
the content that was deleted. To check, import the source again, as an import
that continues this one if this one was applied, and use its checks.
Deleting a job does not change the pages it brought. See
[Import jobs](CONFIGURATION.md#import-jobs) for the limits and how to change them.

The staged files are in `DATA_DIR/migrations`, or below `migrations/` in the R2
bucket. They cannot be reached through the address of a file.

## People and their names

A source that says who wrote something gives the person an id of its own.
Nothing is matched to an account of this wiki by name or address: an
administrator connects each person to one, under **People in imports** (choose
the account, then select **Connect**) or with
`PUT /api/admin/migration-identities/{id}`. Until then, imported pages, versions
and comments have no author here and show the name of the source. Site exports
do not carry these names and connections; backups of the database do.

Groups that the permissions of a source name are listed under **Groups in
imports** and at `GET /api/admin/migration-groups`. A group of this wiki is
connected to one only when an administrator chooses it, also with
`PUT /api/admin/migration-groups/{id}`. A job that
[carries restrictions over](CONFLUENCE.md#carry-restrictions-over) gives that
group, and the connected accounts, what the source gave its group and people.

## Security

- **Archives are not trusted.** The job stops when a file name leads out of the
  archive, when files overlap or are protected with a password, or when the
  archive exceeds the limits for its size, its size when unpacked, the number of
  its files, or the ratio between packed and unpacked size (200 times). Symbolic
  links are ignored. Files are unpacked one at a time, never all in memory.
- **Imported text is treated like any other.** It is sanitized when it is shown.
  A file is stored only when its type is allowed for uploads and its content
  matches its name.
- **Credentials** are encrypted with AES-256-GCM, bound to their job, and deleted
  when it is finished. They need `KAWAII_WIKI_MIGRATION_SECRET` or a configured
  `JWT_SECRET`. They are removed from messages, logs, reports, audit entries and
  imported text, and no route returns them.
- **Pages that only some people may see in the source** are held back until an
  administrator includes them one by one, or go to the space for restricted
  content of the job, which only administrators can open. Their files, comments
  and versions go with them. The wiki copies no permissions unless you ask for
  [restrictions](CONFLUENCE.md#carry-restrictions-over) or
  [space members](CONFLUENCE.md#carry-space-members-over) to be carried over, so
  set page rules for the folder first.
- **Names from a source** give nobody access and are never taken to be an
  account or a group. Only an administrator connects them.
- **Connections** only read. They do not reach addresses in private networks
  unless an operator allows it, and keep to a rate limit.
- **The audit log** has an entry for every step and for the end of a job, with the
  person and the numbers. The pages are in the report of the job.

A step runs with the permissions that the person who started it has at that
moment. When they are no longer an administrator, the job stops, and another
administrator can resume it.

## HTTP API

All routes need an administrator. A job that does not allow a step answers `409`;
`actions` in the job lists what it allows now.

| Route | Purpose |
| --- | --- |
| `GET /api/admin/migration-sources` | `sources`: kinds of sources with their `fields` and `capabilities`; `imported`: the sources of earlier imports, with an `id` for `continues`; `guestsRead`: pages can be read without signing in |
| `GET /api/admin/migrations` | Jobs, newest first; `limit`, `offset` |
| `POST /api/admin/migrations` | New job: `adapter`; optional `name`, `target` (`pathPrefix`, `conflicts`: `keep`, `replace` or `review`, `defaultStatus`, `restrictedSpace`, `mapRestrictions`, `mapSpacePermissions`), `continues`, `options`, `secrets` |
| `GET /api/admin/migrations/{id}` | State, inventory, numbers and possible `actions` |
| `DELETE /api/admin/migrations/{id}` | Delete the job and its files; the pages stay |
| `PUT /api/admin/migrations/{id}/source?offset=` | One part of the archive as the raw body. All parts except the last have `partSize` bytes; continue at `sourceSize` |
| `POST /api/admin/migrations/{id}/check` | Look at the source |
| `POST /api/admin/migrations/{id}/prepare` | Read the source and plan the changes, or plan them again |
| `POST /api/admin/migrations/{id}/apply` | Write to the wiki; `{"backupConfirmed": true}` |
| `POST /api/admin/migrations/{id}/cancel` | Stop at the next item |
| `POST /api/admin/migrations/{id}/resume` | Go on after a stop, or try failed items again |
| `GET /api/admin/migrations/{id}/roll-back` | What a rollback would remove, put back (and which pages become drafts again) and keep, and why |
| `POST /api/admin/migrations/{id}/roll-back` | Take back what the job brought |
| `POST /api/admin/migrations/{id}/publish` | Publish the pages that the job brought as drafts and that nobody has changed since. With `changedUntil` (the `generatedAt` of the checks), also the changed drafts as that list had them. Start with `{"after": -1}` and send the returned `next` as `after` until it is `null`. Refused while a conflict of a `review` job is undecided, and for a job that a newer one has followed |
| `GET /api/admin/migrations/{id}/items/{itemId}/compare` | One page as it is here and as the source has it |
| `GET /api/admin/migrations/{id}/items` | Items; `limit`, `offset`, `kind`, `state`, `action`, `reason`, `withIssues`, `conflicts` (those that can be decided) |
| `PATCH /api/admin/migrations/{id}/items/{itemId}` | `included`, `path` of a page, or `resolution` of a conflict (`source`, `target` or `null`); only before the job is applied |
| `GET /api/admin/migrations/{id}/log` | Log; `after`, `limit`, `format` (`json` or `text`) |
| `GET /api/admin/migrations/{id}/report` | Report; `format` (`json`, `csv` or `html`), `lang` (`en` or `ja`), `section` (`all`, `items` or `checks`; CSV is `items` without it), `files=hash` to read every file back. Items name their id in the source and here, the id of their parent in the source and their order, while the job keeps its content |
| `GET /api/admin/migration-identities` | People that imports know by name; `limit`, `offset` |
| `PUT /api/admin/migration-identities/{id}` | `{"userId": …}` connects a person to an account, `{"userId": null}` takes that back |
| `GET /api/admin/migration-groups` | Groups that imports know; `limit`, `offset` |
| `PUT /api/admin/migration-groups/{id}` | `{"groupKey": …}` connects a group of this wiki, `{"groupKey": null}` takes that back |

A job is described by three values:

| Field | Values |
| --- | --- |
| `phase` | `source` → `preflight` → `stage` → `apply` → `rollback` |
| `status` | `waiting` for a person, `active`, `done`, `failed`, `cancelled` |
| `outcome` | `complete`, `lossy` or `partial`, once `status` is `done` |

## Write an adapter

An adapter knows one kind of source. It says what is in there and hands over pages
and files. It never writes. Uploads, credentials, conflicts, links between pages,
sanitizing, retries, reports and rollback are the work of the platform.

The contract is `apps/server/src/migration/adapter.ts`. `adapters/markdown-zip.ts`
is a complete example. A new adapter needs four things:

1. a file in `apps/server/src/migration/adapters/`, and a line in
   `adapters/index.ts`
2. a test that calls `checkMigrationAdapter`
3. its name, fields and remarks in `apps/web/src/lib/migrations.ts`, with the
   texts in both languages; anything missing there appears as the server wrote it
4. a row in the table at the top of this document

```ts
import { ok } from '@kawaii-wiki/core'
import type { ArchiveAdapter } from '../adapter.ts'

export const textZipAdapter: ArchiveAdapter<null> = {
  id: 'text-zip',
  version: 1,
  input: 'archive',
  fields: [],
  capabilities: [{ feature: 'text', support: 'full' }, { feature: 'files', support: 'none' }],
  parseOptions: () => ok(null),
  async preflight({ archive }) {
    return {
      pages: archive.entries.length, assets: 0, unsupported: 0,
      bytes: archive.entries.reduce((sum, { size }) => sum + size, 0), findings: [],
    }
  },
  async *read({ archive, limits, signal }, cursor) {
    for (let at = Number(cursor ?? 0); at < archive.entries.length; at += 1) {
      signal.throwIfAborted()
      const { name = '' } = archive.entries[at] ?? {}
      const content = await archive.text(name, limits.pageBytes)
      yield { items: [{ kind: 'page', externalId: name, title: name, path: name, content }], cursor: String(at + 1) }
    }
  },
}
```

### Archive or connection

| `input` | The adapter gets | For |
| --- | --- | --- |
| `archive` | `context.archive`: `entries`, `findings`, `has`, `stream`, `bytes`, `text` | A ZIP file that an administrator uploads |
| `connection` | `context.http.get` and `context.secrets` | Another system over HTTP |

`archive` has been checked before the adapter sees it. Use `stream` for large
files, for example an XML export; `bytes` and `text` refuse a file that is larger
than the limit you pass.

`http.get` is the only way to the network. It waits for the rate limit, follows
redirects without sending headers to another host, and repeats a request that was
answered with 408, 425, 429, 500, 502, 503 or 504, after the time that
`Retry-After` asks for. When that is more than 30 seconds, the job waits instead
and goes on from the last cursor. All other statuses come back to the adapter, so
a 401, 403 or 404 is yours to explain. An answer may have 32 MiB; pass `maxBytes`
for another limit.

### Options and secrets

`fields` describes what the administrator enters: `text`, `url`, `choice`, `flag`
or `secret`. The platform checks required values and choices. `parseOptions` gets
the values without the secrets and returns your options, or a refusal as an
`AppError`.

Declare every credential as a `secret`. It then reaches you as
`context.secrets.<name>` and exists nowhere else in plain text. Send it in a
header, never in an address. Do not put it into messages: the platform removes the
secrets it knows, but not what a system makes of them, such as a session token.

### Preflight

`preflight` looks at the source without reading all of it, and returns the
numbers of pages, files and unsupported things. The harness compares them with
what `read` gives. Its `findings` appear above the preview:

- `blocker`: the job cannot go on, for example because a permission is missing or
  the version of the export is unknown
- `warning`: it can, but something will be missing
- `info`: worth knowing

`sourceId` names the source, such as the address and the key of a space. Two jobs
with the same `sourceId` and folder update the same pages without being asked to.
Return it only when it cannot be the same for two different sources; the name of
a file or a folder is not enough. Without it, an administrator says which earlier
import the source is a newer version of. `sourceVersion` is the version of the
other system or of the export format.

### Items

| `kind` | For |
| --- | --- |
| `page` | Title, path, Markdown, and optional details such as labels and status |
| `asset` | A file; `load(maxBytes)` fetches its content |
| `base` | A database: its properties and views, to become a [Base](BASES.md) on a page. The values of a row come with its `page` as `row` |
| `unsupported` | Something the wiki has no place for, such as a whiteboard |
| `unreadable` | A page or file that is damaged or protected, while the rest is fine |

- **`externalId`** must be unique in the source and the same in every export. Use
  the id that the other system has, not the title: this is what makes a second
  import update the page. Prefix it when two kinds of things could have the same
  id, such as `page:12` and `file:12`.
- **`path`** is a wish. The platform makes it valid, puts it into the folder, and
  adds a number when two pages want the same path.
- **`content`** is Markdown. Do not sanitize it; do convert it. For something that
  Markdown cannot express, write the text that is left and add an issue.
- **`issues`** say what was lost in an item: `info`, `lossy` or `unsupported`, a
  stable `code`, a message in English, and the `position` in the source, such as a
  heading, a page number or the name of a macro. Any `lossy` or `unsupported` issue
  keeps the item, and so the job, from counting as imported in full. Never drop anything silently.
- **`metadata`** is for authors and dates of the source. It is kept with the origin
  of the page and appears in the report. It does not make anyone the author of a
  page here.
- **`restricted`** must be set when the source shows an item to some people only,
  also when you cannot find out whether it does.
- **`restrictions`** name who may view and edit a page, by a stable `key` of each
  person and group. Give every restriction that holds for the page, those from
  above first with the `externalId` of the item that has them, or leave the field
  out: a job that carries restrictions over then holds the page back.
  **`spaceReaders`** are only named in the report.
- **`load`** is called once, right after the batch was received. An address that
  expires after a few minutes therefore still works. A job that is interrupted
  does not call it again for a file that it has and that the source describes the
  same way. Give `expectedSize` when the source says how large a file is, and
  `pageExternalId` for the page that holds it: the file then has the readers of
  that page.
- **`parent`** names the page that a page stands below, with the rest of the path
  after it, so that it stays below it when that one gets another path.
- **`provenance`**, **`history`** and **`comments`** say who wrote a page and
  when, what it said before and what was said about it. People are named by a
  `key` that stays the same in the source. Leave out what the source does not
  say: nothing is made up, and no key is matched to an account.

### Links

A page cannot know the address that another page will get. Write a placeholder:

```ts
const target = migrationReference({
  kind: 'page', externalId: 'page:42', fallback: 'https://old.example.com/pages/42', suffix: '#setup',
})
const content = `See [the setup](${target}).`
```

The order of the pages does not matter. The platform puts in the address when all
pages have one, also for a page that an earlier job brought. When the target did
not come, it writes `fallback` and adds the issue `broken-link`. The same works
for files, for `coverUrl`, and for `[[placeholder|label]]`.

### Batches and the cursor

`read` yields batches of a few dozen items with a `cursor`. The platform stores the
items and the cursor together. After a restart it calls `read` with the last
cursor, perhaps in another process, and expects the items that follow: no item
twice, none missing. So the cursor must contain everything you need to go on, such
as an index or the token of the next page of an API. Keep nothing in variables of
the module.

The same source must give the same items in the same order. Sort where the source
does not. Put parents before children.

Keep little in memory: a batch, an index of names, but not all pages. Call
`signal.throwIfAborted()` between items.

### Errors

| What happened | What to do |
| --- | --- |
| The whole source cannot be read | `throw new MigrationSourceError(code, message)` |
| The source is busy or away | `throw new MigrationSourceError(code, message, { retryable: true, retryAfterMs })` |
| One page or file cannot be read | Yield an `unreadable` item |
| One file is gone when `load` is called | Throw `MigrationSourceError` from `load`; only this file fails |

Any other exception counts as a mistake in the adapter. The job tries again a few
times and then stops with `unexpected`.

Codes are short, stable and lower case. Messages are in English, for the log and
the report, and contain neither credentials nor whole pages.

### Binary files

Do not parse PDF, DOCX and the like inside the server. Pass them to a script of
yours with `context.isolated(script, bytes, args)`. It runs in a process of its own
without environment variables, for at most 60 seconds and with at most 1 GiB of
memory, gets the file on standard input, and gives back what it wrote to standard
output, up to 256 MiB. When it is stopped, the call throws a
`MigrationSourceError` that you can turn into an `unreadable` item. A script that
crashes gives incomplete output, so check that it ends as it should.

`apps/server/src/attachments/extraction-process.ts` is an example of such a script.

### Test it

```ts
import { checkMigrationAdapter } from '../adapter-contract.ts'

test('keeps the contract', async () => {
  const { items } = await checkMigrationAdapter({ adapter: textZipAdapter, archive: zipOf({ 'a.txt': 'A' }) })
  expect(items).toMatchObject([{ kind: 'page', content: 'A' }])
})
```

For a connection, pass `fetcher`, which answers the requests, and `secrets`. The
harness checks that

- the description, the fields and the capabilities are valid
- `preflight` gives the same answer twice, and its numbers match what `read` gives
- `read` gives the same items in the same order, and the right rest from every
  cursor
- ids are unique and usable, and no batch is too large
- secrets are in no item, no file and no finding
- `read` stops when the job is cancelled

It returns `inventory`, `items` and `files` for the checks that are about your
source: the conversion of each element, broken input, and what is reported as
lost. Use small sources made for the test, without content or names from a real
system. `apps/server/src/migration/test-support.ts` runs a whole job in a test.

### Change an adapter

Raise `version` when the same source would give other items or another order. Jobs
that are being read with the old version then stop with `adapter-changed` instead
of mixing the two. Pages that were imported before stay connected as long as
`externalId` and `sourceId` stay the same.

## How a job works

The table `migration_jobs` is the queue. A server process claims a job for a
minute and renews the claim while it works; every write of the job depends on that
claim. When the process dies, the claim runs out and another process goes on from
the checkpoint. One process works on one job at a time.

Each item notes what it is about to do before it does it, and knows the id of its
page or file by then. A new page or file gets an id that nothing in the wiki has:

`staged` → `writing` → `written` → `applied`, and for a rollback
`applied` → `withdrawing` → `withdrawn` or `kept`

After a crash the next attempt looks at the wiki to see whether the write had
happened. Webhooks may be called again, with the same event id. Notifications are
sent at most once.

`external_identities` holds the people of sources, and `content_attributions`
which of them wrote which page, version or comment, with the time the source
gave and the job that brought it. This is how a mapping reaches what was imported
before, and how a rollback tells imported comments from those people wrote.
`external_groups` holds the groups that permissions of sources name. What a job
set as a restriction is noted on its item first, so that a rollback can take back
that and no more.

`content_origins` connects a page or file with its source, its id there, the hash
of its content there, and the version that the import wrote. This is how a second
import finds the page, and how a rollback notices that people changed it. The
source is the `sourceId` of the adapter with the folder, or else the first job
that brought it; a job with `continues` takes over the source of that import.
