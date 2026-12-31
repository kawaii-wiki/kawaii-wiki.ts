<!-- i18n: language-switcher -->
[English](BLOCKS.md) | [日本語](BLOCKS.ja.md)

# Tables, columns, labels, cards and diagrams

Markdown is what the wiki stores. Every block below is written in it, so it is
in the history, the Git mirror, exports and shared editing like any other text,
and other Markdown readers still show its words.

## Versions

All syntax on this page is version 1. A comment or an image title names its
version (`v=1`); `:status`, `:date` and the `embed` fence carry none. A reader
that meets a version or a setting that it does not know shows the text as it is
written and guesses nothing, so a later version can be told apart by adding one.
A width for a column that does not exist, or a colour where no cell begins, is
applied as far as it fits; the visual editor shows such a table or columns as
their source, so that saving keeps what was written.

## Tables

A table is a pipe table. What a pipe table cannot say stands in a comment on the
line above it:

```markdown
<!-- kw:table v=1 widths=40,30,30 header=row,column bg=B2:yellow -->
| Plan  | Owner | State |
| ----- | ----- | ----- |
| Alpha | <     | Done  |
| ^     | Sam   | Open  |
```

| Part | Meaning |
| --- | --- |
| `widths=40,30,30` | Width of each column in percent. Without it, columns take what their words need. None are written when a column would be narrower than one percent, as among more than a hundred. |
| `header=row,column`, `header=none` | Which of the first row and first column are headings. Without the comment, the first row. |
| `bg=B2:yellow,C3:red` | Cell colours, by column letter and row number as in a spreadsheet. `gray`, `blue`, `green`, `yellow`, `red`, `purple`. |
| `<` in a cell | The cell belongs to the one on its left. |
| `^` in a cell | The cell belongs to the one above it. |

A table without the comment means what it always meant, `<` and `^` included.
Write `\<` or `\^` for a cell with only that character. Cells cannot merge from
the heading row into the body, and a region of markers that is not a rectangle
stays text. A cell holds one line: words, links, marks and labels.

Other readers show the pipe table, with `<` and `^` where cells are merged.

## Columns

```markdown
<!-- kw:columns v=1 widths=2,1 -->

Text on the wide side.

<!-- kw:column -->

Text on the narrow side.

<!-- /kw:columns -->
```

Two to five columns, each with any blocks but further columns. `widths` are
whole numbers from 1 to 9 that compare the columns with each other. When there is
no room, the columns stand one below the other, in the order they are written;
other readers show them that way too.

## Status labels and dates

```markdown
:status[In progress]{color=yellow} until :date[2026-12-30]
```

A label has at most 80 characters and one of the colours above (`gray` when none
is named). A date is a day, shown in the site's language and date format; no time
zone moves it. Other readers show both as written.

## Emoji and mentions

The editor's emoji and mention tools write what they always were in Markdown:
the emoji itself, and the usual link of a mention. `:smile:` shortcodes still
work where the site has them on.

## Link cards and frames

````markdown
```embed
url: https://vimeo.com/76979871
title: The talk
description: A recorded talk
display: frame
```
````

A card links to the page. `display: frame` asks to show the page inside the wiki
as well. That happens only when all of these hold:

- the host of the player is listed under **Admin → Appearance → Sites that pages
  may show in a frame** (`*.example.com` covers the hosts below `example.com`),
- the address uses HTTPS and is not the wiki itself, and
- the reader presses the button on the card. Nothing is loaded from the other
  site before that.

For Vimeo, Loom, Figma, Google Docs, Miro, Airtable and YouTube addresses the
frame loads the service's player, so list the player's host, such as
`player.vimeo.com`; other addresses are framed as they are. The stored HTML
never holds a frame: without all of the above, readers see the card.

## Diagrams

```markdown
![Network](/assets/…-Network.drawio.png "kw:drawio v=1")
![Sketch](/assets/…-Sketch.excalidraw.png "kw:excalidraw v=1")
```

