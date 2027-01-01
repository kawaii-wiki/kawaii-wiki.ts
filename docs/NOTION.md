<!-- i18n: language-switcher -->
[English](NOTION.md) | [日本語](NOTION.ja.md)

# Import from Notion

Two kinds of [import job](MIGRATION.md) bring pages from Notion into the wiki:
the ZIP file that Notion's export gives, and the Notion API. An import only reads
Notion. An administrator can also [send a Base to Notion](#send-a-base-to-notion).

None of this was tried against a real Notion workspace or a real export. The
importers follow the descriptions that Notion publishes, and are tested with
data made for the tests. Read [what is not verified](#not-verified), and check
the preview and the report before you rely on an import.

## Choose a source

| Source | Use it when | What it lacks |
| --- | --- | --- |
| Notion (API) | You can create a connection in the workspace | Who may see a page, earlier versions, resolved comments, comments on single blocks |
| Notion export (ZIP) | You cannot, or you want to keep what you imported as a file | All of the above, all comments, authors, dates, and which values Notion computed |

The admin page shows this table of what each source brings before you create the
job.

## Who may read the imported pages

Neither the API nor an export says who may see a page. So every page and file
counts as **restricted**, and the import job asks **Who may read the imported
pages**:

- **Put them in a space that only administrators are in**: the job's
  [space for restricted content](MIGRATION.md#spaces).
- **Everyone who can read where the pages go**: only when those people may see
  everything in the import.

A job made over the HTTP API with neither holds every page back until an
administrator includes it.

Choosing everyone also copies what Notion shows on one page but keeps elsewhere:

- the values of formulas and rollups (API and HTML export),
- the values in a view of a database that a page of an HTML export shows.

Otherwise such a view lists its rows by title only. The values of a row
of a [database](#databases) are its own: they come only when its page comes.

Text of a [synced block](#synced-blocks) is never copied to another page over
the API, whatever the choice.

An export does not mark synced blocks. What it writes on a page is imported as
the text of that page, also when the original stands on another one, whoever
may read it.

A page that you include one by one still shows the titles of the pages that it
links to. A Markdown export does not say which values Notion computed, so the
row holds all of them as they are.

## Notion API

1. In Notion's [developer portal](https://app.notion.com/developers/connections),
   create an internal connection. Give it **Read content**, and if you want
   comments and names, **Read comments** and **Read user information** (without
   email addresses). It needs no other capability.
2. Add the connection to the pages to import: **•••** → **Add connections**. It
   also reads the pages below them.
3. Create the job in **Admin → Import jobs**.

| Field | Value |
| --- | --- |
| Token of the Notion connection | The token of the connection. It is kept encrypted and deleted when the job is done |
| Addresses or IDs of pages and databases | The top pages to import, up to 50, separated by commas. Empty: everything that the connection can read |
| Everyone who can read … | See [above](#who-may-read-the-imported-pages) |

The importer uses the API version `2026-12-01`, keeps to Notion's average of
three requests per second (or the operator's lower limit), and waits as long as
`Retry-After` says when Notion answers that it is busy. It reads lists page by
page. Addresses of files that Notion holds work for an hour; the importer
fetches each file right after it reads the page, and asks for a new address
when one has expired.

The check reads every page once, without the files, to count what there is and
to say what will be missing. A large workspace takes a long time: at three
requests per second, a page with few blocks takes about two seconds, and the job
reads it again when you preview the changes.

Without addresses, the pages come from Notion's search, which its documentation
calls incomplete. The check counts the pages that the search finds but no page
or database holds; add their addresses to import them.

## Notion export

In Notion, choose **•••** → **Export** on the top page (or in the workspace
settings), then **Markdown & CSV** or **HTML**, with all content, subpages, and
folders for subpages. Upload the ZIP file as it is. A large download is one ZIP
that holds several; the importer opens them. When one of them is larger than 256
MiB and compressed, unpack the download and pack all parts into one ZIP. A
compressed part is unpacked into the temporary folder of the server (`TMPDIR`),
which needs that much free space while the job reads it.

Notion puts its ID at the end of every file name. The importer keeps it to match
pages and to resolve links, and takes it out of the title and the path. It reads
the title from the page itself, since file names are cut short.

HTML holds more than Markdown: covers, icons, columns, colours of callouts, and
the types of properties. Use it when those matter.

To import a newer export of the same pages, choose the earlier job under **Newer
version of**. Otherwise it counts as another source.

## What becomes what

| Notion | Wiki |
| --- | --- |
| Page, subpage | Page below the same page |
| Icon | The emoji; a picture as icon is left out |
| Cover | Cover picture |
| Headings, text, bulleted and numbered lists, to-dos, quotes, dividers | The same |
| Bold, italic, strikethrough, inline code, links | The same; underlining and colours are left out |
| Toggle, toggle heading | A folded section shown open; a heading with its content below |
| Callout | A box of the closest kind, with its emoji as title |
| Code | Code block; `mermaid` stays a diagram |
| Equation | TeX; it is drawn when the math feature is on |
| Table, column list | Table, columns with their widths |
| Tabs | Tabs; one below the other when their text holds headings |
| Image, file, PDF, video, audio that Notion holds | File of the wiki; types that the wiki does not allow, such as video and audio, are reported as failed |
| Image, video or file from elsewhere | Stays where it is, shown or linked |
| Bookmark, link preview, embed | Card with the link |
| Synced block | API: a [synced block](#synced-blocks) that shows the original. Export: what it writes on each page |
| Mention of a page, link to a page | Link to the imported page |
| Mention of a person, date | The name as text, the day |
| Database, data source | A page that holds a [Base](BASES.md); the rows are pages below it ([databases](#databases)) |
| Table of contents, breadcrumb | Left to the wiki |
| Meeting notes | Summary, notes and transcript under headings; no recording |
| Template button | What it would add |
| Anything else | A box that says what it was, with its text, its source and a link to it in Notion |

Text of Notion can never become a link, a mention, HTML or a macro of the wiki
by itself: only the links that Notion says are links do.

Comments of a page come with their replies (API). Notion gives only comments
that are not resolved, and only those on the page as a whole. Who wrote a page
or a comment is listed under [People in imports](MIGRATION.md#people-and-their-names);
nobody is matched to an account by name.

## Databases

A database becomes a page with its description, and each of its data sources a
[Base](BASES.md) on that page. The rows are pages below it, and what Notion
keeps as their properties are the cells of the Base. Who may read the page may
read the Base; a row is shown to those who may read the page of the row.

A row gets values only when its page is imported. A page that is held back is no
row, and nothing of its values is in the Base. A relation names only rows that
are imported; the report lists the others by their Notion IDs.

### Properties

| Notion | Base |
| --- | --- |
| Title | Title of the page |
| Text | Long text |
| Number | Number; commas, percent and currencies stay |
| Select, multi-select, status | The same, with options, colours and the three groups of a status |
| Date | Date; a time of day keeps its time zone |
| Person | Person. Only people that you [connected to accounts](MIGRATION.md#people-and-their-names) are in the cells |
| Files & media | Files. Files stay listed on the page of the row too; a link to elsewhere stays only there |
| Checkbox, URL, email, phone | The same |
| Created time, last edited time | A date with what Notion recorded |
| Created by, last edited by | Text with the name |
| Relation | Relation; a two-way relation stays two-way when both databases are imported |
| Formula | A formula, when it can be written with the [functions here](BASES.md#formulas) |
| Rollup | A rollup, when its relation and calculation exist here |
| ID, place, verification | Text |
| Button, and kinds that are not known | Left out, and reported |

A formula or rollup that cannot be made here becomes a column of text with what
Notion showed, when you chose that everyone may read the pages. Otherwise it
is left out. Either way the report says so: it is not restored.

What this wiki has no counterpart for is kept with the import as Notion
describes it, and the JSON report of the job shows it under `opaque`.

### Views

The API gives the saved views of a database. Table, board, list, gallery,
calendar, timeline and bar, column and line charts become views, with their
filters, sorting, visible columns and widths, grouping, date properties and
cover. The report names the settings that do not come:

- A filter that cannot be said here as a whole is left out, so that a view does
  not show fewer rows than it did.
- "Past month" and "next month" become the past and next 30 days.
- Form, map, dashboard and custom views, and donut and number charts, are not
  made. The JSON report shows what Notion says of them.

Automations of a database cannot be read from the API, and templates and forms
are not imported. Make them again in the [Base](BASES.md#automations).

### From an export

An export holds the name of each property and what each row shows, not the kind
of the property or the views. Columns in which every value is a number, a
checkbox, a day, an address or a link to rows of one database become those
kinds. When you chose that everyone may read the pages, a column in which up to
20 short values repeat becomes a selection of them; a selection shows its
options to all who read the database, so otherwise it stays text. An
option comes with a row that has it, so a row that you leave out names none. All
other columns are long text. Change a kind in the Base when it was taken wrong.

Rows come in the order of the table. Each row gets its values from its own page,
not from the table of the database. Rows that the table names and that have no
page are not imported.

### Check what arrived

The check before the import counts the databases. The page of the job then lists
them above everything else: for each, how many rows it has, which column becomes
the title and what kind each other column becomes, and, after the import, a link
to it and how many rows it holds. The JSON report of the job has, for each database, the number of rows in Notion and in the Base, and for every
property and view its key in the source and its ID here. Each row is a page of
the report with its Notion ID and its ID here. Notion gives at most 10,000 rows
of one data source to a query.

## Import again

Pages and files are matched by their Notion ID, so running a job again writes
only what changed. The jobs' [rules for existing pages](MIGRATION.md#pages-that-exist-already)
apply: a page that somebody edited in the wiki stays unless the job says
"Replace". Pages in the trash of Notion are not imported. Archived pages get the
status "outdated". A page that an earlier import brought and that Notion no
longer gives stays in the wiki, and the job's log names it.

A later import writes a cell only where nobody changed it here since the last
import, or where the job says "Replace". It does not change the kind of a
property; a value that does not fit the kind it has here leaves the cell as it
is. A row, property or view that was removed
here stays removed. New rows, properties, options and views come; properties
and views that exist are not renamed or changed.

A [decision about a conflict](MIGRATION.md#pages-that-exist-already) is about the
page of a row. **Take what the source has** takes its cells as well, also those
changed here before the decision; a cell that is changed after it stays. **Keep
what is here** keeps the text, and the cells follow the rule above: only those
that nobody changed are brought up to date. A file that did not come this time,
because it is held back, was deleted here or failed, takes no file out of a cell.

When a job runs again after a failure or a stop, the cells that an earlier attempt
dealt with follow the rule above, also in a job that says "Replace": what was
changed in between stays.

A rollback keeps what was changed here. Changing the kind of a column rewrites
its cells, so every row then counts as changed: the database, its rows and their
pages stay.

To import again after a rollback, continue that import too. An import that does
not continue it is another source: where a page still holds the table of the same
database, no second table is made on it, and the rows that such a job brings are
pages without values. The preview says so before anything is written.

An export and the API are different sources: importing the same pages both ways
does not update them, and the pages of the first import are in the way.

## Synced blocks

Over the API, an original becomes a block of its page, and every place that
shows it becomes a [synced block](SYNCED_BLOCKS.md): the text stands once, and
an edit of the original shows everywhere. A reader sees it with their rights for
the page of the original; who cannot open that page sees a link.

The page of the original has to be imported too, by this job or an earlier one
of the same source. Where it did not come or is held back, a link stands there,
and a later import turns it into the block. A link also stands in a table cell,
where blocks would show each other in a circle, and beyond 3 nested blocks. The
report says which.

An export does not say which text is synced: each page holds its own copy, and
they can drift apart.

## Send a Base to Notion

An administrator can make a Notion database from a Base: open the menu of the
Base, choose **Send to Notion…**, and give the token of an
[integration](https://www.notion.so/my-integrations) and the address of a page.
The integration needs to read, insert and update content, and the page has to be
connected to it (••• → Connections).

The preview lists the columns, what each becomes, and what does not carry over.
Nothing is written to Notion before you confirm it. The wiki then makes a
database below the page, adds the rows, and reads every row back to compare its
title and columns. The report names rows and columns that differ.

Only what the administrator who sends may read is sent: rows and columns that
are hidden from them are left out. Restrictions do not go with the data, so
everyone who can open the database in Notion sees all of it. The token is held
in memory while the request or the run lasts, and is not stored.

### What goes, and how

| In the Base | In Notion |
| --- | --- |
| Row title and page text | Page title, and the text as Markdown |
| Text, long text | Text |
| Number, select, status, multi-select, date, checkbox, URL, email, phone | The same kind |
| Person | Person, when everybody in the column has a Notion account with the same e-mail address (the integration has to read user information with e-mail addresses); otherwise text |
| Relation | Relation, within the same Base, or to a Base that was sent below the same page before; otherwise text with links. Two-way relations become one-way |
| Formula, rollup | Their values, not the formula |
| Created and updated time and person | Columns of values; Notion records its own |
| File, page | File names; page titles with links |

Buttons, views, templates, forms and automations are not sent. Pictures and
files in the text of a page are not uploaded. Commas in names of options become
`，`, and text longer than Notion takes is cut, which the preview counts.

### Sending again

The database says in its description which Base it holds, and the column
**kawaii-wiki ID** says which row each page is. Keep both. Sending the same Base
below the same page again adds only the rows that are missing, and goes on where
an interrupted run stopped, also after a restart of the server. Rows that are
there are not changed, except that a relation that is empty in Notion is filled.
A row that was deleted in Notion is added again. Columns added to the Base since
are not added to the database; send below another page for a fresh copy.

A run goes on in the server process that got the request, also when the dialog
is closed. **Stop sending** ends it; what is in Notion by then stays. Where several
processes serve one wiki, only that process knows the progress and can stop it.

A Base of more than 9,999 rows cannot be sent, because Notion gives back 10,000
rows at most. The wiki keeps to about three requests a second, so 1,000 rows take
roughly six minutes.

### Check the round trip in your workspace

`scripts/verify-notion.ts` sends a sample Base from a throw-away wiki to your
workspace, imports it back, sends it once more, imports it again, and prints
`PASS` or `FAIL` for each step:

```sh
NOTION_TOKEN=… NOTION_PARENT_PAGE=<address of a page> bun scripts/verify-notion.ts
```

It prints no token and deletes nothing; delete the two databases it names when
you have looked. **It has not been run against a real Notion workspace.** The
same steps pass in the tests against a fake of Notion's API.

## Limits

- A page with more than 20,000 blocks, or nested more than 40 levels, is
  reported as failed.
- The operator's [limits for import jobs](CONFIGURATION.md#import-jobs) apply to
  the number of pages and files and to their size.
- An export inside an export is opened once: a ZIP inside one of its parts is a
  file like any other.

## Not verified

- No request was sent to Notion. The API is tested against a fake server that
  follows Notion's published reference, also for views, templates and the
  properties of databases.
- How an export writes dates, checkboxes and relations in a table depends on
  its language and settings. Dates are recognized in English and with the year
  first (`2026-12-30`, `2026/12/30`, `2026年12月30日`); others stay text.
- The names of files and folders in an export, and the HTML of an HTML export,
  follow Notion's help page and public descriptions of real exports; Notion does
  not document them. Toggles in a Markdown export look like lists and stay lists.
- Whether Notion's search returns every page, and how linked views of databases
  answer, is only known from the documentation.
- The importer was not run against a large workspace.
