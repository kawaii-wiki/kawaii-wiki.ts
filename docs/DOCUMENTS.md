<!-- i18n: language-switcher -->
[English](DOCUMENTS.md) | [日本語](DOCUMENTS.ja.md)

# Import Word and PDF files

An [import job](MIGRATION.md) of the kind **Word and PDF files** turns each
`.docx` and `.pdf` file into a page. Before anything is written, you see which
pages would be made, what of each file does not come, and where in the file that
is.

## Import

1. **Admin → Import jobs → New import job**, source **Word and PDF files**.
2. Choose the files, or drop them on the field; another choice adds to them, and
   each can be taken out. To keep folders, put them in one ZIP and choose that.
3. Check the preview. Each item lists what is lost, with the heading or the page
   number where it was found, and **Read the text** shows a new page as it will
   be read. A file that cannot be read is listed with the reason. A page that you
   leave out takes its files with it.
4. Import. The pages arrive as drafts unless you chose another status; publish
   them together from the job.

A page takes its title from the document: the **Title** style or the only first
heading of a Word file, the largest heading on the first page of a PDF, and else
the name of the file. Where the title inside differs from the name of the file
only in its numbers, as in a form that is copied each month, the name of the file
is used. The headings below the title start one level down, under it. Its path comes from the name of the file and its folder.
A very long document with 2 to 40 chapters becomes one page per chapter below a
page that lists them.

## What comes

| | Word (`.docx`) | PDF |
| --- | --- | --- |
| Text and headings | As written | Guessed from size and position |
| Lists and check boxes | Yes | Guessed from the marks at the start of lines |
| Tables | Yes; merged cells are split | With drawn borders, merged cells and tables that go on over pages too; else guessed from text that lines up |
| Struck-through words | Yes | Where a line is drawn through them |
| Pictures | PNG, JPEG, GIF, WebP and AVIF | Yes; very small and repeated ones are left out |
| Links | Yes | Yes |
| Footnotes and endnotes | Yes | As text where they stand |
| Comments | Yes, with replies | Notes and highlights |
| Colours, fonts, alignment, page layout | No | No |
| Charts, SmartArt, drawn shapes | No | No |
| Headers and footers | The text of those the document shows, once, at the top and the bottom | Repeated lines once; page numbers not |
| Tracked changes | Imported as accepted | — |
| Hidden text | No | No |

The **file itself** is attached to its page, so that it can be compared; who
reads the page can open it. It is not attached when it holds something that the page leaves out on purpose
(macros or other programs, scripts, files inside a PDF, hidden text, tracked
changes), or when it is larger than the wiki accepts.

**Hidden text** is what Word or a PDF viewer does not show. In Word: the hidden
format, set on words or through a style, and hidden rows, pictures and numbers.
In a PDF: text painted with neither fill nor outline, fully transparent or in a
layer that is off, and notes marked hidden. The words of a scan, which are
painted unseen over its picture, do come. White or very small text, text under a
picture or a shape, and text that is clipped away are **not** recognised as
hidden: look through the preview of a file that may hold such text.

A page counts as imported completely only when nothing of the list above was
found in its file. Fonts, sizes, alignment and page layout never come and are not
listed page by page. A PDF is never complete: it does not say what is a heading,
a list or a table, so compare it with the file.

## What is not done

- **No text recognition (OCR).** A scanned page comes as a picture. Its words are
  not in the page and cannot be searched. The preview counts such files; run
  them through a tool for text recognition first if you need the words.
- **Macros and scripts never run**, and nothing that a document links to is
  fetched.
- **Word 97–2003 files** (`.doc`) are not read: they are listed, and you save
  them as `.docx` and import those in a new import.
- **Files with a password** are refused: remove the password first.
- Merging several files into one page.

## Import again

The same files again make no new pages or files, also when you choose only some
of them or add others: a file that was imported before, byte for byte, is left as
it is. For newer versions of the files,
choose the earlier import as **Newer version of**: pages are matched by the name
and folder of their file, updated where the file changed, and kept where somebody
edited them in the wiki. Without that choice, a page whose path exists is a
conflict, and the files of a page that is kept are not added.

## Limits and safety

Every file is treated as hostile. It is read in a process of its own, without the
server's environment, which is stopped after 60 seconds or above 1 GiB of memory.
A file that is damaged, protected or too large is listed with the reason, and the
others are imported.

| | Limit |
| --- | --- |
| One document | 100 MB |
| PDF | 2,000 pages and 4 million characters |
| Pictures and attached files of one document | 150, together 100 MB |
| Comments of one document | 2,000 |
| All files of one job | `KAWAII_WIKI_MIGRATION_MAX_SOURCE_MB` (2 GB) |

PDF files are read with [pdf.js](https://github.com/mozilla/pdf.js), which the
wiki already used to search the text of attachments, so this adds no dependency.
