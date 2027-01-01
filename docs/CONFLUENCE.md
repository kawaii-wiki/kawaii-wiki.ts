<!-- i18n: language-switcher -->
[English](CONFLUENCE.md) | [日本語](CONFLUENCE.ja.md)

# Import from Confluence

Four kinds of [import job](MIGRATION.md) bring Confluence spaces into the wiki.
Confluence is only read: the REST sources send nothing but `GET` requests.

None of this was tried against a real Confluence site. The importers follow the
descriptions that Atlassian publishes and public examples of exports, and are
tested with data made for the tests. Read [what is not verified](#not-verified),
and check the preview and the report before you rely on an import. See the
[supported versions and known limits](#supported-versions-and-known-limits), and
the [cut-over runbook](MIGRATION_CUTOVER.md) for moving a site that is in use.

## Choose a source

| Source | Use it when | What it lacks |
| --- | --- | --- |
| Confluence Cloud (REST API) | The site is in Atlassian's cloud and you can create a token | Older versions of files |
| Confluence Data Center or Server (REST API) | You run Confluence and the wiki can reach it | Older versions of files |
| Confluence XML export | The wiki cannot reach Confluence, or you want one file that holds everything | Older versions of files, names of some accounts |
| Confluence HTML export | You have nothing else | Who may see a page, comments, earlier versions, labels, times of day and most details of pages |

Atlassian no longer maintains XML exports of Confluence Cloud, and offers CSV
backups there. This wiki does not read CSV backups.

## Before you start

- Permissions of spaces are copied only where
  [space members are carried over](#carry-space-members-over), which the import
  screen has ticked for the REST APIs and XML exports. Without that, who may
  read the imported pages is decided by this wiki, for the folder you import
  into. When everyone is too wide, prepare a members-only
  [space](MIGRATION.md#spaces) or page rules for that folder first. The check
  names the groups that could view each space in Confluence, where the source
  says.
- Restricted pages, the pages below them and their files are held back, unless
  you give the job a [space for restricted content](#restricted-content) or
  [carry the restrictions over](#carry-restrictions-over). Without the latter a
  page that comes gets no [restriction](PAGE_ACCESS.md) here; restrict it where
  it needs one. A restriction then covers its comments, its history and the files
  that its text shows. A file of the page that no text links to is an ordinary
  unused file: link it from the page, or delete it, if the restriction has to
  hold for it too.
- New pages are drafts unless you choose another status. Until a page is
  published, its pictures do not load in the browser.
- Tick **Also import earlier versions of pages** if you want them. Over REST it
  costs one request per version on Data Center and Server.

## Confluence Cloud

| Field | Value |
| --- | --- |
| Address of Confluence | `https://example.atlassian.net` |
| Space keys | For example `DOCS, TEAM` |
| Sign in with | An API token with the email address of its account, or an OAuth 2.0 or scoped access token |
| Cloud ID | Only for an access token; `https://example.atlassian.net/_edge/tenant_info` shows it |
| Format in which pages are read | Storage format (the default) or ADF |
| Types of app content | Keys of custom content types to list, if you want them named in the report |
| Address of Jira | To link issue keys |

An access token goes to `https://api.atlassian.com/ex/confluence/{cloudId}` and
needs these scopes:

`read:space:confluence`, `read:page:confluence`,
`read:hierarchical-content:confluence`, `read:folder:confluence`,
`read:whiteboard:confluence`, `read:database:confluence`,
`read:embed:confluence`, `read:attachment:confluence`,
`readonly:content.attachment:confluence`, `read:comment:confluence`,
`read:custom-content:confluence` (when you list app content),
`read:confluence-user` or `read:content-details:confluence` (without it,
mentions have no names) and `read:confluence-groups` or `read:group:confluence`
(without it, groups are listed by their ids only).

The importer does not renew tokens. An OAuth 2.0 access token lasts about an
hour, so use an API token for a large space.

The API gives the restrictions of each page, folder, whiteboard and database on
its own, so the importer asks for every one of them. A smart link in the content
tree has no such answer; pages below one are held back.

The account sees what it sees: pages that it may not read do not appear and are
not counted. Use an account that reads everything you want to move.

The importer uses REST API v2, and two requests of v1 for which v2 has no place:
the download of an attachment and the names of users.

## Confluence Data Center and Server

| Field | Value |
| --- | --- |
| Address of Confluence | Such as `https://wiki.example.org/confluence` |
| Space keys | For example `DOCS` |
| Sign in with | A personal access token, or a user name and password |
| Read a version that this importer was not made for | Off, unless the check asks for it |
| Address of Jira | To link issue keys |

A server in a private network is reached only when an operator sets
`KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE`. Use `https`: with `http` the token is
readable on the way.

| Version of the source | What happens |
| --- | --- |
| 9.2 to 11.x | Read |
| 7.19 to 9.1 | Read, with a warning: Atlassian no longer supports it |
| Older, 12 or newer, or not known | The job stops, unless you allow it |

The same table applies to XML exports of Data Center and Server. It follows
[Atlassian's end of life policy](https://confluence.atlassian.com/support/atlassian-support-end-of-life-policy-201851003.html)
as of December 2026: 9.1 reached its end of support in October 2026, the long
term support release 9.2 reaches it on 31 March 2027, and 10.2 on 31 March 2028.
Servers that have no list of content by cursor (before 7.18) are read by
position. Confluence 9 and later name their version in the server information of
the REST API; older servers in the manifest of application links
(`/rest/applinks/1.0/manifest`), which is read for them.

## Exports

Make an export of the space in Confluence, with its attachments, and upload the
ZIP file as it is.

- **XML**: `entities.xml`, `exportDescriptor.properties` and `attachments/`. A
  backup of a whole site works as well; leave **Space keys** empty for all
  spaces, or name the ones you want.
- **HTML**: `index.html`, one file per page, and `attachments/`. Exports of Cloud
  leave out blog posts and comments. An HTML export does not say who may see a
  page, so **every page counts as restricted**. Under **Who may read the
  imported pages**, choose **Everyone who can read where the pages go** only when
  that is so, and otherwise **Put them in a space that only administrators are
  in**.

`entities.xml` is read object by object, and attachments one file at a time, so a
large export is never in memory as a whole. An export from another version than
those above, or one that does not say what made it, stops the job unless you
allow it. An export of Cloud is read with a warning.

The limits for archives are those of [import jobs](CONFIGURATION.md#import-jobs).

## Try it on your Confluence

`scripts/verify-confluence.ts` runs only the check and the preview against your
own Confluence. It sends nothing but `GET` requests, imports nothing, and needs
no running wiki: a clone of this repository, `bun install`, and disk space for
the attachments, which are deleted again at the end. It prints a line for each
thing it checked, without addresses, credentials, titles or names.

Give the token through the environment, so that it stays out of the shell
history:

```sh
read -rs CONFLUENCE_TOKEN && export CONFLUENCE_TOKEN
```

Cloud, with an [API token](https://id.atlassian.com/manage-profile/security/api-tokens)
of an account that can see what you want to move:

```sh
CONFLUENCE_URL=https://your-site.atlassian.net CONFLUENCE_SPACES=DOCS,HR \
CONFLUENCE_EMAIL=you@example.com bun scripts/verify-confluence.ts
```

Data Center, with a personal access token:

```sh
CONFLUENCE_URL=https://wiki.example.org/confluence CONFLUENCE_SPACES=DOCS \
bun scripts/verify-confluence.ts
```

Run it without settings to see the others. An export is tried with
`CONFLUENCE_EXPORT=space.zip` and `CONFLUENCE_KIND=xml` or `html`.

- `FAIL`: something could not be read. Do not plan a cut-over yet.
- `WARN`: read, but changed or left out in part. Compare those pages.
- The recording in `confluence-verify/` holds the answers of your site with
  names and texts replaced; kinds of things, statuses, names of macros, sizes
  and dates stay. Read it before you give it to anyone. Put into
  `apps/server/src/migration/confluence/fixtures/sites/`, the tests replay it.
- A large space takes long at 5 requests a second. Raise
  `CONFLUENCE_REQUESTS_PER_SECOND` as far as the server allows.

### A Data Center in Docker

For a trial away from production, restore a space of your server into a local
one. It needs a licence: a Data Center subscription comes with a free
[developer licence](https://www.atlassian.com/licensing/data-center) for servers
that are not in production. Since 30 March 2026 new customers cannot get a trial
licence; Atlassian's
[3-hour licences for testing apps](https://developer.atlassian.com/platform/marketplace/timebomb-licenses-for-testing-server-apps/)
are made for another purpose, so check their terms before you use one.

```sh
docker network create confluence-trial
docker run -d --name confluence-trial-db --network confluence-trial \
  -e POSTGRES_DB=confluence -e POSTGRES_USER=confluence -e POSTGRES_PASSWORD=change-me \
  postgres:16
docker run -d --name confluence-trial --network confluence-trial \
  -p 127.0.0.1:8090:8090 -p 127.0.0.1:8091:8091 atlassian/confluence:9.2
```

1. Open `http://localhost:8090` and set it up as a single server with your
   licence and the database `confluence` on `confluence-trial-db`, port 5432.
   Use the image tag of the version you run, with a PostgreSQL that it supports.
2. Restore the space with Backup & Restore in the administration, or write a few
   pages.
3. Create a personal access token in your profile, then:

```sh
CONFLUENCE_URL=http://localhost:8090 CONFLUENCE_SPACES=DOCS \
KAWAII_WIKI_MIGRATION_ALLOW_PRIVATE=1 bun scripts/verify-confluence.ts
```

Afterwards: `docker rm -fv confluence-trial confluence-trial-db` and
`docker network rm confluence-trial`.

The Docker steps were not run while writing this, as no licence was available.

## What comes along

| Content | Cloud API | Data Center API | XML export | HTML export |
| --- | --- | --- | --- | --- |
| Pages | Yes | Yes | Yes | Yes |
| Live docs | As pages | — | As pages | As pages |
| Blog posts | Yes | Yes | Yes | As plain pages, if the export has them |
| Folders | As part of paths | — | As part of paths | No |
| Whiteboards, databases, smart links in the tree, app content | A page in their place | — | A page in their place, or counted | No |
| Attachments | Latest version | Latest version | Latest version | As exported |
| Labels | Yes | Yes | Yes | No |
| Page restrictions | Yes | Yes | Yes | No |
| Space permissions, [when asked for](#carry-space-members-over) | Yes | Yes | If the export has them | No |
| Authors and dates | Yes | Yes | Yes | Days, and names where the page shows them |
| Content properties | In the report | In the report | No | No |
| Footer and inline comments, replies, resolved state | Yes | Yes | Yes | Counted |
| Earlier versions (when asked for) | Yes | Yes | Yes | No |
| Page templates, drafts, pages in the trash | No | No | No | No |

The admin screen shows the same for the source you choose, under **What comes
along**, and the check lists what was found in your source. Whatever was found
and does not come is named in the check, in the preview or in the report. The
REST APIs are not asked for page templates, drafts or the trash, so these are not
counted there.

A **page in the place** of a whiteboard, database, smart link or app content says
what it was and links to the original, so that the tree keeps its shape and links
to it lead somewhere. A smart link also names the address it points to.

Drafts, pages in the trash and older versions of files stay in Confluence. Pages
that are archived there get the status "outdated". When a page is deleted in
Confluence after an import, a later import leaves it in the wiki: nothing is
deleted here because it is gone there.

### Where pages go

| In Confluence | Path in the wiki (inside the target folder) |
| --- | --- |
| Home page of a space | `KEY` |
| A page below it | `KEY/parent/page` |
| A page at the top of the space, beside the home page | `KEY/page` |
| Blog post | `KEY/blog/yyyy/mm/dd/title` |
| Attachment | The file list, in the folder `confluence/key` |

The order of pages is kept. Two pages that would get the same path are told apart
by a number (`page-2`), and the pages below each stay below it. The report lists
for every item its id in the source, the id and path of the page or file here,
the id of its parent in the source and its place among its siblings (CSV columns
`source_id`, `target_id`, `path`, `source_parent_id`, `order`).

### Links and files

Links between imported pages, to their headings and to their files are written
after every page has its address, by id and not by title. So renaming or moving a
page in the preview does not break them. A link that cannot lead anywhere here
keeps its address in Confluence, where one is known, and the report says why: the
target did not come, is restricted, was left out, failed, or has no such
heading. A title that several pages have is reported as ambiguous.

Every file is kept under its own id, so two files of one name on a page, or on
two pages, never overwrite each other. Files with the same name and content that
everyone may read are stored once. The size of each file is compared with what
the source says (a download over REST that does not match is asked for again, and
then fails), and the SHA-256 of what was read is checked again before it is
written. The source gives no hashes of its own. An interrupted job goes on where
it stopped and does not read a file again that it has.

Diagram files of draw.io, Gliffy and Excalidraw come along as source files
(`name.drawio.txt`, `name.gliffy.json`, `name.excalidraw.json`), next to the
picture that the app saved.

Each page remembers its id (`page:123`) and each file its page and name
(`attachment:123/diagram.png`). A second job from the same site with the same
target folder updates them. For exports, choose the earlier import under **Newer
version of**.

## Restricted content

A page is restricted when Confluence shows it, or a page above it, to some people
only. It also counts as restricted when the restrictions cannot be read, or when
the source does not give its parent. Its files, comments and earlier versions
belong to it.

The wiki cannot know that an account or a group here is the one named there.
Unless an administrator says so and asks for the
[restrictions to be carried over](#carry-restrictions-over):

- Without further choice, restricted pages and files are **held back**. An
  administrator can include them one by one in the preview, and then chooses who
  can read them by where they go.
- With a **space for restricted content**, they are imported into that space, with
  the folder of the import below it. It must be a team space for members only, and
  every member must be an administrator: make one under **Spaces**, keep yourself
  as its only member, and move pages out, or add people, once you have looked at
  who should read them. The names of the users and groups that could view each
  page are in the report (`restrictedUsers`, `restrictedGroups`, `restrictedBy`).

The job checks the space again when it writes. If it was opened in the meantime,
nothing restricted goes there. That also holds when a write is tried again, and
when an item was left out and taken in again in the preview. There is one way out
of the space: give a restricted page a path outside it in the preview, and the
page and its files go there, for everyone who reads that path.

A [public link](PAGE_ACCESS.md#public-links) counts as well. Nothing restricted
is written where a link opens the path, or where a link with its subpages would
take the page in, also while public links are turned off there.

A page that is not restricted never links to the
title or address in this wiki of one that is. Pages that an earlier import made
readable and that are restricted in the source now are reported; nothing is
changed there.

### Carry restrictions over

Tick **Carry page restrictions over** (`target.mapRestrictions`) to set
[page restrictions](PAGE_ACCESS.md) from those of Confluence. It works with the
REST APIs and XML exports; an HTML export says nothing about restrictions.

1. Check the source and preview the changes. The people and groups that the
   restrictions name are listed under **Admin → Import jobs**, in **People in
   imports** and **Groups in imports**.
2. Connect them to accounts and groups of this wiki. Nothing is connected by name
   or email address. Connecting a group lets everyone in it in where Confluence
   let its group in, so check who is in it first. Whom a connected account or
   group stands for counts from the next time a job plans its changes.
3. Plan the changes again, check the preview, and import.

| In Confluence | Here |
| --- | --- |
| Only some may view a page | A restriction for the page and the pages below it: those connected can view it, and not edit it |
| Only some may view it, and some of them may edit it | The same restriction, in which those named by both lists can edit |
| Anyone may view it, only some may edit it | A restriction for this page only: everyone signed in can view it, and those connected can edit it |

A restriction here only ever takes away. The role in the [space](SPACES.md)
still decides what somebody can do at most, and someone who cannot open the space
gets nothing from a restriction.

- Only connected people and groups are named. The preview lists who was left out.
- Who is in a group is not looked into. Someone who views through a group there
  needs that group connected, and where two lists have to become one
  restriction, only what both name stays.
- View restrictions of pages above, and of folders, whiteboards and databases, are
  inherited as in Confluence. A page below with a restriction of its own gets its
  own, and both hold.
- A page that would let nobody in, whose restriction would name more than 100, or
  whose restrictions or parent cannot be read, is handled as without the choice:
  held back, or put into the space for restricted content. With such a space, a
  later plan of the same job moves a page to its own path once it can be
  restricted there.
- When nobody who may edit a page can be named, nobody but those with full access
  to the space can edit it.
- The restriction is set before the page is written. It stands on the path, so it
  also covers pages of this wiki that are at or below the path already, and pages
  that are added there later.
- Every attachment of a page is shown by its text or listed below it, and a file
  is stored only once its page is there with its restriction.
- Who may view a whole space is a separate choice:
  [carry space members over](#carry-space-members-over). Without it the report
  names them on the home page of the space; give the space here its members
  yourself.

With the choice, apart from what goes into a space for restricted content, a
restricted page or file is imported without its restriction only when you include
it in the preview while it is shown as held back. That says that whoever reads its
path may read it. Changing a path, or taking an item out and in again, does not
say that. So a page that you take out of the space for restricted content by its
path is held back until you include it once more, unless its restriction can be
set there. Its files are included one by one in the same way; plan the changes
again to see which are held back.

Importing the same source again tightens what stands where Confluence has become
stricter, also on pages whose text does not change. It never loosens a
restriction, so someone you added to it here is removed when Confluence does not
name them. Where the stricter restriction cannot be set, because nobody it names
is connected or it would name more than 100, an earlier imported page keeps only
those whom both what stood here and Confluence let in, which may leave only those
with full access to the space. Connecting those people and importing again does
not loosen it: add them to the restriction here, or remove it. When the
restrictions cannot be read at all, what stands here stays as it is. A
rollback removes the restrictions that the job set and nobody changed since. A
restriction stays while something is left that it protects, such as the history of
a page that the job updated, or a page that somebody added below. A file that the
restriction of its page keeps from others goes to the trash in a rollback when no
page shows it any more, also when it was renamed or moved here, or is only named
in a comment, a template, a cover or a Base cell: without that page nothing would
restrict it.

### Carry space members over

**Carry space members over** makes the [space](SPACES.md) with the same key
members-only and gives it the people and groups of the Confluence space. A new
space takes the name of the Confluence space. It works with the REST APIs and XML
exports; an HTML export says nothing about permissions. The import screen has it
ticked, and an API request has to send `target.mapSpacePermissions`. The pages
cannot go into a folder, because the space is the first part of their path: with
a folder chosen it cannot be ticked.

As with restrictions, nothing is connected by name or email address: check the
source and preview the changes, connect the people and groups under **Admin →
Import jobs**, then preview again and import. Connecting a group lets everyone
in it in.

The checks of the preview list, for each space, who will be able to open it, how
many pages go into it, how many are held back and how many are restricted. After
the import they list who can open it. Administrators of the wiki can open every
team space, listed or not. The list also names those whom Confluence let in who
are not members here, everybody who was signed in there among them, and members
who match nobody whom Confluence let in. It also counts the pages of other spaces
that show content of this one: whoever cannot open a space does not see that part
there. The question before the import repeats who will open each space. The
checks also name the pages that show content written on another page and so
follow an edit of it.

When applying a job changes the members of a space that is there already, the
list shows the members it will have and those it has until then, and the job can
be applied although no page changes. Connecting somebody after an import does not
add them by itself: import a newer version, or add them to the space.

| In the Confluence space | Role here |
| --- | --- |
| View, and administer the space | Full access |
| View, add pages, delete pages and add attachments | Editor |
| View, with less than that | Viewer. When it was more than viewing, the report says that they can no longer change anything |

A role here never gives more than the permissions in Confluence did. Viewers of
a space can also comment.

- Who is not connected, or is deactivated in Confluence, is not added. Who may
  view without signing in, any signed-in user, and subjects the source does not
  name (such as roles of Cloud) are not added either. The report names each on
  the home page of the space. Registration may be open here, so "signed in here"
  is not "signed in there": to show such a space to everybody who is signed in,
  add **Everyone** to it as a viewer.
- When nobody who was added has full access, the group of administrators gets
  it, so that somebody can manage the space.
- A space that the source gives no permissions for lets in administrators only.
- The space is closed before any page or file is written into it.

A space cannot be given exactly that, and its pages and files are **held back**
in the preview with the reason, when:

- it holds the home page of the wiki, is a personal space, or has a name that
  the server uses (`api`, `assets`, `ui`),
- it has pages that did not come from this source,
- it is there already and is open, or lets in somebody whom Confluence does not
  (where Confluence let every signed-in user view it, anybody may be in it),
- an import closed it and somebody opened it here since, or
- a page was given a path outside its space in the preview.

These are listed apart from restricted pages. For a space that is there
already, make it members-only under **Spaces**, with nobody whom Confluence
leaves out, and preview again. An administrator can also include held items one
by one; whoever reads their new path may then read them, and pages that go into
an open space are not published with the others. A space that was members-only
before the first import, and lets in nobody beyond Confluence, is used as it is:
its members are not changed.

Importing the same source again adds and changes members of the spaces that an
import made, as Confluence has them now. A change made here to a member stays,
except that somebody whom Confluence no longer lets in is removed. A rollback
removes a space that the import made when no page and no file is left in it and
nobody changed it; otherwise that space keeps its members. In a space of an
earlier import, members that the import changed go back where nobody changed them
since.

## People, dates and history

Created and updated times are those of the source. When the source gives none,
the time of the import is used and the report says so.

**Nobody is matched to an account automatically**, neither by name nor by email
address. Until an administrator connects a person, their pages, versions and
comments have no account here; the history shows the name from the source and
says that it is one. The person who runs the import is not shown as the author.
Under **Admin → Import jobs → People in imports** you can connect each person of
a source to an account: choose it and select **Connect**. Their pages, versions
and comments then belong to it, and choosing **Not connected** and selecting
**Disconnect** takes that back. A person stays the same across later
imports: from the same site over REST, and from exports when you choose the
earlier import under **Newer version of**. Accounts that are deactivated in
Confluence are marked, and visitors without an account have no identity.

With **Also import earlier versions of pages**, each version keeps its number in
the order, its title, text, author and time. Up to 200 versions of a page are
read, and as much text as fits; the report says when versions are missing. The
message of a version is not stored: the history of the wiki has no place for it.
When the source does not say who changed a page last, as an HTML export often
does not, nobody is named for its current version.

## Comments

Footer comments and inline comments come with their replies, their authors'
names, their times and whether they are resolved. The source does not say when a
comment was resolved; the time it was last changed is used.

An inline comment is placed on the words that the page marks. When they are gone
or cannot be told apart, the comment stays with the words that it was about, as
an orphaned comment. Mentions in comments are written as text, so that nobody
here is notified or taken for the person that is named.

A later import of the same source adds comments and versions that are new. It
does not change comments that are in the wiki already, and as long as the import
that brought them stands, it does not bring back a comment or a version that
somebody deleted here.

A rollback removes the comments and versions that the import added. A comment that
someone edited or answered stays, with its whole thread, and so does its page.
So does every page that a person commented on after the import.

## Conversion

The converter has version `4`. The report notes it on every page (`converter`).
When a later version of the wiki converts differently, this number changes.

The storage format (XHTML with `ac:` and `ri:` elements), ADF (version 1) and
the HTML of exports are read as trees and written as the Markdown of this wiki.
Text is escaped, so that characters of the source do not turn into formatting.

### Elements

| Confluence | Becomes |
| --- | --- |
| Headings, paragraphs, line breaks, rules, quotes | The same |
| Bold, italic, strikethrough, inline code | The same |
| Underline, superscript, subscript, colours, fonts, alignment | Plain text, noted in the report |
| Bulleted, numbered and task lists | The same, nested ones as well |
| Decision lists | Bulleted lists |
| Tables | [Tables](BLOCKS.md) with their merged cells and cell colours. Heading cells outside the first row and column become ordinary cells; lists and line breaks in cells are put on one line |
| Layouts, sections and columns | [Columns](BLOCKS.md); inside a list or a box, one below the other |
| Info, note, tip, warning, success and error panels | Callouts (error: danger) |
| Expand | A callout that is always open |
| Status | A status label with its colour. From an HTML export, a colour that cannot be told is grey |
| Date | A date of the wiki |
| Emoji and emoticons | The character |
| Mentions | `@Name`; the account id is in the report |
| Links to pages, blog posts and attachments | Links to the imported page or file |
| Anchors and links to headings | Anchors are dropped; links to headings keep working |
| Images | Images; their size is dropped |
| Smart links: inline | A link |
| Smart links: card and embed | An embed block |
| Inline comment marks | Their text; the comment is placed on it |
| Hints of the editor (placeholders) | Dropped, noted in the report |
| Content that runs in the browser (`script`, `iframe`, forms, …) | Removed, noted in the report |

### Macros

| Macro | Becomes |
| --- | --- |
| `code`, `noformat` | A code block with its language and title. A language that the wiki would draw as something of its own, such as `mermaid` or `recent`, is dropped |
| `info`, `note`, `tip`, `warning`, `panel` | A callout with the title (`panel`: note) |
| `expand` | An open callout with the title |
| `excerpt` | Its content, as a block that other pages [can show](#content-that-several-pages-show) |
| `details` | Its content |
| `excerpt-include`, `include` | A [synced block](SYNCED_BLOCKS.md) that [shows the excerpt or the page](#content-that-several-pages-show), or a link to the page |
| `section`, `column` | Columns, in the same order |
| `status` | A status label |
| `anchor` | Dropped |
| `toc`, `toc-zone` | The table of contents of the page, with the same depth |
| `jira`, `jiraissues` | A link to the issue, when it names one issue and the address of Jira is known |
| `children`, `pagetree` | A list of links to the child pages as they are at the import |
| `attachments` | A list of the files of the page |
| `gallery` | The pictures of the page |
| `recently-updated` | A list of recently changed pages of the whole wiki |
| `multimedia`, `view-file`, `viewpdf`, `viewdoc`, `viewxls`, `viewppt` | A link to the file |
| `widget` | An embed block of its address |
| `iframe` | A link to its address |
| `profile` | `@Name` |
| `drawio`, `inc-drawio`, `gliffy`, `excalidraw` | The saved picture of the diagram, if the page has one, a link to its source file, if there is one, and a placeholder |
| `detailssummary`, `contentbylabel`, `content-by-label`, `blog-posts`, `tasks-report-macro`, `tasklist`, `content-report-table`, `livesearch`, `pagetreesearch` | A placeholder: Confluence works their content out when the page is viewed |
| `html`, `html-include` | A placeholder; the code is kept as text and never run |
| Any other macro | A placeholder |

### Content that several pages show

Confluence writes such content once and shows it on other pages with
`excerpt-include` and `include`. Here these become
[synced blocks](SYNCED_BLOCKS.md): the text stays on its page, and an edit there
shows everywhere it is used.

- An `excerpt` becomes a block of its page, under a name made from the name of
  the excerpt. `excerpt-include` shows it; without a name, the first excerpt of
  the page. `include` shows the whole page, whose text is put into one or more
  blocks for that.
- The block is shown to each reader with their rights for the page it stands
  on. Who cannot open that page sees the link, not the text.
- A link stands where a block cannot: the page did not come, is held back, is
  hidden from the job or was deleted here; the macro stands within a line or a
  table cell; the pages would show each other in a circle; or blocks would be
  nested more than 3 deep. The report says which.
- A later import turns a link into the block once the page has come.
- An excerpt within a line stays ordinary text.

An HTML export does not name these macros, so its pages hold what they showed.
ADF pages of Cloud keep a copy for synced blocks of the Cloud editor.

A **placeholder** is a box titled `Confluence macro: name` with the text of the
macro and its source, so that nothing is lost and you can find these pages later.
A macro within a line that has no text becomes inline code such as
`confluence:name key=value`. An ADF node that is not known is kept the same way,
with its JSON. Each of these is listed in the report with the id of the page and
the line or position in the source.

In the report, the details of a page also hold the ids of mentioned accounts and
of inline comment marks, and the number of comments by kind.

## Security

- **XML** is read without DTDs: entities that a file declares are not expanded,
  and no other file or address is read.
- **Limits**: nesting deeper than 100 levels is flattened, and lists, quotes and
  boxes deeper than 16 are written flat. A table of more than 50,000 cells keeps
  each merged cell once. The lists that macros make on one page hold 2,000
  entries together. A page with more than 300,000 elements, or with a text
  larger than a page may be before or after conversion, is left out with that
  reason. A single object of an XML export may have 16 MiB. The comments of one
  page bring at most 10 MiB of text, and a comment of more than 200,000
  characters of source is left out; the report counts what did not come.
- **HTML and links**: nothing that runs is taken over. Only `http`, `https` and
  `mailto` addresses become links, and user names and passwords in addresses are
  removed. Text of a page or a comment cannot pose as a link between imported
  pages.
- **Connections**: only `GET`, with a rate limit and retries for `429` and server
  errors. Private addresses need the permission of an operator. The token is
  sent only to the configured site (or `api.atlassian.com` for access tokens),
  not to the host that a download redirects to.
- **Private content** fails closed: see [restricted content](#restricted-content).
  Names and ids from the source are shown as text and give nobody access, until
  an administrator connects them and asks for restrictions to be carried over.
- **Credentials** are stored encrypted and removed from logs and reports, as for
  [every import job](MIGRATION.md#security).

## Supported versions and known limits

| Source | Read |
| --- | --- |
| Confluence Cloud | REST API v2 as Atlassian described it in December 2026 |
| Data Center and Server, REST or XML export | 9.2 to 11.x; 7.19 to 9.1 with a warning; others only when you allow it |
| XML export of Cloud | With a warning; Atlassian no longer maintains it |
| HTML export | Any, with the limits in [what comes along](#what-comes-along) |

"Read" means that the importer accepts the version, not that it was tried against
one: see [not verified](#not-verified).

What an import does not bring, or only in part:

- **Files** come in their latest version only.
- **Not imported:** page templates, drafts, pages in the trash, likes and
  watchers. Content of apps and whiteboards, databases and smart links in the
  tree become a page that links to the original.
- **Macros** and elements become what the [conversion](#conversion) says. What
  lists or computes something shows what it showed, or a note, and does not stay
  up to date.
- **Comments:** 2,000 of one page are read, with at most 10 MiB of text. The time
  a comment was resolved is the time it was last changed. Mentions are text.
- **History:** 200 versions of one page, without their messages.
- **Permissions of spaces** are copied only
  [as space members](#carry-space-members-over), when asked for. Page
  restrictions are held back or [carried over](#carry-restrictions-over); an
  HTML export does not name either.
- **Counts** in the [checks](MIGRATION.md#checks-before-a-cut-over) are what the
  account can see, or what the export holds. Nothing can tell what it does not
  see.
- **A newer import** counts a page whose place among its siblings moved as
  updated, unless it was changed here, which then stays. A link to a page that
  Confluence no longer has becomes text, also when the page is still here.

A later run reads the whole source again and writes only what changed. It does
not delete what was removed in Confluence, does not change comments that are here
already, and does not bring back what was deleted here. See
[importing the same source again](MIGRATION.md#import-the-same-source-again).

The tests import one made-up space from each kind of source and compare the
result with files in `apps/server/src/migration/confluence/fixtures/golden/`,
including the number of requests; a space of 500 pages has a budget of six
requests a page. A rate limit is simulated. A test runs dry run, staging,
checkpoint, cancel, resume, rollback, rerun and delta for each of the four kinds
of source, and fails on any request to a source that is not a read.

`fixtures/sites/` holds, for Cloud (December 2026) and Data Center 7.19, 8.5,
9.2 and 10.2, what a site answers and what the preview makes of it. They are
built from Atlassian's published formats with invented content, not captured from
a server.

## Not verified

No Confluence account was available. [Try it on your
Confluence](#try-it-on-your-confluence) before you rely on it. In particular:

- the REST requests were not run against a real site, and their answers in the
  tests follow Atlassian's OpenAPI descriptions
- Atlassian does not document the format of XML exports; it is read as public
  examples show it
- the `ac:adf-extension` element of the storage format is not documented by
  Atlassian either
- HTML exports differ between versions; an export whose pages have no
  `main-content` section leaves those pages out and says so. Dates are read from
  the English text of the export
- how comments, versions, restrictions and permissions look in an XML export is
  taken from public examples, so check the numbers in the report against
  Confluence
- restrictions and space members that were carried over should be compared with
  those in Confluence for a few pages and spaces: the answers that name them
  were not seen from a real site

Please report pages that do not convert well, with the macro name and the line of
the report, and without content that is not yours to share.
