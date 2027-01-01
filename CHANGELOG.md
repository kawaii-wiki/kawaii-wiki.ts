# Changelog

All notable changes are documented here. This project follows Semantic
Versioning; API compatibility details are in `docs/API.md`.

## [Unreleased]

### Added

- `render.yaml` publishes a wiki on Render's free plan with Neon for the
  database and the attachments, without a card. The steps are in `docs/DEPLOY_FREE.md`.

## [1.24.0] - 2027-01-01

### Added

- An administrator can send a Base to Notion from its menu: it becomes a
  database below a page of Notion, with a preview of what carries over before
  anything is written, and a report checked by reading the rows back. Sending
  again adds only what is missing. Only what the sender may read is sent, and
  the integration token is not stored. `scripts/verify-notion.ts` checks the
  round trip in your workspace. No real Notion was available to test it.

### Fixed

- The server starts on MariaDB, and rows of a Base can be changed there. It
  stopped at startup (`Function 'ngram' is not defined`).
- On PostgreSQL and MySQL, changes made to a Base at the same moment are no
  longer lost: a change could be answered as saved without being written, and
  the lock of a Base could be undone by another setting. Writers of different
  cells of one row are no longer turned away under load.
- Writing no longer becomes slower as the audit log fills up; an import of
  10,000 rows into a Base takes about a third of the time.
- On SQLite and libSQL, adding a row to a large Base no longer reads every row.
- Screen readers hear the values of a multi-select cell as separate words.

## [1.23.0] - 2027-01-01

### Added

- Imports from Confluence and Notion keep content that is written once and
  shown in several places: `excerpt-include`, `include` and Notion's synced
  blocks (API) become synced blocks, so one edit shows everywhere. Readers see
  them with their rights for the page of the original; where a block cannot be
  made, a link stands there and the report says why.
- Confluence imports (REST and XML export) carry space permissions over: the
  space with the same key becomes members-only with the connected people and
  groups as full, editor or viewer. The import screen has it ticked; an API
  request has to send `target.mapSpacePermissions`. The checks show who will be
  able to open each space before anything is written, and whom the source let in
  who will not. Pages of a space that cannot be given exactly that are held
  back. No real Confluence or Notion was available to test either.
- A calendar and a timeline tell the status and the person of each row, mark
  what is overdue and not finished, and read their rows by date unless the view
  sorts otherwise. In the calendar a row of several days is one bar. A timeline
  marks today, keeps its dates in view while scrolling, and at its closest shows
  five weeks from the week before, instead of the calendar month.
- A Base chooses which properties the pages and panels of its rows show, and in
  what order. Whoever may edit it arranges them there; a lock stops it. See
  `docs/BASES.md`.
- **Carry unfinished rows to the next sprint** moves what is left in one step,
  after naming the rows, any of which can be kept back, and can be undone.
- API: a Base has `rowLayout`, and `PATCH /api/bases/:id` saves it, with
  `expectedRowLayout` against writing over another change.
- A property of a Base can be limited to people and groups: whoever manages the
  space chooses **Who can see this…** in the menu of the column. To everyone
  else the Base behaves as if it did not have the property, also in formulas and
  rollups that read it, filters, sorts and totals, CSV files, backups,
  templates, automations, the search, AI and MCP. Audit entries and webhooks say
  that it changed and not what it holds. Without a limit nothing changes. See
  `docs/BASES.md`.
- API: `access` on properties, `limited` on those that only some see, `canLimit`
  on a Base, `partial` on a view that is shown without a part of it, and
  `GET /api/bases/:id/properties/:propertyId/access`.
- Whoever runs the wiki can see what is slow or failing. With
  `KAWAII_WIKI_METRICS_TOKEN`, `GET /api/metrics` gives request counts and
  durations by route, and counts of warnings and errors by kind, in the
  Prometheus format. With `KAWAII_WIKI_TRACING_ENDPOINT`, each request and its
  database calls are sent as OTLP traces. Both are off by default, neither names a
  page, a path or a person, and no package was added. See
  `docs/CONFIGURATION.md`.
- A webhook that was not delivered, mail that was not sent and a search index that
  could not be updated are now written to the log.

### Changed

- A Notion synced block whose original is on another page is no longer copied,
  also when everyone may read the imported pages: the original's page has to be
  imported, and otherwise a link stands there.
- The Confluence converter has version 4. A later import of the same source
  writes pages again whose text it now converts differently.
- Moving a page to another space, restoring a Base, taking a row out of one and
  deleting one are refused to someone who cannot see a limited column that the
  change would destroy, replace or hand to others.

### Fixed

- The date filters of the search page no longer move by a day when the page is
  reloaded, nor does the review date of a page template when it is saved again.
- A search that failed, or has not run yet, no longer says that there are no
  results, and offers to try again. The date filters have visible names. A failed
  "load more" keeps the count and the button, and a slow answer no longer
  replaces the answer to a later search.

## [1.22.0] - 2026-12-31

### Added

- Import jobs for Word (`.docx`) and PDF files: choose or drop several of them,
  see before anything is written which pages they become and what of each file
  does not come, then import and check the report. Pictures, tables, links,
  footnotes, comments and, where nothing in it is left out on purpose, the file
  itself come along; the same files again add nothing. Scanned pages stay
  pictures: there is no text recognition. See `docs/DOCUMENTS.md`.

### Changed

- The preview of an import shows a new page as it will be read, not as its
  Markdown.

### Fixed

- A ZIP that marks its file names as UTF-8 and writes them in Shift_JIS is read
  with the right names.
- A reading of an import source that somebody stopped no longer says that the
  file cannot be imported.
- A comment imported from Confluence or Notion can no longer open a code, video
  or embed block, which would load content from another site for its readers.

## [1.21.0] - 2026-12-31

### Added

- A calendar and a timeline let those who may edit a row move it by dragging,
  also with a finger after holding it, or with Shift and the arrow keys. In the
  timeline the ends of a bar change the first and the last day, and a dialog does
  the same without dragging. A drag scrolls the page near its edges, and turns
  the month of a calendar over the month buttons. A move can be undone, also after
  another view was looked at, and does not write over what somebody else changed
  in the meantime. See `docs/BASES.md`.
- The search of the wiki finds rows of Bases by their values: text, numbers,
  dates, addresses, the names of options and people (with or without the space
  between their parts), and the titles of linked pages and rows. The result says which value holds the word, and names the
  row's choices, people and dates. The quick search offers it. Only those who may
  read both the row and the page of its Base find it, and what they may not read
  changes neither their results nor their totals. This holds with every database
  and search backend, and through MCP. No index has to be rebuilt. See
  `docs/BASES.md`.
- API: search hits can have `kind: "property"`.

### Fixed

- Enter and Escape that choose among the words of an input method, such as
  Japanese, no longer open a search result or close a dialog.

## [1.20.0] - 2026-12-31

### Added

