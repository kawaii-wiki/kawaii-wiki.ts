<!-- i18n: language-switcher -->
[English](SYNCED_BLOCKS.md) | [日本語](SYNCED_BLOCKS.ja.md)

# Synced blocks

A synced block is a part of one page that other pages show. It is written in one
place, the **source**. Every other place holds a **reference**, not a copy, so a
change at the source shows everywhere once, and nobody gets more of the source
than they may read there.

## Using them

1. In either editor, put the cursor in a paragraph, or select lines, and choose
   **Make synced block** in the toolbar or with `/`.
2. Show it on another page in one of two ways. Write that page and choose
   **Insert synced block**, then search for the block by words of it or of the
   name of its page. A block has to hold all the words. Those whose page name
   matches come first, then those that more pages show, and Enter takes the first
   one. Each row says on how many pages the block is shown. Or choose **Copy to paste on another page**, on the source page or
   beside the block in the editor, and paste into the other page. Pasting over
   selected text replaces it.
3. Save. The source page says on how many pages each block is shown, with their
   places, and in the editor the block says the same.

When the source is a draft, scheduled or restricted, not everybody who reads a
page that shows its block can see it. The block says so to those who can, on the
reference and at the source, and the search marks it.

A page that shows a block names its source to people who can edit that page or
the source, and those who can edit the source get **Edit at source**, also for a
block inside a shown one. To everybody else the block reads as part of the page,
with a line beside it. A reference cannot be
typed into: the visual editor shows it as one thing, which is selected by a click
or by the first Backspace or Delete beside it, and then removed by the next one or
with **Remove from this page**. The text of an offered block is changed in its own
page like any other text. Headings of a shown block appear in the contents of the
page that shows it.

The list of pages counts only pages that you can open, and says so. So does every
warning below.

## Before something disappears from other pages

When other pages show a block, these say on how many of them, name up to five of
them, and can be cancelled: removing or emptying the block (on saving), **Stop
syncing this block**, trashing or archiving the source page, restricting or moving it so that somebody can no longer read it,
making it a draft or scheduling it, and restoring a version of it without the
block. Opening a page to more readers, as by lifting a restriction, says that its
blocks show to them on the other pages too. A save says how many pages were
updated, and on how many a block is no longer shown. The share dialog of a page
says when its public link would leave out blocks of other pages.

The count is of pages that you can open. Somebody else's page that you cannot open
may show the block too, and is not counted or mentioned.

In the visual editor, what you do to a selection does not carry text across the
edge of an offered block. What you type over a selection that begins outside the
block stays outside it, each side loses only what was selected of it, and bold,
italic, code and links are not applied across the edge. With only a cursor,
Backspace and Delete do not join a line to one across the edge either; an empty
line there is removed. To move text into or out of a block, cut and paste it.

To move an offered block, cut it with its two comments in the Markdown editor. In
the visual editor, select the whole block and on into the line after it, then
cut; a browser may otherwise move the text without the block. Deleting such a
selection removes the block, while deleting only text inside the block keeps it.
A page offers a block once: pasting one into a page that has it already gives
ordinary text.

Ending it means one of two things, and only the one that applies is offered.
**Turn into ordinary text**, on a reference, writes the text of the block into the
page after asking: from then on everybody who can read that page reads the text,
and later changes do not reach it. **Stop syncing this block**, in the source,
removes the two comments, keeps the text, and the references stop showing it.

Text that was pasted on many pages before there was a block is not replaced for
you: replace it page by page.

## What is stored

The source is a region between two comments, which other readers of Markdown
hide:

```markdown
<!-- kw:synced v=1 id=7f3a9c0d2b14a6e1 -->

The rollback takes about ten minutes.

<!-- /kw:synced -->
```

A reference is a fence that names the source page by its ID and the block:

````markdown
```synced
page: 0b6f4c1e-2a4d-4c1b-9f0e-6d2a7c5b8e31
block: 7f3a9c0d2b14a6e1
```
````

Both are ordinary page text, so they are in the history, the Git mirror, exports
and shared editing. A block keeps its ID when its page is moved or renamed. A
region cannot stand inside another region. The database has no new tables or
columns.

Blocks and references also work inside callouts, cards (`infobox`, `profile`,
`hero`) and tabs. A reference is a fence, so the fence around it needs more
backticks, four for example. The visual editor puts a reference that is pasted
in a callout after the callout.

## Who sees what

What a reference shows is read when somebody asks for it, with that person's
rights. The stored HTML, the search index, snippets, revisions, notifications,
webhooks and live events of the referring page only know the reference.

| The reader | What the place shows |
| --- | --- |
| Can read the source | The block; who can edit the page or the source also gets the source's title and address |
| Cannot read the source, or it is in the trash, archived, or gone, or the block was emptied or removed | "This synced block is not available." |

The second answer is the same in every case, so it says nothing about the source:
not its title, not that it exists, not that it changed. This follows
[spaces and page restrictions](PAGE_ACCESS.md) as they are at the time of the
request.

A draft, and a page that is scheduled for later, can be read only by people who
can edit it. A block of such a source is therefore shown to them, and written
into the files that they download or print. Everybody else is told that it is not
available.

- **Public links** show a block only when the same link opens the source page
  too. Otherwise the place says that the block is not available, also when the
  visitor could read the source in another way.
- **Search** finds the words of a block on its source page only, not on the pages
  that show it. So do search by meaning and Ask the wiki, which also send and
  quote them for that page only ([AI features](AI.md)).
