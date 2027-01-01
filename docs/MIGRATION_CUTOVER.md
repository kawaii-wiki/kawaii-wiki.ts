<!-- i18n: language-switcher -->
[English](MIGRATION_CUTOVER.md) | [日本語](MIGRATION_CUTOVER.ja.md)

# Cut over from Confluence

This is the order in which to move a Confluence that people are using: rehearse,
freeze, run the last import, check, open, and watch. It uses
[import jobs](MIGRATION.md) and the [Confluence importers](CONFLUENCE.md), and it
has not been run against a real Confluence site: rehearse it before you depend on
it.

## Before you start

- Name who decides to go ahead or not, and who can turn back.
- Use an account of Confluence that reads everything that has to move. What it
  cannot see is not imported and not counted.
- Take a [backup](UPGRADING.md#backup-and-restore-matrix) of the wiki and try
  restoring it once. Back up Confluence as well.
- Prepare the [spaces](SPACES.md) that the pages go to **for members only**, with
  the people who check the import as members. Nobody else reads it before the
  release. The pages of a Confluence space go under its key (`DOCS` becomes
  `docs/…`): make the wiki space with that key and leave **Folder** in the job
  empty, or the key appears twice.
- See what webhooks, automation rules and the Git mirror of the wiki send when
  pages are written, and pause what must not leave before the release.

## Rehearse

Before the first import, [try the source](CONFLUENCE.md#try-it-on-your-confluence):
the check and preview alone, from a command line, with nothing written.

1. Import into the members-only spaces, over the source that the cut-over will
   use. Note how long reading takes: the last run before the release reads
   everything again, so it takes about as long. Choose **Status of new pages**
   with care: a draft is read only by those who can edit it, so a release of
   drafts shows readers nothing. A newer import keeps the status that a page has
   here.
2. Connect [people and groups](MIGRATION.md#people-and-their-names).
3. Read the [checks](MIGRATION.md#checks-before-a-cut-over) on the job; when its
   files are more than 1 GiB together, also **Compare the contents of the files
   too**. See to everything that stops a release, and decide what to do with each
   warning. Compare a few pages with Confluence, and the restricted ones with
   accounts that may and may not read them. Open their pictures and files too;
   behind a proxy, or with the web app on an origin of its own, read
   [files in the browser](PAGE_ACCESS.md#files-in-the-browser) first.
4. Edit a page of the import here and run a newer version of it with **Keep it,
   and hold the release until each conflict is decided**, so that whoever decides
   has seen a conflict before.
5. Drill the way back: roll a job back, see what stays and why, and import again.

## Freeze

Announce the time first. Then make Confluence read-only:

- **Data Center:** turn on
  [read-only mode](https://confluence.atlassian.com/doc/using-read-only-mode-for-site-maintenance-952624304.html)
  in **Administration > General Configuration > Maintenance**. Apps may still
  write; disable the ones that Confluence lists there as incompatible.
- **Server, and Cloud:** there is no such switch. Take away the permissions to
  add, edit and delete pages, blog posts, comments and attachments in each space
  that moves. Keep the permission to view as it is: the importer needs it, and
  the checks compare who could view. Write down what you changed, so that you can
  put it back.

Check with an ordinary account that nothing can be edited.

## The last import

1. Create a job for the same source and choose the last import under **Newer
   version of**: its settings are filled in. Take **Keep it, and hold the release
   until each conflict is decided**, and see that restrictions and the space for
   restricted content are as in the rehearsal. (An import over a connection has
   no such choice: it is known by its address, so set these again.)
2. The check and the preview run on their own. Read the checks before anything
   is written.
3. Decide the conflicts now: after the import they can only be decided in the
   preview of another one. Import into the wiki, and run the checks again.

If a step stops, choose **Continue**: it goes on where it stopped and writes
nothing twice. If the source is busy, the job waits by itself. Do not start a
second job for the same source meanwhile.

## Go or no go

Go ahead when all of this holds:

- [ ] The checks show nothing that stops the release.
- [ ] Each warning has somebody's decision, above all drafts, changes that are
      replaced, items left out, pages gone from the source, pages deleted here,
      conflicts, and content that came in part only.
- [ ] Counts that say **Fewer** or **Unknown** are explained.
- [ ] Spaces that only some could view in Confluence stay for members only.
- [ ] Restricted pages were tried with an account that may not read them.
- [ ] Download the report as CSV or JSON and keep it.

## Open

1. Give the space its readers: change its access, or add members. This changes no
   page, so nobody is notified and no version is added.
2. Run the checks once more, now that others can read. Nothing may be readable
   by more people than in Confluence (`readable-by-more` and
   `space-readers-wider` in the CSV report).
3. Point people to the new place. The report lists `source_url` and `path` for
   every page: use it for redirects from old Confluence addresses at your reverse
   proxy. The redirects of the wiki itself are between its own paths.
4. If the wiki takes over the host name of Confluence, lower the lifetime of the
   DNS record a day before, and keep Confluence reachable, read-only, under
   another name: links that were not rewritten still point at it.

## Turn back

The rollback point is the backup from before the first import.

- **Before others wrote here:** roll the jobs back, the newest first, or restore
  the backup. Then lift the read-only mode of Confluence. A rollback puts
  restrictions back as they were before the job: a page that the job only
  restricted can be read again by whoever could read it before.
- **After others wrote here:** a rollback keeps pages that people edited or
  commented on, and everything they wrote. Restoring the backup loses what was
  written since. Decide which matters before you release, and say until when you
  would still turn back.

## After the release

- On the first day and after a week, run the checks on the last job again. Look
  for restricted content that more people can read, missing files, pages that
  are gone since the import, and broken links.
- Watch the server log for pages that are not found, and the
  [audit log](MIGRATION.md#security) for changes to restrictions and spaces.
- Ask people to report missing content, with the Confluence address.
- Keep Confluence, read-only, until you are sure that nothing has to be read from
  it again.

## Messages to send

| When | To whom | What |
| --- | --- | --- |
| A week before | Everyone who writes there | Date and time of the freeze, what moves, what does not, where to ask |
| At the freeze | Everyone | Confluence is read-only; how long it takes |
| At the release | Everyone | Where the pages are now, how to report what is missing |
| If you turn back | Everyone | Confluence takes changes again; what happens to what was written here |