- AI writing help in the editor, "Ask the wiki" with follow-up questions and
  cited pages and versions, and search by meaning, with OpenAI-compatible,
  Gemini and Ollama providers. Off until a provider is configured, an
  administrator turns AI on and a space allows it. Pages are used only for
  people who may read them. The adapters have been tested against stand-in
  servers only; no real provider was called. See `docs/AI.md`.
- Schema: tables for the search index, the chats and the usage of AI. They are
  added at start.

## [1.19.0] - 2026-12-31

### Added

- On the page of an import job: what comes and what does not, what is left to do
  before the switch, publishing the draft pages of the job at once (drafts that
  were changed here since only when chosen by their names), comparing
  a conflict line by line, deciding all open conflicts in one go, reading the
  text of a page before it is written, what a rollback would remove, keep and
  turn back into drafts before it starts, and a report for the team in your
  language. Where the job holds the release for conflicts, its drafts are not
  published while one is undecided. API: `GET …/{id}/roll-back`, `POST …/{id}/publish` and
  `GET …/{id}/items/{itemId}/compare`.

### Changed

- The page of an import job names pages left out because only some people could
  read them apart from other things left out, says so beside the verdict, and
  counts draft pages that are not published yet. Where a source was imported
  from more than one place, which of them a new file continues is chosen, not
  guessed, and the preview says when the chosen one holds nothing of the file.
  Before pages are written or published, it says when people who are not signed
  in can read them. The verdict counts what is not imported and what stays
  different from the source.
- A new import job asks who may read pages of a source that cannot say so,
  instead of holding every page back when nothing is ticked. It takes the file
  in the same step, chooses the earlier import of an export, and checks
  and previews without being asked.
- Cancelling an import job asks first.
- The import question says where the pages go and who reads them there.
- The administration panel “Import” is named “Backup and import”.
- The bulk import of pages says so when a ZIP file brought nothing, and points
  to the import jobs.
- A table of a database says when there are more columns to the right.

## [1.18.0] - 2026-12-31

### Added

- Imports from Notion make a Base of each database: its properties, rows with
  their values, relations, formulas and rollups that can be written here, and,
  through the API, the saved views that have a counterpart. Values come only to
  rows whose pages are imported, a later import does not undo changes made here,
  and a rollback takes back what nobody changed. The report names what has no
  counterpart and what is not restored, and the JSON report maps every property
  and view of the source to its ID here. The page of the job lists the
  databases first: before the import how many rows each has and what kind each
  column becomes, after it a link to each and the rows it holds. An
  export does not say what kind a property is: numbers, checkboxes, days,
  addresses and relations are recognized, and, where everyone may see every
  page, a few repeating values become a selection. A page that holds the table
  of a database from one import gets no second one from an import that does not
  continue it. The checks before a cut-over count databases apart from pages and
  files, and a decision for the source's version of a row's page takes its cells
  too. A cell changed after that decision, or between two attempts of a job,
  stays. See `docs/NOTION.md`.
- API: import jobs can have items of kind `base`, and their summaries and
  inventories count them as `bases`.

### Changed

- The page that a Notion database becomes no longer holds a table of its rows,
  and the rows of an imported database hold their values in the cells of the
  Base in place of a list at the top of the page.

## [1.17.0] - 2026-12-31

### Added

- Checks before a cut-over for import jobs: how many pages, files, comments,
  versions, restrictions, people and groups the source has against what is here,
  and what should stop a release, such as broken links, missing files and pages
  that more people can read than in the source. In the admin screen, and in the
  JSON, CSV and HTML reports. See `docs/MIGRATION_CUTOVER.md` for the runbook.
- Conflicts of a newer import can be held for a decision, and decided page by
  page: keep what is here, or take what the source has.

### Changed

- A newer import never brings back a page or a file that was deleted here,
  also not one that was moved into a personal space, whatever the job does with
  conflicts.
- A finished import says that everything that was read is imported, not that it
  was imported in full.
- Choosing the earlier import of an archive fills in its settings, not only its
  folder.
- A Confluence export no longer reports a link as broken where it was left out on
  purpose, because not everyone who reads the page may see its target.
- A newer import no longer takes a page for a conflict when only its place among
  its siblings moved.
- A person of an import is connected to an account when you select **Connect**,
  no longer as soon as an account is chosen in the list.

## [1.16.0] - 2026-12-31

### Added

- Synced blocks: a part of a page can be shown in other pages. Those pages hold
  a reference, never a copy, and each reader gets the block with their own rights
  to its source; a reader without them is told only that the block is not
  available. Public links show a block only when the link opens its source too.
  `docs/SYNCED_BLOCKS.md` describes them. The source is named to those who can
  edit it or the page that shows the block.
- Both editors make a synced block and end it again, from the toolbar or `/`, and
  insert a block of another page by searching for it: by all the words typed, the
  likeliest first, with the number of pages that show each, and Enter takes the
  first. A pasted reference takes the place of the selected text.
- A page says how many pages show each of its blocks and where, counting the pages
  that the reader can open.
- When a source is a draft, scheduled or restricted, its block says to those who
  see it that not everybody will.
- Before blocks disappear from other pages (removing or emptying one, ending its
  syncing, trashing, archiving, scheduling its page, making it a draft, restoring
  an older version, restricting or moving it so that somebody can no longer read
  it), the wiki says on how many pages, names some, and asks. Opening a page to
  more readers says that its blocks show to them elsewhere too. After saving, it
  says on how many pages a block was updated and on how many it is gone.
- The share dialog says when a public link would leave out blocks of other pages.
- The preview of an access change says whether visitors who are not signed in can
  read the page before and after it, also when a restriction is lifted.
- In the visual editor, typing and deleting do not carry text into or out of a
  block; moving text there takes a cut and a paste.
- Blocks cannot be saved showing each other, and at most three stand on each
  other.
- A page that offers a block is not edited together, so that half-typed text
  never reaches the pages that show it: only Save publishes. A block that is made
  during shared editing ends it for everybody, who keep their text.
- HTML export, print and the Markdown download of a page write synced blocks in,
  and the file says so. Backups and the export API keep references unless
  `synced=expand` is asked for.
- API: `POST /api/synced-blocks/resolve`, `GET /api/synced-blocks`,
  `POST /api/synced-blocks/impact`, `GET /api/synced-blocks/search` (signed in), `synced` and
  `lang` on the export of a page, `borrows` on
  `GET /api/page/share`, `publicBefore` and `publicAfter` on
  `POST /api/page/access/preview`, and `syncedBlocks` in the MCP tool `get_page`.

### Changed

- Notices such as "Page saved" appear at the bottom of the window, where they do
  not cover the buttons at the top.
- Leaving a shared Markdown editor no longer asks to discard text that was saved
  automatically: with only the text changed it asks nothing, and otherwise says
  that what was saved stays.

### Fixed

