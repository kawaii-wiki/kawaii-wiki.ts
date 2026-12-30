<!-- i18n: language-switcher -->
[English](BASES.md) | [日本語](BASES.ja.md)

# Bases

A Base is a table whose rows are pages. Each row has a title, a text, comments
and a history like any other page, and in addition a value for every property of
the Base. The same rows can be shown in several views, as a table or as a board,
and in the text of other pages.

## Make one

- **In the text of a page**: open the editor and choose **Base** in the toolbar
  or after `/`. This writes a fence with the id of a view:

  ````markdown
  ```base
  view: 74876a69-e13a-42e0-9f9a-d9630411f6b4
  ```
  ````

- **Below the text**: choose **Add a Base** in the menu of the page.
- **A view of a Base that exists already**: the dialog in the editor offers it.
  Such a view has a filter and an order of its own. The rows are the same.

New rows become pages below the page of the Base, with its status; when that
page is planned for later, they wait for the same moment. A default value that
leads to a page or person who is gone is left out. A page that exists can be made
a row through the API. The navigation leaves out the rows of the Bases that the
reader can see.

## Who may see and change it

| What | Who |
| --- | --- |
| The Base, its properties and views | Whoever may read the page it belongs to |
| Changes to these, adding and copying views | Whoever may edit that page |
| A view in the text of another page | Whoever may edit that page |
| Deleting the Base | Whoever may delete its page |
| A row and its values | Whoever may read the page of the Base **and** the page of the row |
| New rows | Whoever may edit the page of the Base and create pages below it |
| Taking a row out | Whoever may edit both pages |
| Changes to the values of a row | Whoever may see the Base and edit the page of the row |

There are no other permissions. Whoever may edit the Base or one of its rows can
look for people to put into cells. Rows that a reader may not see are left out
before anything is filtered, counted, grouped or added up, so that no number,
no group and no event tells that they exist. A value that refers to a page, a
person or a file the reader may not see remains as an id without a name. A file
in a cell counts as used by the page of the row, so it is not offered for
clean-up, and it is only listed for people who may see such a page.

Trying out a filter, an order or a group changes nothing for others until an
editor saves the view. A link to a view carries settings that are not saved.

## Properties

| Type | Value in the API |
| --- | --- |
| `text`, `long_text`, `url`, `email`, `phone` | Text: at most 2,000 characters, 50,000 for `long_text` |
| `number` | A number |
| `select`, `status` | The id of an option |
| `multi_select` | A list of option ids |
| `date` | `{"start": "2026-12-29", "end"?: …}`, or times such as `2026-12-29T09:30` with a `timeZone` |
| `person`, `page`, `file` | A list of ids |
| `checkbox` | `true`, or nothing |
| `created_at`, `created_by`, `updated_at`, `updated_by` | Follow from the row and cannot be set |

- An empty cell is `null` when it is written, and missing when it is read.
- Options have an id, so an option can be renamed, recoloured and moved without
  touching the rows.
- A day is the same day for everyone. A time is stored with its time zone and
  shown on the reader's clock.
- Changing the type of a property shows first which cells cannot be converted,
  and what they say. Nothing is changed before that is accepted. A cell is listed
  whenever the new type cannot hold all of it: a text is only a yes or no, a
  number, a date, a person or a page when the whole of it says so.
- Options and the list of lost cells come from the rows that the editor can see.
  If a row they cannot see would lose its value or need a new option, the change
  is refused, and someone who sees every row has to make it.
- A type that this version does not know is kept with its values. It is shown
  as it is and cannot be edited.

## What happens when something is deleted

| Deleted | Effect |
| --- | --- |
| A row's page is moved to the trash | The row disappears and comes back with the page |
| A row's page is purged | The row and its values are gone |
| A row is taken out of the Base | The page stays, its values are gone |
| A property | Its values are gone. Views, filters and orders that used it go on without it |
| A view | Texts that showed it say that it is missing. The last view of a Base cannot be deleted |
| The Base | Its properties, views and values are gone. The pages of its rows stay |
| The page of the Base is moved to the trash | The Base disappears and comes back with the page |
| The page of the Base is purged | The same as deleting the Base |
| A person, page or file that a value refers to | The value keeps the id and is shown as unknown. If the page comes back, so does its name |

