<!-- i18n: language-switcher -->
[English](NOTION.md) | [日本語](NOTION.ja.md)

# Import from Notion

Two kinds of [import job](MIGRATION.md) bring pages from Notion into the wiki:
the ZIP file that Notion's export gives, and the Notion API. Notion is only read.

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
counts as **restricted**, and is held back until an administrator includes it,
or goes to the job's [space for restricted content](MIGRATION.md#spaces).

When everyone who can read the folder that you import into may see everything in
the import, tick **Everyone who can read where the pages go may see every page**.
This also copies what Notion shows on one page but keeps elsewhere:

- the content of a synced block whose original is on another page (API),
- the values of formulas and rollups (API and HTML export),
- the values of rows in the table of a database.

Without it, the API writes a link for a synced block whose original is on
another page, and the table of a database lists its rows by title only, also
where a page of an HTML export shows that table. The values stand on the page of
each row, which is restricted on its own.

An export does not mark synced blocks. What it writes on a page is imported as
the text of that page, also when the original stands on another one, with or
without the tick.

A page that you include one by one still shows the titles of the pages that it
links to. A Markdown export does not say which values Notion computed, so the
page of a row holds all of them as they are.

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
| Synced block | API: a copy, or a link to the original ([who may read](#who-may-read-the-imported-pages)). Export: what it writes on each page |
| Mention of a page, link to a page | Link to the imported page |
| Mention of a person, date | The name as text, the day |
| Database, data source | A page with a table of its rows; the rows are pages below it |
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

Until the wiki imports Notion databases as [Bases](BASES.md)
([#488](https://github.com/kawaii-wiki/kawaii-wiki.ts/issues/488)), a database
becomes a page that lists its rows in a table, and each row is a page below it
with its properties at the top. Views, filters, sorts, property types, relations
as relations, formulas and buttons are not kept. The table lists at most 500
rows and 40 properties; every row is a page all the same. Notion gives at most
10,000 rows of one data source to a query.

## Import again

Pages and files are matched by their Notion ID, so running a job again writes
only what changed. The jobs' [rules for existing pages](MIGRATION.md#pages-that-exist-already)
apply: a page that somebody edited in the wiki stays unless the job says
"Replace". Pages in the trash of Notion are not imported. Archived pages get the
status "outdated". A page that an earlier import brought and that Notion no
longer gives stays in the wiki, and the job's log names it.

An export and the API are different sources: importing the same pages both ways
does not update them, and the pages of the first import are in the way.

## Limits

- A page with more than 20,000 blocks, or nested more than 40 levels, is
  reported as failed.
- The operator's [limits for import jobs](CONFIGURATION.md#import-jobs) apply to
  the number of pages and files and to their size.
- An export inside an export is opened once: a ZIP inside one of its parts is a
  file like any other.

## Not verified

- No request was sent to Notion. The API is tested against a fake server that
  follows Notion's published reference.
- The names of files and folders in an export, and the HTML of an HTML export,
  follow Notion's help page and public descriptions of real exports; Notion does
  not document them. Toggles in a Markdown export look like lists and stay lists.
- Whether Notion's search returns every page, and how linked views of databases
  answer, is only known from the documentation.
- The importer was not run against a large workspace.
