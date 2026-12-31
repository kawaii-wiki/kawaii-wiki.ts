<!-- i18n: language-switcher -->
[English](BASES.md) | [日本語](BASES.ja.md)

# Bases

A Base is a table whose rows are pages. Each row has a title, a text, comments
and a history like any other page, and in addition a value for every property of
the Base. The same rows can be shown in several [views](#views), from a table to
a calendar or a chart, and in the text of other pages.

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

A column can also be [limited](#limiting-a-property) to people and groups. There
are no other permissions. Whoever may edit the Base or one of its rows can
look for people to put into cells. Rows that a reader may not see are left out
before anything is filtered, counted, grouped or added up, so that no number,
no group and no event tells that they exist. A value that refers to a page, a
person or a file the reader may not see remains as an id without a name. A file
in a cell counts as used by the page of the row, so it is not offered for
clean-up, and it is only listed for people who may see such a page.

A [page restriction](PAGE_ACCESS.md) on a row, or on the page of a Base, holds
in all of this. Somebody left out learns nothing of the page from views,
templates, buttons or links. **Can view** lets them read it, not add to it,
change it, or link to it through a two-way relation.

Trying out a filter, an order or a group changes nothing for others until an
editor saves the view. A link to a view carries settings that are not saved.

## Limiting a property

A salary or a private note can stay in the Base and be for some people only.
Whoever manages the space of the Base's page opens the menu of the column,
chooses **Who can see this…** and picks people and groups. They always see it
themselves. Without a limit, a property is for everyone who may open the page.
Only they set, change or lift a limit; the others who see the property can look
up who does. A property that shows when or by whom a page was made or changed
cannot be limited, and neither can one of files: files are also listed with the
attachments of the page.

Those who see a limited property change it as they change any other. To
everybody else the Base behaves as if it did not have the property:

- It is left out of the properties, of views and of rows. A view that filters,
  sorts or groups by it shows them its rows without that part, and says so.
  Asking for a filter, sort, group or total on it is refused. When they save a
  view, what it says about the property stays.
- What is built on it is limited with it, however far: formulas and rollups that
  read it, the other side of a two-way relation, and buttons that write it.
- The search of the wiki, its MCP tool and questions to the AI do not match its
  values, so that neither a hit nor a missing one tells what a row holds.
- A CSV file, a template and a backup made by them do not have it. An
  automation about it is not listed for them.
- Audit entries and webhooks say that it changed. What it holds, what a view
  filters it by and what an automation sets it to read `[restricted]`.
- What would destroy or move values that they cannot see is refused: deleting
  the Base, taking a row out of it, moving its page to another space, and
  restoring a file over it.
- Its name stays taken, so that nobody types the same things into a second
  property of that name.

A new row gets the default and the template values of a limited property, also
when the person who adds it cannot see that property.

A [form](#forms) can ask about a limited property: whoever fills it in writes
it, as long as the person behind the form sees it. Otherwise the form closes. An
automation that watches a limited property stops when the person behind it no
longer sees it.

A file that those who see the property export holds it without the limit. A
restore never takes a limit off, also with a file from before the limit was set.
A backup of the whole site has all properties with their limits. On another
installation, where the people and groups are not the same, only those who
manage the space see a limited property until it is set again.

The limit is about what a property holds. That a row changed, and when and by
whom, is told to everyone who may see the row, and the audit log and a refused
duplicate name tell that a property of that name exists.

## Finding rows in the search

The search of the wiki also finds a row by what stands in its values. The result
says which value holds the word, and goes on with the row's choices, people and
dates, for example `Notes: waiting for Kerberos · Status: Blocked`. The words of
a query may be spread over the title, the text and the values, and a word after a
minus rules a row out wherever it stands. The quick search (Ctrl+K, or the
magnifier on a narrow screen) looks at titles, and offers the search of all text
below the first of them.

| Found by | Not found by |
| --- | --- |
| Text, number, URL, email and phone | Formulas and rollups |
| The names of selected options and statuses | Names of files in values |
| Dates, written as `2027-03-14`, `2027/3/14`, `3/14`, `3月14日` or `2027/3` | Check marks |
| The names of people | Created and edited times and people |
| The titles of linked pages and rows | |

A word in a value is found from its start: `block` finds `Blocked`, `lock` does
not. Japanese and other writing without spaces is found anywhere. Searching in
titles only leaves the values out.

A value is found by whoever may read it: the page of the Base **and** the page of
the row. A linked title, or a relation to another Base, is found only by whoever
may read that too. What somebody may not read adds nothing to their results,
excerpts or totals, and does not rule out a row for them.

Values are not copied into the search index. They are read from the database when
somebody searches, with every search backend, so nothing has to be rebuilt and
nothing can fall behind a change, a restore or a new restriction. The price is a
read of the values for each search: on a laptop with SQLite, a search of a Base
of 10,000 rows with 6 values each takes about 0.1 seconds for a word that no row
has and 0.4 seconds for a word that every row has. A larger Base takes longer,
but the server answers other requests meanwhile.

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
| `relation` | A list of row ids, see [below](#relations-formulas-and-rollups) |
| `formula`, `rollup` | Worked out when read; cannot be set |
| `button` | No value; see [Buttons](#buttons) |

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

## Views

Every layout but the form reads its rows through the same query, so the same filters, the same
permissions and the same limits hold for all of them. A view has a `type` and its
settings (`config`):

| `type` | What it shows | Settings of its own |
| --- | --- | --- |
| `table` | Rows and columns, with totals | |
| `board` | Cards in one column for each value of `groupBy` | |
| `list` | One row below the other, with sub-items indented | |
| `gallery` | Cards | `cover`: a file property whose first picture is shown |
| `calendar` | A month, with one bar over the days that a row lasts. A narrow window lists the days that have rows | `date`: a date, created or edited property |
| `timeline` | Bars over five weeks, a quarter or a year, with today marked and what each row waits for | `date`, and `endDate` if a row lasts to another property |
| `chart` | One number for each group, as bars or a line, and written out | `chart` (`bar`, `column` or `line`), `groupBy`, and the first of `aggregates`; without one, the rows are counted |
| `form` | Questions whose answers become rows; see [Forms](#forms) | `form` |

`groupDates` says whether a group by a date is a `day` (the default), a `week`
that begins on Monday, a `month` or a `year`. A calendar and a timeline ask for
the rows that touch their days (`range` in the query), 200 at a time.

The month of a calendar and the period of a timeline are not part of the view.
At its closest a timeline shows five weeks from the Monday of the week before,
so that what has just passed and what comes next are both there.

A calendar and a timeline read their rows by date, the earliest first, unless the
view sorts by something else. Each row tells its status and its person: the first
property of the type status (or a select called status) and the first of the type
person, in the order of [the page of a row](#the-page-of-a-row). Where seven days
do not fit side by side, the calendar names each row once, under its first day in
the month, or under today while it is under way.

With a status property, a row whose last day has passed and whose status is not
one of the finished ones is marked **Overdue**, and a finished row steps back:
its title is grey, and its bar in the timeline is faint. A select does not say
which of its options finish a row, so nothing is marked then.

### Moving dates in a calendar and a timeline

Those who may edit a row can change its date where they see it:

| To | With a mouse or a pen | On a touch screen | With a keyboard |
| --- | --- | --- | --- |
| Move a row to other days | Drag its name in the calendar, or its bar in the timeline | Hold it for a moment, then drag | Focus it, then Shift with left or right (a day) or up or down (a week) |
| Change the first or the last day | Drag an end of the bar in the timeline, or choose the days in the dialog | Hold an end, then drag, or use the dialog | The dialog |

The dialog opens from the dates below a name in the timeline, and from **Change
date** in the list that a narrow calendar shows. Escape ends a drag without a
change, in the month where it began. A drag towards the top or the bottom of the window scrolls the page. In a
calendar, a row held over **previous month** or **next month**, above the month or
in the bar that shows while dragging, turns the month, to drop it on a day there.

A move keeps the length of the row and its time of day. With `endDate`, a move
takes both properties along. Dates that are filled in by themselves (created and
edited time) do not move. In a timeline of a year, dragging moves by whole weeks.
In the dialog the first and the last day are chosen on their own.

The line at the bottom of the view says what was moved from where to where and
offers **Undo move** (also Ctrl+Z or Cmd+Z inside the view), for the moves made
since the Base was opened, also after another of its views was looked at. It says
while a move is still being saved. After the first one, the button names the row it would move
back. A save
names the dates it replaces: when somebody else changed them in the meantime,
nothing is written over, the row is shown as it is now, and the move can no
longer be undone.

## The page of a row

The properties of a row are shown beside a table (open a row) and above the text
of its page. Whoever may edit the Base chooses there, with **Arrange
properties**, which of them show and in what order. It is one arrangement for the
whole Base and for everyone. The ones that are unchecked stay one click away
behind **Show more**: this keeps the page short and is not a permission. A
property added later shows after the arranged ones. A locked Base cannot be
arranged, and when somebody else arranged it in the meantime, nothing is written
over.

In the API, `GET /api/bases/:id` answers `rowLayout`: each property that you are
shown, in order, with `hidden`. `PATCH /api/bases/:id` with `rowLayout` saves
one (`[{"property": ID, "hidden"?: true}]`; what it leaves out follows, shown).
Send the `rowLayout` that you read as `expectedRowLayout` to be refused (409)
instead of writing over another change. An arrangement that shows everything in
the order of the Base, such as `[]`, is not stored, so the pages of rows go on
following the order of the properties. Properties that you are not shown keep
their places.

## Carrying unfinished rows to the next sprint

When a sprint ends, **Carry unfinished rows to the next sprint** in the menu of
the Base moves what is left in one step. Choose the sprint that ends and the one
that follows. (The property that tells the sprint, a select, a multi-select or a
relation, is asked for only where the names leave it open.) The dialog names the
rows before anything is written: all rows of that sprint in the whole Base,
whatever the view shows, that are not in a finished status (or whose checkbox is
not checked, in a Base without a status). Uncheck those that are to stay. Rows
that you may not edit stay, and rows that you cannot see are neither moved nor
counted. A row that is in several sprints keeps the others. Only the sprint
changes; dates stay as they are.

The rows are written one by one, as if each were changed by hand, so automations
and webhooks run for them. A row that was finished or moved in the meantime is
left as it is. **Undo carry-over** puts back the rows that are still in the new
sprint, until you close the message, leave the Base or reload the page. After
**Stop** or a lost connection, one button moves the rows that were not reached.
After a closed tab they are still in the old sprint: carry over again.

It runs when somebody asks for it: there is no trigger by date.

## Sub-items and dependencies

A two-way relation of a Base with itself can have a role:
`{"relation": {"base": ID, "twoWay": true, "inverseName": …, "role": …}}`. A
Base has at most one of each. **Add sub-items and dependencies** in the menu of a
Base makes both.

| Role | The property names | The other side names |
| --- | --- | --- |
| `subitems` | The parent of a row (one row) | Its sub-items |
| `dependencies` | What a row waits for | What waits for it |

- A write that would make a row its own sub-item, or let it wait for itself, also
  through other rows, is refused. Only loops through rows that the editor can see
  count, because refusing over a hidden row would tell of it. Such a loop can
  therefore come to be; the views show each row once all the same.
- Nothing is deleted with a parent or with a row that others wait for. A row
  whose page is in the trash is not linked until the page comes back; a row that
  is purged or taken out of the Base loses its links. Its sub-items stay.
- When one of the two properties is deleted, the other goes on as a plain
  one-way relation.
- The sides keep their settings: a parent stays one row.

The check is made for one server process at a time. With several servers on one
database, two writes at the same moment can still close a loop.

## Templates

A template is what a new row can start from: a title, the text of the page and
values. Whoever may edit the page of the Base can make, change and delete them,
and only they see them. One of them can be the default, which a new row gets
unless the request says otherwise (`template`: an id, or `null` for none). Values
that are given with the row come first. A template cannot hold files.

A template gives only what the one who uses it may write: values of properties
they are not shown, and links to rows and pages they cannot see, are left out.
Saving a template keeps what its editor was not shown.

A Base has at most 50 templates, with 100,000 characters of text each.

## Buttons

A property of the type `button` holds no value. It does something when it is
pressed: `{"button": {"actions": [ … ]}}`, at most 10 actions, in order.

| Action | Meaning |
| --- | --- |
| `{"type": "set", "property": ID, "value": …}` | Writes a value into the row of the button. `"token": "today"` or `"now"` for a date and `"me"` for a person stand for the moment and the one who presses |
| `{"type": "add_row", "base": ID, "title"?: …, "template"?: ID, "link"?: ID}` | Adds a row to a Base. `link` is a relation of that Base with this one, which then links the new row to the row of the button |

**A button does nothing that the one who presses it could not do by hand.** Its
settings only say what to do. At each press it is checked, with the rights of
that person, that they may edit the row, or add rows to the other Base. If one
action is not allowed, none is carried out. The actions are not one transaction:
if one fails for another reason, those before it stay, and once a row was added
the same `requestId` is not run again. A button that leads to a Base is listed
only for readers who can see that Base.

A request can carry a `requestId`; the same one sent again does nothing twice,
and names only what the person may still see.
Presses are limited to 120 a minute for each person, and are in the audit log as
`base.button.run`, next to the changes that they made.

## Forms

A view of the type `form` asks for some properties of a Base, and each answer
becomes a row. Its settings are `{"form": {"title"?, "description"?, "thanks"?,
"fields": [{"property": ID, "label"?, "help"?, "required"?}], "respondent"?: ID}}`.
The property `title` is the title of the row, which every form asks for. A form
is a view of the Base itself, not of a page. Making the view takes no answers
yet: someone who may edit the page of the Base has to open it.

| Who can answer | What it needs |
| --- | --- |
| `members`: signed-in people who can see the page of the Base, also those who may only view it | |
| `public`: anyone with the link, without signing in | Public links turned on for the site and the space, a page of the Base that has no restriction and is in no personal space, and no question for files |

An open form has an address, `/_form/<token>`. Changing who can answer gives it
a new one, and closing it ends the address.

**Each answer is added with the rights that the person who opened the form has
when it arrives.** The form takes no answers once that person can no longer sign
in, see or edit the Base, or create the row; when the Base is archived; and when
public links are turned off or the page gets a restriction. A restore of a Base,
also over the Base that is there, leaves its forms closed.

**Opening a form approves what it shows and takes.** It closes when

- the view is changed by someone who could not open it;
- a property that it asks gets another type, whoever changes it;
- a property that a public form asks gets a new or renamed option, also one that
  is added while a cell is edited or a CSV file is imported.

This keeps values of rows, which can end up among the options, from reaching
someone outside without anyone's say. Removed, reordered and recoloured options
leave the form open. If someone who could open the form saves the view, they
stand behind it from then on; after a change of a property, open the form again.

A form can ask for text, long text, numbers, select, status, multi-select,
dates, checkboxes, URLs, email addresses, phone numbers and, from signed-in
people only, files. It cannot ask for people, pages, relations or computed
properties. `respondent` is a person property that a form for signed-in people
fills in with whoever answers.

Whoever fills a form in learns its texts, its questions and their options, and
nothing else: no rows, no views, no other properties. The answer is confirmed
without showing the row. A form that does not exist and one that takes no
answers are not told apart.

**Files.** A public form takes none. On a form for signed-in people a file is
uploaded first, which needs the right to upload, and only files uploaded by the
one who answers are accepted.

**Against misuse.**

- An answer is JSON of at most 512 KB, and is refused from pages of other sites.
- It carries a ticket that the server signed when the form was loaded. It is
  taken no sooner than 2 seconds and no later than 24 hours after that, and one
  ticket makes one row.
- A field that people do not see catches scripts that fill in everything.
- A visitor can load forms 60 times and send 5 answers a minute, and one form
  takes 30 answers a minute from everyone together.
- A form closes after 500 answers, or after another number up to 10,000 that is
  given when it is opened. Only answers that made a row count, towards this and
  towards the 30 a minute.
- A long text holds 10,000 characters in a form, and a title 200.
- The token is left out of the request log, and search engines are asked not to
  index the page.

What an answer sets off is bounded like any other change: see
[Automations](#automations).

## Automations

An automation does something by itself when a row is added or changed. Whoever
may edit the page of the Base manages them, under **Automations** in the menu of
the Base or over the API:

```json
{
  "name": "Note when it was done",
  "trigger": { "type": "row_changed", "property": "STATUS_ID", "value": "OPTION_ID" },
  "actions": [{ "type": "set", "property": "DONE_ON_ID", "token": "today" }, { "type": "webhook" }]
}
```

| Trigger | Sets off when |
| --- | --- |
| `{"type": "row_added"}` | A row is added: by hand, by a form, a button or another automation, or a page is made a row |
| `{"type": "row_changed", "property": ID, "value"?: …}` | The property of a row changes. With `value`, when it gets this text, number, option or checkbox state |

A CSV import and a restore of a backup set off none. A change that arrives from
the other side of a two-way relation, and a computed value that follows from
another row, set off none either.

The actions are those of a [button](#buttons), at most 10 and in order, and
`{"type": "webhook"}`. `"me"` stands for whoever made the change that set the
automation off; after an answer to a public form it stands for nobody, and
nothing is written for it.

**An automation acts with the rights that the person who saved it last has when
it runs**, and does nothing that they could not do by hand. Saving it, also just
switching it on, makes you that person; switching it off does not.

**Webhooks.** The webhook action sends the event `base.automation.notify` to
the webhooks that an administrator has set up for it. An automation holds no
address of its own, so it can reach nothing that the webhooks of the site cannot,
and those refuse private and internal hosts. The event names the automation, the
Base and the row, but none of their values. Nothing is sent from a personal
space.

**Runs.** A run is noted before it starts, so that a change sets it off once. It
is not part of the change that set it off. A run that fails because something
changed at the same moment or because the server was busy is tried again, as
often as webhook deliveries are (`KAWAII_WIKI_WEBHOOK_MAX_ATTEMPTS`, 3 unless
set), and goes on after the actions that are done; an added row is not added
twice. Actions are not one transaction: those before a failure stay.

**Loops.** One automation never runs twice in a chain of automations that set one
another off, a chain has at most 5, and one change by a person leads to at most
50 runs. What is left out is listed as not run.

Whoever may edit the Base sees the runs of the last 30 days, the latest 50, for
rows that they can see; the words of an error only for the person with whose
rights it ran. They do not see an automation that uses a property or a Base that
they are not shown. Every run is in the audit log as `base.automation.run`.

A Base has at most 20 automations. In a locked Base they can be switched off,
and nothing else about them can be changed.

## Locking a Base

Whoever may edit the page of a Base can lock it (`PATCH /api/bases/:id` with
`{"locked": true}`), and unlock it again. While it is locked, the server refuses
to add, change or delete properties, shared views and automations, to arrange the
pages of rows, to rename or delete the Base, and to make a two-way relation into it or take one apart from the other
side, over the API as much as in the web interface. Rows, their values, templates
and views on other pages stay open. A restore of one space leaves a locked Base
as it is, also the relations of other Bases with it; the restore of the whole
site replaces it.

## Relations, formulas and rollups

Three types of property follow from other rows or values. They are added to a
Base that exists, and are not converted to or from other types.

**Nothing of theirs is stored as a result.** Formulas and rollups are worked out
when they are read, for the person who reads, from the rows that this person may
see and from no others. A linked row that is hidden is not linked: it is not
listed, counted or added up, and a row that links only to hidden rows looks like
one that links to nothing. So two people can see different totals in the same
cell, and a change, the trash and a restore count the next time anything is read.

### Relations

A relation links rows of one Base to rows of another, or of the same one. Its
settings are `{"relation": {"base": ID, "twoWay"?: true, "inverseName"?: …},
"multiple"?: false}`, and its value is a list of row ids.

- A **one-way** relation is changed by whoever may edit the row. The other row
  only has to be readable.
- A **two-way** relation adds a property to the other Base that shows the same
  links, and either side can be edited. Adding it needs the right to edit that
  Base; linking and unlinking needs the right to edit the page of the other row
  too.
- A side with `multiple: false` holds one row. Putting a row into it takes out
  whatever it held, also a row that the editor cannot see, and from whichever
  side the link is made. A row that the editor does see only loses its link if
  they may edit it.
- What an editor sees is what they change. Apart from that, links to rows that
  they cannot see stay as they are.
- A cell takes up to 100 rows. It can hold more through the other side of a
  two-way relation; rows can then be taken out, but not added from this side.
- A relation is listed only for readers who can see the Base that it leads to,
  in the API, the views and the exports. The other side of a two-way relation is
  named after its Base, so that name would tell of it. Values that follow from a
  hidden relation are worked out as from no rows. A relation whose Base is gone
  is listed for administrators, who can remove it. Saving or copying a view
  keeps its filters, sorts, totals and columns on the relations that the saver
  is not shown.
- A row whose page is in the trash is not linked until the page comes back. A row
  that is purged or taken out of its Base loses its links.
- When the property of one side is deleted, the other keeps the links and goes on
  as a one-way relation. When the related Base is deleted, the relation is empty.
- A new relation does not reach into a [personal space](SPACES.md): from a Base
  in one, only a one-way relation can lead outside, and no Base outside can link
  to it. A Base that is moved into a personal space keeps its relations, and
  their rows are hidden from everybody else like any others there.

### Formulas

A formula is worked out from the other properties of its row:
`{"formula": {"expression": "prop(\"Price\") * prop(\"Count\")"}}`.
`prop("Title")` is the title of the page. Formulas are read by a parser and run
by an interpreter of their own; no part of one is ever run as code. A renamed
property keeps its place in the formulas that use it.

- **Values**: numbers, texts, yes or no, dates and lists.
- **Operators**: `+ - * / % ^`, `== != > >= < <=`, `and or not` (`&& || !`) and
  `condition ? then : else`. `+` joins texts when either side is a text.
- **Logic**: `if`, `ifs`, `and`, `or`, `not`, `empty`, `equal`, `unequal`
- **Numbers**: `add`, `subtract`, `multiply`, `divide`, `mod`, `pow`, `sqrt`,
  `cbrt`, `abs`, `sign`, `round`, `floor`, `ceil`, `exp`, `ln`, `log10`,
  `log2`, `pi`, `e`, `min`, `max`, `sum`, `mean`, `average`, `median`,
  `toNumber`
- **Text**: `concat`, `length`, `contains`, `lower`, `upper`, `trim`,
  `substring`, `repeat`, `split`, `join`, `toString`, `format`
- **Dates**: `now`, `today`, `dateAdd`, `dateSubtract`, `dateBetween`,
  `dateStart`, `dateEnd`, `dateRange`, `year`, `month`, `date`, `day`, `hour`,
  `minute`, `timestamp`, `fromTimestamp`, `parseDate`
- **Lists**: `at`, `first`, `last`, `slice`, `unique`, `sort`, `reverse`,
  `includes`

`prop("Name").lower()` means the same as `lower(prop("Name"))`. There is no
regular expression and no function that takes a function, such as `map`.

A formula means the same for every reader, in every language:

- An empty value makes the result empty, except where a function is about empty
  values (`empty`, `if`, `concat`, `join`, `split` and the like).
- Numbers keep 15 significant digits, so `0.1 + 0.2` is `0.3`. `round` goes away
  from zero at a half.
- A date is computed in its own time zone. `now()` and `today()` are UTC.
  `dateBetween(a, b, "days")` is `a − b`. `day` counts from 1 for Monday.
- Text is compared and counted by characters, not by the reader's locale.

The editor checks a formula while it is written and offers properties and
functions; the server checks it again. A formula whose names, arguments or types
do not fit is not saved. What can only be known from a row is an error of that
cell:

| Error | Meaning |
| --- | --- |
| `divide_by_zero` | A division or a remainder by zero |
| `invalid_number`, `invalid_date` | A result that is no number or no date |
| `type` | A value of another kind than the function takes |
| `missing_reference` | A property, or the Base of a relation, that is gone |
| `cycle` | It builds on itself, which only a restored backup can bring about |
| `limit` | Too much work for one cell or one request, or built on too deeply |
| `unsupported` | Written by a newer version |

In the API, a row has `errors` by property id next to `values`. The stored
formula has a `version`, the expression with property ids, the names the
properties had and the type of its result.

### Rollups

A rollup calculates one value from the rows of a relation:
`{"rollup": {"relation": ID, "target": ID, "function": …}}`. The target is a
property of the related Base, or `title`.

- Any property: `original`, `list` (each value once), `count`, `count_values`,
  `count_unique`, `count_empty`, `percent_empty`, `percent_not_empty`
- Numbers: `sum`, `average`, `median`, `min`, `max`, `range`
- Dates: `earliest`, `latest`, `date_range`
- Checkboxes: `checked`, `unchecked`, `percent_checked`

With no linked rows that the reader can see, counts are 0 and the others are
empty. A share is shown as a percentage; in formulas, filters and the API it is a
number from 0 to 1, like the totals of a view.

### Filters, sorting, export and events

A formula or a rollup is filtered, sorted, grouped and totalled as what it comes
to: a number, a yes or no, a date, or text. A relation is filtered like a
multi-select, by row ids.

A CSV export writes relations as paths and computed values as text; a cell with
an error reads `#divide_by_zero` and so on. The import does not read these
columns. A change in a Base is also announced for the Bases that link to it, so
that they are read again; an event that names a row only reaches those who
may see that row's page.

### Limits

| Limit | Value |
| --- | --- |
| A formula | 4,000 characters, 400 parts, 32 levels |
| Text and lists inside a formula | 10,000 characters, 1,000 items |
| Work of one cell | 20,000 steps |
| Work of one request | 5,000,000 steps and 200,000 links |
| Formulas and rollups that build on one another | 8 |
| Queries that compute at once, and that may wait | 4 and 32 for each server process; then `429` |

A formula or rollup that would build on itself, also through a relation, is
refused when it is saved. So is a change that would take something that builds on
it past the depth. A query that filters or sorts by computed values and
needs more work than this is refused; one that only shows them marks the cells
with `limit`.

### From Docmost and Notion

The documented core of Docmost formulas runs as written there. The
[import from Notion](NOTION.md#databases) makes a Base of each database and
translates its formulas and rollups; the report names what has no counterpart.

## What happens when something is deleted

| Deleted | Effect |
| --- | --- |
| A row's page is moved to the trash | The row disappears and comes back with the page |
| A row's page is purged | The row and its values are gone |
| A row is taken out of the Base | The page stays, its values are gone |
| A property | Its values are gone. Views, filters and orders that used it go on without it |
| A view | Texts that showed it say that it is missing. The last view of a Base cannot be deleted |
| The Base | Its properties, views and values are gone. The pages of its rows stay. Relations of other Bases that led to it are empty |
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
| Multi-select, person, page, file, relation | `contains`, `not_contains`, `any_of`, `none_of`, `all_of`, `empty`, `not_empty` |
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
| `GET`, `PATCH`, `DELETE /api/bases/:id` | Read, rename, archive, lock (`locked`), choose the default template (`defaultTemplate`), arrange [the pages of rows](#the-page-of-a-row) (`rowLayout`) or delete one |
| `GET /api/page/bases?path=` | The Bases of a page, and its values if it is a row |
| `POST /api/bases/:id/properties` | Add a property. `access` limits it: `{users: [ids], groups: [keys]}` |
| `PATCH`, `DELETE /api/bases/:id/properties/:propertyId` | Change or delete one. `dryRun` reports what a new type would lose; `acceptLoss` goes through with it. `access: null` lifts a limit; without `access` it stays. Only whoever manages the space changes `access` |
| `GET /api/bases/:id/properties/:propertyId/access` | For those who see the property: who else does, and for whoever manages the space, who can be chosen |
| `POST /api/bases/:id/views` | Add a view, or copy one with `copyOf` |
| `GET`, `PATCH`, `DELETE /api/base-views/:viewId` | Read, change or delete one |
| `POST /api/bases/:id/query` | Read rows: `{view?, filter?, sorts?, groupBy?, aggregates?, search?, cursor?, limit?, count?, timeZone?, groupDates?, range?}`. `range` is `{property, end?, from, to}`: the rows whose dates touch those days |
| `POST /api/bases/:id/rows` | Add a row: `{title, values?, content?, after?, template?}` |
| `GET`, `POST /api/bases/:id/templates` | List or make templates: `{name, title?, content?, values?}` |
| `PATCH`, `DELETE /api/bases/:id/templates/:templateId` | Change or delete one |
| `POST /api/bases/:id/rows/:rowId/buttons/:propertyId` | Press a button: `{requestId?}` |
| `GET`, `PUT`, `DELETE /api/base-views/:viewId/form` | Whether the form of a view is open; open or change it with `{audience, maxAnswers?}`; close it |
| `GET`, `POST /api/forms/:token` | What a form asks, without any other rights; send an answer as `{ticket, values}` |
| `GET`, `POST /api/bases/:id/automations` | List automations and their runs; make one: `{name, enabled?, trigger, actions}` |
| `PATCH`, `DELETE /api/bases/:id/automations/:automationId` | Change, switch or delete one |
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

**Webhooks and automation rules.** Webhooks get the same changes, with the event types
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
A locked Base gets no new options, and the check lists the cells that would need
one.
Imported rows set off no [automations](#automations). The rows are sent in parts
of 100. A part that is sent again, because its answer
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
properties, views, rows and values, whether it is locked, how the pages of its
rows are arranged, and its templates. The
export of one space takes the templates only where whoever exports may edit the
page of the Base; where it leaves them out, a restore keeps the default template
that is there. The site import takes the JSON file; from a
ZIP export, take `manifest.json`. Ids stay the same, so views in texts keep
working. References to pages follow the pages to another server; people and files
are kept if they exist there, and the result of the import counts what was left
out. Relations are written as links, and formulas and rollups as their settings:
their values are worked out again. A Base that is there already is replaced as a
whole or not at all. Rows that were added to it after the backup was made stay
rows.

A file names a link to a page that it carries, and another one only if whoever
exports may see it. It lists a relation only if the Base that it leads to is in
the file or visible to them. A restore keeps what the file cannot tell:

- links to pages that the file does not carry;
- relations with Bases that are not restored with the file. Their two-way
  relations are not changed.

Otherwise the site import puts the links of the file in place of those that are
there, also in personal spaces that the administrator cannot open. The import of
one space changes no more than whoever imports may change. It also keeps:

- links to rows that they may not see;
- links of a two-way relation to and from rows that they may not edit. Where the
  other side holds one row only, such a link stays, and the one of the file is
  left out and counted.

When one side of a two-way relation was removed after the backup, the links went
over to the other side. Restoring that side alone leaves them there; restoring
both Bases makes the relation two-way again.

Automations are exported with their Base by those who may add rows to it. A
restore switches them off, unless the automation that is there is the same, and
makes whoever imports the person they act for. Which forms are open is not in a
backup: restored forms are closed.

The [export of one space](SPACES.md) contains the Bases of its pages in the same way.