An archived Base can be read, but not changed, until it is restored. That
includes the views of it in the texts of pages.

## Filters, orders, groups and totals

A filter is a condition, or a group of filters:

```json
{ "and": [
  { "property": "PROPERTY_ID", "operator": "is_not", "value": "OPTION_ID" },
  { "or": [
    { "property": "DUE_ID", "operator": "within", "value": "this_week" },
    { "property": "DUE_ID", "operator": "empty" }
  ] }
] }
```

| Kind of property | Operators |
| --- | --- |
| Text, and `title` | `is`, `is_not`, `contains`, `not_contains`, `starts_with`, `ends_with`, `empty`, `not_empty` |
| Number | `is`, `is_not`, `gt`, `gte`, `lt`, `lte`, `empty`, `not_empty` |
| Select, status | `is`, `is_not`, `any_of`, `none_of`, `empty`, `not_empty` |
| Multi-select, person, page, file | `contains`, `not_contains`, `any_of`, `none_of`, `all_of`, `empty`, `not_empty` |
| Checkbox | `is` |
| Date, created, edited | `is`, `before`, `after`, `on_or_before`, `on_or_after`, `between`, `within`, `empty`, `not_empty` |

Periods for `within` are `today`, `yesterday`, `tomorrow`, `this_week`,
`last_week`, `next_week`, `this_month`, `last_month`, `next_month`,
`past_7_days`, `past_30_days`, `next_7_days` and `next_30_days`. Weeks begin on
Monday. Which day it is depends on the `timeZone` of the query.

Empty cells come last, whether the order is ascending or descending. Rows that
are equal in every sort follow the order of the Base, so that a page of results
never repeats or skips one.

## How queries run

SQL only fetches. What matches, how it is ordered and what it adds up to is
decided by the same code for SQLite, libSQL, PostgreSQL and MySQL, so that every
database gives the same answer.

- **Without an order, a group or a total**, rows are read in their own order
  through the index `(base_id, position, page_id)` of `base_rows`, a portion at a
  time, until the page of results is full. The size of the Base does not matter.
- **With one of these**, every row has to be looked at. The rows come through the
  same index, and only the columns that the query names through the index on
  `property_id` of `base_cells`. The other values are read for the rows of the
  answer only, by primary key.

There is deliberately no index on values: they are JSON, and the four databases
compare text, numbers and times differently. The limits below keep the work of
one query bounded instead.

| Limit | Value |
| --- | --- |
| Rows in one answer | 200 |
| Rows that a query with an order, a group or a total may look at | 50,000 |
| Time of one query | 5 seconds |
| Conditions of a filter, and depth of its groups | 50, and 4 |
| Conditions and groups of a filter together | 100 |
| Properties to sort by, and levels of groups | 10, and 2 |
| Groups in one answer, those within others included | 200 |
| Rows of all groups of one answer together | 1,000 |
| Properties and views of a Base | 200, and 100 |

A query beyond a limit is refused with a message that names it. It is never cut
short in silence. A query that takes a second or more is logged as a warning
(`type: bases`, `action: slow_query`) with the Base, the time, and what the query
did, but none of its values.

## API

All routes take the usual `Authorization` header. The ids of Bases, properties,
views, options and rows never change; the id of a row is the id of its page.