- The visual editor no longer says that a page with a list after an empty line has
  nested lists.
- The "/" menu of the visual editor stays in view far down a long page, and the
  descriptions of its toolbar buttons are not cut off.
- In the visual editor, typing over a selection that reaches into a callout no
  longer repeats a paragraph of the callout as its title.
- In the visual editor, pasting over a selection that reaches into a table no
  longer moves its cells: what is selected of them is emptied.
- In the visual editor, typing, Enter or deleting over a callout title that is
  selected whole no longer takes the text under it with it.
- In the visual editor, what is inserted far down a long page stays in view, also
  after a dialog was used to choose it.

## [1.15.3] - 2026-12-31

### Fixed

- A page with a very long line in a code block no longer holds up the server
  and the browser for many seconds. Code with a line over 2,000 characters is
  shown without colours.

## [1.15.2] - 2026-12-31

### Fixed

- The wiki no longer stops loading for a while after several pages have been
  opened one after another in the same tab (signed in, over HTTP/1.1).
- Webhooks, link previews and imports no longer reuse a kept-alive connection,
  which could lead to another address than the one that was just checked.

## [1.15.1] - 2026-12-31

### Fixed

- Webhooks, link previews and imports over HTTP work again for addresses with a
  host name: every such request failed with "Invalid IP address: undefined".
- Changing the type of a Base column to a date no longer fails with an error
  while the rows are being read again.