- **Backlinks and link checks** count a link in a block for its source page only.
- **Comments and reviews** belong to the page that they are on. A comment can be
  made on the source; an approval of a page does not cover what the page shows
  from other pages.
- **History** of the referring page shows its references as written. Restoring a
  version brings back its references, and they show the block as it is now.

## When the source changes

| What happens to the source | Its references |
| --- | --- |
| Edited | Show the new text |
| Page moved or renamed | Unchanged |
| Page archived or moved to the trash | Not available until it is back |
| Page set back to draft, or scheduled for later | Shown only to those who can edit it, until it is published |
| Block no longer offered, or page deleted for good | Not available |
| An older version without the block is restored | Not available until the block is back |
| Block cut and pasted into another page | Not available: a reference names the page |

A page that shows a block notices changes while it is open. The text of a block
is the one that was saved last.

## Blocks in blocks

A block can contain references. They are bounded:

- blocks cannot show each other in a circle;
- at most 3 blocks stand on each other;
- one request fills at most 100 different references and 200 places;
- one request, and one page on the screen, holds at most 2,000,000 characters of
  blocks, counting the places inside them that show nothing and, in Markdown
  written out, the quote marks and indents that go before each of their lines.

A place beyond one of these says that there are too many synced blocks. In
Markdown written out, it stays a reference.

Saving a page through the editor or the API is refused if a new reference inside
a block would make a circle or nest too deeply. Only pages that you can read are
looked at, so the answer says nothing about other pages. Text that arrives in
another way, such as an import or a restored version, is not refused: the place
where a circle or the limit is reached says so instead.

## Copies, export and import

| Way | What a reference becomes |
| --- | --- |
| Duplicate a page or a tree | Stays; references to blocks of copied pages lead to the copies |
| Download Markdown in the page menu | The text, as far as you may read it. The file says `syncedBlocks: expanded`, or `partly-expanded` when a reference remains |
| Markdown export API without `synced=expand` | Stays a reference. The file says `syncedBlocks: references` |
| Download HTML, print | The text, as far as you may read it, with a note that it was written in at export, in the language of the person who downloads (English or Japanese) |
| Markdown ZIP, site and space backup | Stays a reference. Files say `syncedBlocks: references` |
| Site and space import | Stays, and leads to the imported pages |
| [Import from Confluence](CONFLUENCE.md#content-that-several-pages-show) and [from Notion](NOTION.md#synced-blocks) | Made from `excerpt-include`, `include` and Notion's synced blocks |
| Git mirror | Stays a reference |

A reference in tabs stays a reference when the block holds a heading, which
would cut the tabs apart.

A file with the blocks written out holds text of other pages, which whoever gets
the file then reads. A backup keeps references.

A reference leads to a page by its ID. Pages that get new IDs in another way, such
as uploading single Markdown files or building a wiki from its Git mirror, leave
references to them unavailable.

## Shared editing

A page that offers a block is not edited together. Shared editing saves what is
typed as it goes, so half a phone number would show on every page that displays
the block, and discarding could not take it back. On such a page only Save
publishes, as in the visual editor, and the editor says so. It makes no
difference whether a page already refers to the block: deciding by that would
tell the writer about pages they may not open.

A block that is made while people are editing together ends the shared editing
for all of them, before it is saved. Everybody keeps their text, and the one who
made it keeps their place in the editor. Whoever saves second is shown the saved
page beside their own draft, as for any other change. The server does not open a
shared session for a page that offers a block, and a session never saves one.

A page that only shows blocks holds references, and is edited together like any
other. There is no presence inside a place that shows a block: the source page
shows who is editing it.

## API

| Route | Purpose |
| --- | --- |
| `POST /api/synced-blocks/resolve` | `blocks`: up to 100 of `page`, `block`. Answers each with `state` (`shown`, `unavailable`, `cycle`, `deep`, `limit`), and if shown with `html`, `markdown`, `revision` and `source` (`path`, `title`, `canEdit`, and `limited` when not every reader of other pages sees it: `unpublished` or `restricted`) |
| `GET /api/synced-blocks?path=` | The blocks that a page offers, with the pages that show them, as far as you may read those, and `limited` as above |
| `POST /api/synced-blocks/impact` | `paths`, and optionally `subtree` and `blocks`: how many other pages, among those you may read, show these blocks (`pages`), and up to five of them (`named`: `path`, `title`) |
| `GET /api/synced-blocks/search?q=&except=` | Signed in only. Up to 20 blocks that you may read which hold all the words, in their text or the name of their page, except those of the page `except`. `blocks`: `page`, `block`, `path`, `title`, `excerpt` (from the start of the block), `shownOn`, `limited`. `total` counts the matches and `offered` all blocks |
| `GET /api/export/page?path=&format=markdown&synced=expand` | Markdown with the blocks written out. `lang` sets the language of the note in an HTML export |

`GET /api/page/share` answers `borrows` (`page`, `subpages`): whether a public
link would show a place whose source it does not open.
`POST /api/page/access/preview` answers `publicBefore` and `publicAfter`: whether
visitors who are not signed in can read the page as it is and with the change.

The `synced-blocks` routes need the permission `page:read`. `revision` changes
when the block does, and only then. `GET /api/page` returns references as stored.
The MCP tool `get_page` also returns `syncedBlocks` with the text of each block
that the caller may read.