| Route | Purpose |
| --- | --- |
| `GET /api/bases` | The Bases that you may see |
| `POST /api/bases` | Make a Base on a page: `{page, name?, properties?}` |
| `GET`, `PATCH`, `DELETE /api/bases/:id` | Read, rename, archive or delete one |
| `GET /api/page/bases?path=` | The Bases of a page, and its values if it is a row |
| `POST /api/bases/:id/properties` | Add a property |
| `PATCH`, `DELETE /api/bases/:id/properties/:propertyId` | Change or delete one. `dryRun` reports what a new type would lose; `acceptLoss` goes through with it |
| `POST /api/bases/:id/views` | Add a view, or copy one with `copyOf` |
| `GET`, `PATCH`, `DELETE /api/base-views/:viewId` | Read, change or delete one |
| `POST /api/bases/:id/query` | Read rows: `{view?, filter?, sorts?, groupBy?, aggregates?, search?, cursor?, limit?, count?, timeZone?}` |
| `POST /api/bases/:id/rows` | Add a row: `{title, values?, content?, after?}` |
| `POST /api/bases/:id/rows/adopt` | Make an existing page a row: `{path}` |
| `GET`, `PATCH`, `DELETE /api/bases/:id/rows/:rowId` | Read a row, change its values or place (`after` or `before` another row), or take it out of the Base |
| `GET /api/pages?rows=exclude` | The pages that are not rows |

**Two people at once.** Changes to properties and views carry the
`expectedVersion` they are based on. A change to a row can carry `expected`, the
values it replaces, and is refused with 409 only if one of *these* changed
meanwhile. Changes to different cells of a row do not get in each other's way.

**Pages of results.** `cursor` continues where an answer ended, also after rows
were added or removed in between. It belongs to one query: with another filter or
order it is refused.

**Events.** `/api/events` announces `{"type": "base:changed", "base": …, "row"?: …}`
to those who may see it. It carries no values; read the rows again.

**Audit.** Every change is in the audit log as `base.*`, changes of cells with the
value before and after.

**Webhooks and automation.** Webhooks get the same changes, with the event types
of the audit log (`base.row.create`, `base.row.update`, `base.property.update`
and so on) and `{base: {id, page}, page?: {id, path}, changes}`; `page` is the
row. Automation rules can start on `base.row.create` and `base.row.update`, and
their conditions look at the page of the row. An export sends nothing.

A Base in a [personal space](SPACES.md) is in neither of the two. All of its rows
are in that space, and a page of a personal space is no row of a Base elsewhere.

## CSV

**Export** saves the rows and properties that a view shows, in its order, as
UTF-8 with a byte order mark, so that spreadsheet programs read it. People are
written by name, pages by path, files by name. A cell that a spreadsheet would
run as a formula gets an apostrophe in front, which the import takes off again.
What the reader may not see is left out. Files, and the values that follow from
a row (created, edited), are written for information and are not read back. The
text of the pages is not in the file.

**Import** needs the right to edit the page of the Base. The file is read in the
browser (UTF-8, Shift_JIS, EUC-JP, UTF-16 or Windows-1252; comma, semicolon or
tab), each column is matched to the title, the text of the page, a property or a
new property, and a check says what would happen before anything changes. A cell
that does not fit stays empty and is listed; a row without a title is left out.
The rows are sent in parts of 100. A part that is sent again, because its answer
was lost, creates nothing twice.

| Limit | Value |
| --- | --- |
| Rows and columns of a file | 10,000, and 250 |
| Characters of a file | 20,000,000 |
| Rows of an export | 50,000 |

| Route | Purpose |
| --- | --- |
| `POST /api/bases/:id/export` | A CSV file: `{view?, filter?, sorts?, search?, columns?, timeZone?}` |
| `POST /api/bases/:id/import` | Rows from a CSV file: `{columns, rows, format?, importId?, firstRow?, dryRun?}` |

Queries are limited to 600 a minute, exports to 20 and import parts to 240, for
each person.

## Backup

The site export (`GET /api/export/site`) contains every Base with its
properties, views, rows and values. The site import takes the JSON file; from a
ZIP export, take `manifest.json`. Ids stay the same, so views in texts keep
working. References to pages follow the pages to another server; people and files
are kept if they exist there, and the result of the import counts what was left
out. A Base that is there already is replaced as a whole or not at all. Rows
that were added to it after the backup was made stay rows.

The [export of one space](SPACES.md) contains the Bases of its pages in the same way.