- Pictures, attachments and download links show to signed-in readers: in a
  private wiki, and on restricted pages, drafts and members-only spaces. The
  browser now gets a cookie that reads `/assets/*` and nothing else. See
  [Files in the browser](docs/PAGE_ACCESS.md#files-in-the-browser) if a proxy is
  in front or the web app has its own origin.

### Security

- Uploaded files are served with a sandboxing `Content-Security-Policy`, and
  those sent to a signed-in reader are not cached.

## [1.15.0] - 2026-12-30

### Added

- Sign-in with SAML 2.0 and with LDAP or LDAPS, beside OIDC and local passwords,
  with group and role maps and lookup of the provider by email domain. The LDAP
  directory can be synced by hand or on a schedule.
- SCIM 2.0 at `/scim/v2` for users and groups.
- **Single sign-on** in the administration: provider addresses and warnings,
  directory test and sync, requests to link accounts, and ending the sessions of
  a provider, which also closes what those sessions have open. Admin > Users can
  keep deactivated an account that SCIM or a directory switched off.
- `docs/ENTERPRISE_AUTH.md`, the runbook for all three.
- Schema: tables for provisioned accounts, SCIM records, memberships given by a
  provider, link requests and one-time sign-in values. They are added at start.

### Security

- Group memberships given by hand are never removed by a directory or SCIM, and
  the last active administrator cannot be deactivated or demoted by either.
  The check of the last administrator is now one step, so that two requests at
  the same time cannot both pass it.
- On MySQL and MariaDB, an OIDC sign-in is no longer linked to an account whose
  address only resembles the verified one (for example `é` for `e`).
- A SAML or OIDC sign-in ends only in the browser that began it, and the sign-in
  page takes a token from its address only in that browser, so that a link from
  somebody else cannot sign a person in to another account. For OIDC, open the
  wiki under the host name of `OIDC_REDIRECT_URI`.

## [1.14.1] - 2026-12-30

### Fixed

- A page with very many `[` or `[[`, or with a tab heading that holds a long run
  of spaces, no longer keeps the server busy for minutes: the time to read it
  grew with the square of their number. Of two wiki links that open before one
  closes (`[[a [[b]]`), the inner one is now the link.

## [1.14.0] - 2026-12-30

### Added

- Imports from Notion, from a Markdown & CSV or HTML export or through the Notion
  API: the tree of pages, text and blocks, links between pages, pictures and
  files, and, through the API, comments, authors and times. Databases become
  pages with a table of their rows. A block that the wiki cannot show keeps its
  text, its source and a link to it. Since Notion does not say who may see a
  page, everything counts as restricted unless the job says that it was open to
  everyone who can read where it goes. See `docs/NOTION.md`.

### Fixed

- An import job now fails after its attempts when a file of its source never
  arrives, instead of trying forever because other files beside it had arrived.

## [1.13.0] - 2026-12-30

### Added

- A Confluence import can carry page restrictions over, when the job asks for it.
  Who may view or edit a page in the source becomes a page restriction here that
  names the accounts and groups that an administrator has connected. It is set
  before the page is written, only tightens on later imports, and a rollback
  takes it back unless it was changed or still protects something.
- Groups that the permissions of a source name are listed under Import jobs,
  where an administrator can connect each one to a group. Nothing is matched by
  name.
- API: `target.mapRestrictions` for import jobs and
  `/api/admin/migration-groups`.

## [1.12.0] - 2026-12-30

### Added

- Bases: a form view. Someone who may edit the Base opens it for the signed-in
  people who can see it, or for anyone with its link, and each answer becomes a
  row with the rights of that person. Forms are rate limited, close after a set
  number of answers, check where an answer is sent from, and take files only
  from signed-in people. A form closes when a property that it asks changes its
  type, when a public form would show a new choice, and when its Base is
  restored.
- Bases: automations that set values, add rows or tell the webhooks of the site
  when a row is added or changed. They act with the rights of the person who
  saved them last, stop at loops, retry, and are in the audit log.
- API: `/api/base-views/:viewId/form`, `/api/forms/:token` and
  `/api/bases/:id/automations`, the webhook event `base.automation.notify`, and
  automations in site and space exports.

### Changed

- The `base_forms`, `base_automations` and `base_automation_runs` tables are
  added when the server starts.
- A restored or imported automation is switched off unless the same one is
  there already.

## [1.11.0] - 2026-12-30

### Added

- Bases: list, gallery, calendar, timeline and chart views next to the table and
  the board. All of them read rows through the same query, with the same filters,
  permissions and limits. A query can ask for the rows that touch a range of
  days, and group dates by day, week, month or year.
- Bases: row templates, one of which can be the default, and a button property
  that sets values and adds rows with the rights of the person who presses it.
- Bases: sub-items and dependencies as two-way relations of a Base with itself,
  refusing changes that would lead a row back to itself.
- Bases: a lock that keeps properties and shared views as they are, in the API as
  in the web interface.

### Changed

- The `base_settings` and `base_templates` tables are added when the server
  starts.
- A CSV export of a Base leaves out button properties.

## [1.10.0] - 2026-12-30

### Added

- Imports from Confluence bring comments with their replies and resolved state,
  inline comments on the words they were about, and, when asked, earlier versions
  of pages with their authors and times. Created and updated times are those of
  Confluence.
- People of a source are listed by name under Import jobs, where an administrator
  can connect each one to an account. Nobody is matched by name or email address.
- A job can import restricted pages, with their files, into a space that only
  administrators can open, instead of holding them back.
- Whiteboards, databases, smart links and app content become pages that say what
  they were and link to the original. Diagram files of draw.io, Gliffy and
  Excalidraw come along as source files.
- Reports list the source and target id, the parent and the order of every item.
- API: `target.restrictedSpace` for import jobs and
  `/api/admin/migration-identities`.

### Changed

- A Confluence HTML export does not say who may see its pages, so all of them now
  count as restricted unless the job says that they were open to everyone who can
  read where they go.
- Links to Confluence pages that not every reader of a page may see keep their
  address in Confluence.
- A first attempt of a job that is interrupted keeps the files it has read.

### Fixed

- Links to Confluence blog posts that name the day lead to the imported post.
- Words of a Confluence page that stand in several elements can no longer form a
  link to a page or file of an import.

## [1.9.0] - 2026-12-30

### Added

- Restrictions: a page, or a page and the pages below it, can be limited to named
  people and groups, each at most as viewer, editor or with full access. A
  restriction only takes access away, and people with full access to the space
  are never held by one. A preview shows what a change does before it is saved,
  and a change that takes away your own access asks first. A move or copy that
  would carry a restriction onto a whole space or onto other pages is refused.
  `docs/PAGE_ACCESS.md` has the tables.
- Administrators and people with full access to a space can check why a person,
  or a visitor, may or may not do something with a page.
- Public links can include the pages below their page. Only published pages
  without restrictions that visitors and the maker of the link may read are
  opened, and pages that move after the link was made are left out.
- Public links have an expiry date, a setting for search engines, and a new
  address on request.
- Public links can be turned off for the whole site, under Spaces in the
  administration.
- API: `/api/page/access` with `preview`, `candidates` and `explain`;
  `PATCH /api/page/share/:token` and `/rotate`; `/api/shared/:token/pages/:id`
  and `/assets/*`; `restrictions` in the site and space exports and imports; and
  `restricted` in the page list.

### Changed

- The pages behind public links ask search engines not to list them, unless the
  link says otherwise. This includes links that exist already.
- Requests through public links, and changes to them, are limited in number.

### Security

- Files of a shared page are served through the link, so a private wiki does not
  have to open them to everybody, and a link opens no other files.
- Watchers are only notified about pages that they may read.

## [1.8.0] - 2026-12-30

### Added

- Tables with merged cells, header rows and columns, column widths and cell
  colours; columns; status labels and dates; emoji and mention tools; link cards
  that readers can load into a frame; Draw.io and Excalidraw diagrams. All are
  Markdown, described in `docs/BLOCKS.md`, and the visual editor changes them
  with the keyboard as well as the pointer.
- The visual editor keeps headings, lists, links and tables of what is pasted
  from web pages, documents and spreadsheets, and says what it left out. It can
  undo and redo its own changes.
- Settings for the Draw.io editor (off by default) and for the sites that pages
  may show in a frame (none by default).
- The licences of the fonts of the Excalidraw editor, served with them as
  `excalidraw/fonts/LICENSE.txt`. Liberation Sans is left out, since the version
  that Excalidraw ships is not under the SIL Open Font License; Assistant takes
  its place.

### Changed

- The server limits what the pages of the web app may frame with a
  `Content-Security-Policy` header. It is not sent while custom head HTML is in
  use.
- The visual editor shows a part that it cannot write back unchanged as its
  Markdown source, and says so.
- Unused-file clean-up keeps diagram files that the history of a page shows.
- The Confluence import writes merged and coloured cells, columns, status
  labels and dates as the wiki's own syntax instead of simplifying them.

### Fixed

- In shared editing, undo takes back your own changes only, not what others
  typed.
- With KaTeX math turned on, saving a page from the visual editor no longer
  rewrites the math. When the site's settings cannot be loaded, the visual
  editor does not let the page be changed, and says why.

## [1.7.0] - 2026-12-30

### Added

- Bases: relation, formula and rollup properties. Relations link rows of one Base
  to rows of another, one-way or two-way. Formulas are read and run by an
  interpreter of their own, with checks and suggestions while they are written.
  Rollups count, total and list what a relation links to. See `docs/BASES.md`.
- Computed values are worked out for each reader from the rows that this reader
  may see, so hidden rows do not show in values, filters, order, groups, totals,
  CSV files or events. The API reports cells without a value in `errors`.
- A relation is listed only for readers who can see the Base it leads to, so
  that the other side of a two-way relation does not tell the name of a closed
  Base. Saving a view keeps what it says about the relations that the saver is
  not shown.
- A mapping of Notion property types, rollup calculations and formulas for a
  later import (`@kawaii-wiki/core`).

### Changed

- The `base_links` table is added when the server starts.
- `base:changed` events are also sent for Bases that link to the one that
  changed, and name the row for new, adopted and released rows too.

### Fixed

- Totals of a Base view gave 0 for numbers below 0.000001.

## [1.6.3] - 2026-12-30

### Security

- On MySQL and MariaDB, paths were compared without regard to accents, capitals
  and the Japanese voicing marks, while the access rules compare characters.
  Somebody with the editor role could make a public link to a page that a page
  rule keeps from them, or to one in a members-only space, by writing its path as
  `téam/a`. SQLite, libSQL, and PostgreSQL are not affected. Upgrade to this
  release: it changes these columns when it starts, and links made with another
  spelling no longer open. It can take a while on a large wiki.

## [1.6.2] - 2026-12-30

### Security

- Shared editing checked the rules against the name of a page as it was written
  in the request, but found the page by other spellings of it too. Somebody with
  the editor role could read, in shared editing, a page that a page rule keeps
  from them, or one in a members-only space, by writing its path with capital
  letters. All releases with shared editing and page rules are affected, and with
  spaces since 1.5.0. Upgrade to this release.

## [1.6.1] - 2026-12-30

### Security

- The small picture of an image could be opened by its own file name by anyone who
  may read files and knows the random name, whatever the access to the image, also
  when the image was in the trash or in a space closed to them. It is now reached
  only through its image.

## [1.6.0] - 2026-12-30

### Added

- Import jobs can bring Confluence spaces in from four sources: the REST API of
  Confluence Cloud, the REST API of Data Center and Server, XML exports and HTML
  exports. Confluence is only read. The source screen shows what each way can and
  cannot bring; see `docs/CONFLUENCE.md`. Tested with made-up data only, not
  against a real Confluence.
- Pages in the Confluence storage format or ADF are converted to Markdown:
  headings, lists and tasks, tables, panels, code, links, attachments, mentions
  and the common macros. A macro that cannot be converted stays on the page with
  its settings and source, and is named in the report. Comments and earlier
  versions of pages are not imported.

## [1.5.0] - 2026-12-30

### Added

- Spaces: a name, an owner, members and settings for the first part of page
  paths, which keeps its meaning and its addresses. A space is open to the site
  or for members only, its members can read, edit or manage it, and it can exist
  without pages. `docs/SPACES.md` has the table of what each role allows.
- Spaces can be archived, deleted, restored, removed for good, put in order, and
  exported and imported with their comments and Bases. The last person who can
  manage a space cannot be removed.
- Closing a space to the site turns its public links off, unless whoever does it
  keeps them on. Its files and the versions of its pages stay with it.
- Personal spaces, which nobody but their owner can see, administrators included.
  They are off after an upgrade; administrators turn them on under Spaces.
- Pages can be moved and copied together with the pages below them. A preview
  shows what becomes of links, readers, public links and rows of Bases.
- API: `/api/spaces`, `subtree` for moving and copying pages, `/preview` for both,
  `path` for uploads, `spaces` and `personalSpaces` in the site export, the event
  `access:changed`, and `space.*` for webhooks and automation rules.

### Changed

- A page that moves loses its public link, also within a space.
- Import jobs leave archived, deleted and personal spaces alone. The files of an
  import into a members-only space belong to that space.
- A change to somebody's access reaches their open pages and shared editing within
  seconds.

### Fixed

- A page that was moved away, or that the reader may no longer see, does not stay
  on the screen.

### Security

- A public link opens only the page that was shared. Before, it opened whatever
  page came to its path after the page was moved or deleted for good, without
  signing in. Links that were left behind this way open nothing after the upgrade.

## [1.4.0] - 2026-12-30

### Added

- Import jobs (Admin → Import jobs): check a source, preview every change, import
  in the background, and roll back. Jobs go on after a restart and can be
  cancelled and resumed. The first source is a ZIP archive of Markdown files. A
  newer version of an archive updates the pages of the import that an
  administrator chooses.
- A report for each import (web page, CSV, JSON) that names what was simplified,
  left out or failed.
- A contract and a test harness for further import sources, described in
  `docs/MIGRATION.md`.
- Settings `KAWAII_WIKI_MIGRATION_*` for limits, retention, private networks and
  the encryption of credentials.
- `origins` for each page in `GET /api/export/site`, accepted by
  `POST /api/import/site`.

## [1.3.0] - 2026-12-30

### Added

- Comments on a part of a page: a heading, paragraph, list item, table, code
  block, embed, or selected words. A thread stands beside its text, takes
  replies, can be resolved and opened again, and has a link for each comment.
- Comments follow their text through every change of the page, also in shared
  editing. When the text is gone, the thread is listed with the words it was
  about, and can be attached to another place.
- `@` offers people and pages in comments and in all editors, and only those
  that the writer may see. A chosen mention means exactly one of them.
- Comments can be read, answered, and written beside the text in the editors.
  An unsent comment is still there after the page is saved.
- Site backups, and the MCP tools `list_comments` and `add_comment`, include
  threads and quotes.

### Changed

- `id:` with a single word in a callout, or in another fence with fields, names
  the block and is no longer shown as text.
- Changing comments has a limit of 10 a minute, apart from the one for new
  comments.
- `@name` notifies somebody only when it means exactly one person who may read
  the comments.

### Security

- A page rule or a grant that denies `comment:read` applies everywhere. Only the
  MCP server looked at it, while the web app, the API, and the search still
  showed the comments. Visitors see comments as before where no rule about them
  says otherwise.

### Fixed

- `@name` before a full stop is recognised as a mention.
- The visual editor no longer takes underscores inside words and addresses, as
  in `max_retries`, for emphasis, which could break a link later in the line.

## [1.2.1] - 2026-12-30

### Security

- Someone who can no longer read a page can no longer edit, resolve, or delete
  the comments on it.
- The `author` filter of the search matches names and ids, no longer e-mail
  addresses, which it let others find out bit by bit.
- The comments of pages that show none are no longer found by searching. Pages
  that had their comments switched off before this version are covered after
  their next change, or after the search index is rebuilt.
- Creating or moving a page onto one that the person may not know of no longer
  says that it is there.
- Files in the trash are served only to administrators, who can restore them.

### Fixed

- On MySQL, pages longer than 64 KiB (about 20,000 Japanese characters) can be
  saved. Existing databases are widened when the server starts.
- A file with a name in Japanese, or in another script, is downloaded under that
  name.

## [1.2.0] - 2026-12-30

### Added

- Bases: tables whose rows are pages, with typed properties, table and board
  views, filters, sort orders, groups and totals, and a block that shows a view
  in the text of any page. `docs/BASES.md` describes them.
- The rows of a view can be saved as CSV, and a CSV file can be imported after
  its columns are matched and checked.
- Webhooks are told of changes to a Base (`base.*`), and automation rules can
  start on `base.row.create` and `base.row.update`.

### Changed

- `GET /api/pages` still lists the pages that are rows; the web app leaves them
  out of its navigation with `rows=exclude`.

### Fixed

- A request that is cut off while the page loads, or while the server restarts,
  no longer signs the reader out. Only a refusal by the server does.

## [1.1.0] - 2026-12-30

### Added

- An MCP server at `/api/mcp`: assistants and scripts can search, read, and
  change the wiki, each within the rights of the person whose key they use.
  `docs/MCP.md` lists the tools and shows how to connect.
- Personal API keys on the profile page, with chosen scopes, an expiry date,
  and a secret that can be replaced. Administrators see and revoke them under
  Security.
- Search finds the text of PDF and DOCX attachments that the reader may
  download. It shows where the words are, and filters by pages, attachments,
  and file type. The text is read in the background, in a process with limited
  time and memory; `KAWAII_WIKI_ATTACHMENT_TEXT=false` turns this off. See
  `docs/CONFIGURATION.md` for the limits.
- Admin → Attachment text shows which files could not be read and why, and
  reads them again.
- Pages can be submitted for review, approved by other people, and shown as
  verified. An approval names one revision and ends when the text changes.
- Review policies by path set the reviewers, the number of approvals, whether
  authors may approve their own changes, how long an approval lasts, and when
  people are reminded.
- "Waiting for my review" in the account menu, and an overview of stale and
  unverified pages for administrators.
- Webhook and automation events for reviews (`page.review_*`), and the
  permission `page:review`, which editors and administrators have.
- Site exports contain reviews. Imported ones are shown with their origin and
  never verify a page.

### Changed

- `GET /api/search` also returns attachments, as hits of the kind `asset`.
  `type=page` leaves them out.
- Unknown addresses below `/.well-known/` answer 404 instead of the web app.

### Fixed

- Pages that a reader may not see no longer change the number of search
  results, and no longer push readable ones out of the list.
- Page rules for writing comments are applied.
- Short searches in titles no longer match the text of pages on SQLite.
- A file that is restored from the trash is back on the pages that use it.
- Archiving, moving, and deleting a page always give it a newer `updatedAt`.
- Titles and names that look like a date appear as they were written.
- Links in notices, the history, and the sign-in page have the accent colour
  again.
- On narrow screens with large text, all buttons of the header stay within the
  screen, and its link to the start page has a name for screen readers.

## [1.0.39] - 2026-12-29

### Changed

- Editing a page opens with the text on the first screen. Attachments follow
  below it, and the page settings are a step of their own that the browser's
  back button leaves without losing the draft.
- The title of a page has the whole width, with the actions below it. Headings
  in the text are not larger than the title.
- Inline code and quotations appear without added marks, and quotations are no
  longer slanted.

### Fixed

- Text, code, controls, and focus rings reach the WCAG AA contrast in every
  theme preset, light and dark, with any accent colour. A chosen accent is
  lightened or darkened where it is used for text.
- The search page has a heading, and its results are plain options for screen
  readers. The comparison in the page history scrolls by keyboard.
- The links to the documentation open the documentation again.

## [1.0.38] - 2026-12-29

### Added

- People connected to different server instances can edit the same page
  together, on SQLite, PostgreSQL, and MySQL. The instances share the editing
  session through the database, which gains two tables at startup. On libSQL a
  session stays within one instance.
- Shared editing continues after a server restart, including edits that were
  not saved yet.
- `fields=summary` on the page list, popular pages, and profile routes leaves
  out the text of the pages.

### Changed

- The web app lists pages without loading their text, and shows wikis of more
  than 1,000 pages completely.
- What the server refuses is explained in the interface language, in English
  and Japanese. A wrong password says so instead of asking you to sign in.

### Fixed

- Pages with a non-ASCII path can be downloaded and printed.
- Drafts, restricted pages, and pages of a private wiki can be downloaded and
  printed by the people who may read them.
- Exported HTML names its language.
- A shared editing session no longer ends when a manual save and an autosave
  happen at the same moment.

## [1.0.37] - 2026-12-29

### Security

- Draft, scheduled, archived, and access-restricted pages no longer appear to
  people who cannot open them. Feeds, the sitemap, page HTML, recent changes,
  asset usage, realtime events, notifications, and page copies now follow the
  same rule as the page itself. A page you may not see answers like a missing
  one. Update public wikis that hold drafts.
- In a private wiki, assets need a signed-in reader.
- Joining a shared editing session needs permission to edit the page, and
  moving a page needs permission for its destination.

### Added

- The whole interface is available in English and Japanese. A further language
  is one catalog file and one registration.
- `PUT /api/page` accepts `expectedUpdatedAt` and answers `409` when the page
  has changed since that version.
- Git files and Markdown downloads carry `status` (unless the page is
  published) and `publishAt`.

### Changed

- Buttons name the action they perform, and saving sends only the fields that
  were edited.
- Unknown API routes answer `404`, and unreadable request bodies answer `400`.
- Moved to TypeScript 6, mermaid 13, and current releases of the other
  dependencies.

### Fixed

- Two people saving the same page no longer overwrite each other silently, on
  SQLite, libSQL, PostgreSQL, and MySQL.
- Shared editing survives a lost connection. It no longer doubles the text, and
  when someone changes the page elsewhere, the editor keeps your text and
  continues on your own instead of dropping later edits.
- Git: pages with Japanese and other non-ASCII names are imported and renamed;
  a conflict is reported and undone instead of committing and pushing its
  markers; a save no longer hides commits by others from the next import;
  `toc: false` is kept.
- With Git as the source of truth, a restart no longer publishes drafts or
  rewrites every page.
- Webhook deliveries are sent once, and deliveries of a disabled subscription no
  longer hold up the others.
- Watchers get one unread notification for a series of edits to a page.
- The review date in the editor shows the day that was chosen in every time zone.

## [1.0.29] - 2026-07-12

### Changed

- Moved active/trash page listing, redirect listing, revision history,
  contributor aggregation, and recent-change pagination behind an asynchronous
  driver-neutral page-read repository.
- Derived spaces, graph, backlinks, labels, broken links, and calendar events
  from asynchronously loaded active-page records in the service layer.
- Converted page/search/system/export HTTP reads and Git synchronization to
  await remote-capable page reads.
- Preserved the existing synchronous atomic page-write path for the next
  migration slice.

### Tests

- Added shared SQLite and libSQL page-read contract coverage for lifecycle and
  path ordering, stable revision tie-breaks, cursors, redirect ordering,
  author joins, and contributor aggregation.

## [1.0.28] - 2026-07-12

### Changed

- Split the database-neutral search facade and query parser from the
  SQLite-specific FTS5 adapter.
- Moved FTS schema rebuilds, raw search statements, supplemental comment and
  asset indexing, and page-asset reference SQL under the database adapter
  boundary.
- Removed database, schema, Drizzle, and migration imports from the production
  search and asset-reference services.
- Routed service composition and the search reindex command through the
  explicit SQLite FTS adapter while preserving current synchronous page-write
  behavior ahead of the page repository migration.

### Tests

- Added shared SQLite and libSQL FTS adapter contract coverage for page,
  comment, and asset indexing, ACL filtering, tokenizer status and rebuilds,
  Japanese short queries, and index removal.

## [1.0.27] - 2026-07-12

### Changed

- Moved site-setting load and atomic batch upsert behind an asynchronous
  driver-neutral repository.
- Added a startup readiness barrier that loads persisted settings before HTTP
  handlers use the synchronous public-settings cache.
- Serialized setting updates and converted setup, admin, and official-docs
  call chains to await remote-capable persistence.
- Removed database and schema imports from the settings service.

### Tests

- Added shared SQLite and libSQL settings contract coverage for initial reads,
  inserts, updates, timestamps, and preservation of untouched keys.
- Kept the full HTTP suite green across setup, runtime policy, appearance,
  Markdown feature, and localization settings.

## [1.0.26] - 2026-07-12

### Changed

- Moved asset metadata listing, lookup, usage references, access paths, and
  trash lifecycle mutations behind an asynchronous driver-neutral repository.
- Converted asset routes, site export, and search refresh call chains to await
  remote-capable asset persistence.
- Removed database, schema, and Drizzle imports from the asset service while
  retaining permission checks, validation, normalization, and view mapping in
  the service layer.

### Tests

- Added shared SQLite and libSQL asset contract coverage for ordering, folder
  filters, active/deleted lookup, metadata mutation, page references, access
  paths, and deletion.

## [1.0.25] - 2026-07-12

### Changed

- Moved automation rule CRUD, priority ordering, enabled selection, and event
  page-context lookup behind an asynchronous driver-neutral repository.
- Removed database, schema, and Drizzle imports from the webhook composition
  and automation services while retaining condition matching and page actions
  in the service layer.
- Converted automation admin routes and event publication to await
  remote-capable persistence.

### Tests

- Added shared SQLite and libSQL automation contract coverage for page lookup,
  rule ordering, enabled filtering, updates, deletion, and missing records.

## [1.0.24] - 2026-07-12

### Changed

- Moved webhook delivery lookup, enqueue, state updates, status-filtered
  listing, and due-retry selection behind an asynchronous driver-neutral
  repository.
- Removed database, schema, and Drizzle imports from the webhook delivery
  service while preserving signed delivery, redirect validation, retry policy,
  and response-size limits.

### Tests

- Added shared SQLite and libSQL webhook delivery contract coverage for
  ordering, status filters, due selection, attempt limits, updates, and missing
  lookups.

## [1.0.23] - 2026-07-12

### Changed

- Moved webhook subscription lookup, ordered listing, enabled-event selection,
  creation, update, and deletion behind an asynchronous driver-neutral
  repository.
- Converted webhook subscription routes, delivery name resolution, retries,
  and event publication to await remote-capable subscription persistence.
- Removed database schema types from the shared webhook validation helpers.

### Tests

- Added shared SQLite and libSQL webhook subscription contract coverage for
  ordering, enabled filtering, missing lookup, updates, and deletion.

## [1.0.22] - 2026-07-12

### Changed

- Moved admin statistics, revision retention, page and audit listing, group
  membership reads, and user mutations behind an asynchronous driver-neutral
  repository.
- Converted admin service and HTTP call chains to await remote-capable
  persistence while retaining permission, validation, and last-admin policy in
  the service layer.

### Tests

- Added shared SQLite and libSQL admin contract coverage for counts, history
  byte totals, atomic revision deletion, filters, pagination, memberships, and
  user mutations.

## [1.0.21] - 2026-07-12

### Changed

- Moved active-page comment context, comment CRUD, author-name joins, and
  mutation result reporting behind an asynchronous driver-neutral repository.
- Converted comment routes and comment/search/notification call chains to await
  remote-capable persistence.
- Kept permission policy, body validation, and mention extraction in the
  service layer.

### Tests

- Added shared SQLite and libSQL comment contract coverage for active pages,
  ordered author joins, anonymous authors, updates, resolution, deletion, and
  missing-row mutation reporting.

## [1.0.20] - 2026-07-12

### Changed

- Moved notification listing/read state, page visibility context, mention-user
  lookup, notification insertion, and page watchers behind an asynchronous
  driver-neutral repository.
- Converted notification routes and page/comment side effects to await
  remote-capable persistence.
- Made watcher path moves atomic while merging conflicting destination watches.

### Tests

- Added shared SQLite and libSQL notification contract coverage for ordering,
  limits, scoped read state, context lookup, watcher moves, conflicts, and
  cleanup.

## [1.0.19] - 2026-07-12

### Changed

- Moved link-preview and YouTube RSS cache lookup/upsert persistence behind an
  asynchronous driver-neutral repository.
- Removed database, schema, and Drizzle imports from the link-preview service
  while keeping URL validation, SSRF protection, fetching, and parsing in the
  service layer.

### Tests

- Added shared SQLite and libSQL link-preview repository coverage for cache
  misses, inserts, and complete conflict-update replacement.

## [1.0.18] - 2026-07-12

### Changed

- Moved page-view analytics increments, lookup, summary, and popularity queries
  behind an asynchronous driver-neutral repository.
- Preserved buffered view aggregation while converting flush, page insight,
  admin summary, and popular-page call chains to await remote-capable
  persistence.
- Replaced the page-view helper's database schema type with the shared
  driver-neutral page record contract.

### Tests

- Added shared SQLite and libSQL analytics contract coverage for atomic batch
  increments, totals, ranking, cutoffs, and deterministic limits.

## [1.0.17] - 2026-07-12

### Changed

- Introduced a driver-neutral page record contract and moved page-share lookup,
  creation, expiry checks, and revocation behind an asynchronous repository.
- Removed database/schema imports from the page-share service and converted
  share administration, public share resolution, and static SEO rendering to
  await remote-capable persistence.
- Made share revocation idempotent in the adapter.

### Tests

- Added shared SQLite and libSQL page-share contract coverage for active page
  lookup, expiration, duplicate-token normalization, and revocation.

## [1.0.16] - 2026-07-12

### Changed

- Moved API-key listing, lookup, creation, revocation, and usage tracking behind
  an asynchronous, driver-neutral repository and removed database/schema
  imports from the API-key service.
- Made API-key revocation idempotent and guarded usage timestamps with an
  active-and-unexpired conditional update so a concurrent revocation cannot
  authenticate a stale lookup.
- Converted API-key administration HTTP routes to await remote-capable
  persistence.

### Tests

- Added shared SQLite and libSQL API-key contract coverage for ordered listing,
  hash lookup, duplicate normalization, usage tracking, expiry, and revocation.

## [1.0.15] - 2026-07-12

### Changed

- Moved TOTP user-factor and recovery-code persistence behind an asynchronous,
  driver-neutral repository and removed database/schema imports from the TOTP
  service.
- Made TOTP enablement plus recovery-code issuance atomic, and kept recovery
  codes single-use through compare-and-set consumption.
- Converted TOTP setup and disable HTTP call chains to await remote-capable
  persistence.

### Tests

- Added shared SQLite and libSQL TOTP contract coverage for secret setup,
  atomic enablement, recovery-code replacement/consumption, and disable cleanup.

## [1.0.14] - 2026-07-12

### Changed

- Moved passkey credentials and WebAuthn challenges behind an asynchronous,
  driver-neutral repository and removed database/schema imports from the
  passkey service.
- Made WebAuthn challenge consumption atomic and single-use, and protected
  authentication counter updates with compare-and-set persistence.
- Converted passkey list, presence, deletion, registration, and login call
  chains to await remote-capable user and credential repositories.

### Tests

- Added shared SQLite and libSQL passkey contract coverage for credential CRUD,
  duplicate normalization, challenge expiry/single-use behavior, and guarded
  authentication counter updates.

## [1.0.13] - 2026-07-11

### Changed

- Moved OIDC login state persistence behind an asynchronous, driver-neutral
  repository and removed database/schema imports from the OIDC service.
- Made OIDC state validation and one-time consumption atomic so concurrent
  callbacks cannot replay the same login state.

### Tests

- Added shared SQLite and libSQL OIDC state contract coverage for provider
  isolation, expiry cleanup, and single-use consumption.

## [1.0.12] - 2026-07-11

### Changed

- Moved authorization groups, memberships, grants, and page rules behind an
  asynchronous, driver-neutral repository contract.
- Converted principal assembly, role-group synchronization, anonymous page
  policy checks, and admin authorization routes to await remote-capable
  persistence.
- Kept default policy initialization and exclusive role-group membership
  updates atomic inside the SQLite/libSQL adapter.

### Tests

- Added shared SQLite and libSQL authorization repository coverage for
  idempotent defaults, group membership counts, role synchronization, duplicate
  normalization, and page-rule persistence.
- Re-ran authorization-sensitive HTTP coverage for pages, search, feeds,
  assets, OIDC, registration, setup, realtime, and admin role changes.

## [1.0.11] - 2026-07-11

### Changed

- Moved external authentication accounts and password/email recovery tokens
  behind asynchronous, driver-neutral repository contracts.
- Made external-user creation plus account linking atomic, and made recovery
  token validation, user mutation, and one-time consumption atomic.
- Converted email verification and all related service/HTTP call chains to
  await remote-capable persistence.

### Tests

- Added shared SQLite and libSQL contract coverage for external account
  creation/relinking, password resets, email verification, one-time token
  consumption, expiry cleanup, and user updates.

## [1.0.10] - 2026-07-11

### Changed

- Moved user persistence behind the asynchronous cross-database repository
  boundary and propagated async lookups through registration, login, profiles,
  realtime authentication, seeding, and Git mirror attribution.
- Normalized duplicate-email persistence failures into a driver-neutral error
  instead of leaking SQLite/libSQL constraint details into the user service.

### Tests

- Added shared SQLite and libSQL user repository contract coverage for count,
  lookup, insert, update, and duplicate-email behavior.

### Fixed

- Removed the duplicate Admin view authentication redirect so the router's
  authoritative admin guard cannot race component mounting on direct loads.

## [1.0.9] - 2026-07-11

### Fixed

- Made authoritative Git startup re-import every tracked Markdown page, restore
  matching archived paths, publish Git-reviewed pages, and refuse to reconcile
  an empty repository so a partial first sync cannot hide an entire wiki.

## [1.0.8] - 2026-07-11

### Changed

- Began the cross-database repository migration from issue #363 with
  asynchronous, driver-neutral contracts for user preferences and page
  templates.
- Kept concrete Drizzle queries below the SQLite/libSQL adapter boundary and
  made multi-preference updates transactional.

### Tests

- Added shared repository contract suites that run against both in-memory
  SQLite and libSQL.

## [1.0.7] - 2026-07-11

### Added

- Git source-of-truth mode, which waits for the configured content repository
  at startup and reconciles database-only pages.
- Page comment policies for hidden, read-only, signed-in, group-only, and
  rate-limited anonymous posting.
- Direct page attachments, a localized shared file picker, and visual
  regression tests for the Minimal theme and core page layout.

### Changed

- Centered and simplified the header, compacted page graphs, clarified display
  settings and staged two-factor login, and redesigned redirect management.
- Made `kawaii-wiki/kawaii-wiki.ts-doc` the authoritative Markdown source for the
  deployed documentation site.

### Fixed

- Restored confirmation buttons removed by production CSS extraction and made
  page action menus close on outside click and Escape.
- Fixed page-tree icon clipping, duplicate New page symbols, and native English
  file inputs on Japanese screens.

## [1.0.6] - 2026-07-11

### Fixed

- Prevented late editor initialization from clearing a title entered immediately
  after opening the new-page settings screen.

## [1.0.5] - 2026-07-11

### Changed

- Replaced the legacy purple triangle with a compact rose sparkle mark and a
  matching favicon, and changed the default accent to an accessible rose.
- Unified tags, search states, page-tree selection, graph highlights, and other
  branded UI states around the configurable accent instead of hardcoded violet.
- Reworked the active page treatment from a heavy left stripe to a subtle
  outlined surface.
- Split page creation and editing into focused settings and content views,
  collapsed page appearance/path/template controls by default, and replaced
  full template previews with a compact picker.
- Added Japanese built-in template content, localized page status badges, a
  Japanese Core package guide, and explicit language labels for English
  repository-source documentation.

### Fixed

- Restored readable foreground colors for plain text inside highlighted code
  blocks on light themes.

## [1.0.4] - 2026-07-11

### Added

- Searchable page and template lists, a collapsible Recent section, persistent
  sidebar visibility/density controls, and a desktop sidebar toggle.
- Localized template names and Japanese administration labels for appearance,
  policy, import, redirects, and custom templates.
- SSH client support in the production image so Git mirrors can use writable
  GitHub Deploy Keys without embedding access tokens in remote URLs.

### Changed

- Reworked the administration layout to use the available content width,
  remove the redundant page sidebar, enlarge navigation text, and make cards,
  forms, API badges, exports, and tables responsive.
- Simplified page reading controls, hid graphs by default, removed duplicate
  article headings and internal documentation labels, improved page-tree icons
  and hierarchy, and kept the configured wiki title visible as the primary
  brand.

## [1.0.3] - 2026-07-11

- Build architecture-independent web assets and typecheck on the native build
  platform so multi-architecture Docker releases do not compile the frontend
  under slow CPU emulation.

## [1.0.2] - 2026-07-11

### Added

- Bundled official documentation for users, administrators, operators, and
  developers, plus an admin installer and a maintenance command for docs sites.
- A searchable, categorized administration sidebar, REST/OpenAPI status panel,
  Git setup guidance, and a persistent graph visibility preference.
- A Docker Compose setup and a secure Docker entrypoint that generates and
  persists the JWT secret when one is not supplied.

### Changed

- Simplified the README into a Docker-first entry point and moved detailed
  product, deployment, backup, configuration, and development guidance into the
  deployed documentation wiki.
- Made the configured wiki title the primary brand, clarified view/edit modes
  and navigation labels, replaced ambiguous emoji controls with accessible SVG
  icons and tooltips, and consolidated secondary page actions.
- Contained header, page rail, graph, tables, menus, and admin navigation at
  narrow viewport widths.

## [1.0.1] - 2026-07-11

- Updated frontend dependencies and GitHub Actions without changing the public
  product or API contract.

## [1.0.0] - 2026-07-11

### Added

- OpenAPI/Scalar documentation, a written 1.x API stability contract, schema
  migration versions, old-database migration coverage, and upgrade/rollback
  guidance.
- Production browser smoke tests, container smoke tests, linting, dependency
  audits, Dependabot, multi-architecture GHCR images, and floating semver tags.
- DB-aware container health checks, non-root runtime operation, configuration,
  backup, security, and contribution documentation.

### Changed

- Webhook delivery is queued, bounded, timeout-protected, redirect-validated,
  and pinned to its validated DNS address.
- Search, asset reference tracking, graph loading, revisions, recent changes,
  exports, realtime refresh, and editor bundling are bounded or batched.
- Core setup, search, page error, mobile navigation, tree controls, and Japanese
  localization flows have been polished for the 1.0 release.

### Security

- Fixed email-verification migration bypass, required-2FA passkey bypass,
  cross-endpoint page ACL leaks, private asset reads, predictable JWT signing,
  share-token logging, presence spoofing, and login timing enumeration.
- Added SQLite contention handling and typed conflict responses for concurrent
  unique-key races.

## [0.5.0] - 2026-07-06

- Completed the pre-1.0 feature and accessibility audit, including first-run
  setup, OIDC/passkeys/TOTP, assets, automation, realtime collaboration, runtime
  branding, responsive navigation, and deployment documentation.