A diagram is a PNG picture that carries its own source, as Draw.io and
Excalidraw write it. It shows everywhere as a picture, and can be changed in
either editor again. Saving a change uploads a new file, so older versions of the
page keep their picture; unused-file clean-up keeps diagram files that the
history of a page shows.

- **Excalidraw** runs in the browser. Its code is loaded when a sketch is first
  opened, and its fonts are served by the wiki. It asks no other service.
  Their licences are served with them, as `excalidraw/fonts/LICENSE.txt` under
  `/ui/` (source: `apps/web/plugins/excalidraw-fonts.LICENSE.txt`). Liberation
  Sans is not among them, because the version that Excalidraw ships is not under
  the SIL Open Font License; text set in it shows in Assistant. Web pages and
  HTML cannot be put into a sketch: elements that would be drawn as frames are
  removed from a file that is opened and from what is pasted or dropped.
- **Draw.io** is off until an administrator sets **Admin → Appearance → Draw.io
  address**. The diagram that is edited is sent to that editor, so use one you
  trust, such as your own copy of Draw.io or `https://embed.diagrams.net/`. The
  editor is opened with `stealth=1`, which turns off its features that call other
  services.

A PNG that carries a diagram and is uploaded or pasted into an editor is kept as
it is, without the crop and compression step.

## In the visual editor

Choose a block in the toolbar, or type `/` at the start of a line and pick it
with the arrow keys and Enter.

| Keys | What they do |
| --- | --- |
| Tab, Shift+Tab in a table | Next or previous cell; past the last cell, leaves the table. |
| Escape, then Tab | Leaves the editor. |
| Enter in a cell | The cell below. A cell is one line. |
| Alt+F10 | The tools of the table, columns or diagram at the cursor. Arrows move between them, Escape returns. |
| Enter on a label, date, card or diagram | Changes it. Delete removes it. |
| Ctrl/⌘+Z, Ctrl/⌘+Shift+Z | Undo and redo. |

Table tools add and remove rows and columns, merge and split cells, turn the
header row and column on and off, change widths and colour cells.

The visual editor needs the site's settings to tell how a page reads: when they
cannot be loaded, it shows the page without letting it be changed.

The visual editor shows only what it can write back unchanged. A part it would
change is shown as its Markdown source, and the editor says how many there are.

Pasting from a web page, a document or a spreadsheet keeps headings, lists,
links, marks, code, quotes, pictures from the web and tables with their merged
cells and backgrounds. What is copied from a page of this wiki keeps the colours
of its labels and the colours and widths of its tables and columns. The editor
says what a paste left out: text colours and styles, tables inside tables,
pictures that are not on the web, blocks inside cells, table columns after the
702nd, and other embedded content. Dropped text is read the same way.

In shared editing (the Markdown editor), undo takes back your own changes and
leaves what others typed.

## Synced blocks

A part of a page can be shown in other pages, written in one place and read with
each reader's own rights. See [SYNCED_BLOCKS.md](SYNCED_BLOCKS.md).

## Export, print and comments

- **Markdown export**, site backup and the Git mirror hold the text as written.
- **HTML export and print** keep tables, colours, columns, labels and pictures.
  Frames are not included, only their cards. The saved file runs no script.
- **Comments** attach to the blocks and words inside these blocks as to any other
  text. Columns and frames are not blocks of their own.

## For importers

`@kawaii-wiki/core` builds this syntax from plain data: `tableMarkdown`,
`columnsMarkdown`, `statusMarkdown`, `dateMarkdown`, `embedMarkdown` and
`diagramMarkdown`. `tableMarkdown` also returns what a table could not keep.
`notionBlockMarkdown` maps the Notion API blocks that have a syntax here and
reports what is lost. The files in `packages/core/src/rich/fixtures` show the
Markdown for each construct of Confluence and Notion.
