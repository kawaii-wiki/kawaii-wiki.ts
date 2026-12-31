<!-- i18n: language-switcher -->
[English](SPACES.md) | [日本語](SPACES.ja.md)

# Spaces

A space holds pages and says who can read and edit them. Its **key** is the first
part of the page paths: `/handbook/setup` is in the space `handbook`. The key
never changes, so addresses, `spaceKey` in the API, and links stay as they are.

| Kind | Who can open it | Key |
| --- | --- | --- |
| Default space: the one with the home page | open to the site, always | like a team space |
| Team space | open to the site, or members only | letters and digits, chosen when it is created |
| Personal space | its owner | `~` and 16 characters, chosen by the server |

A first path part that nobody has set up works as a space that is open to the
site, with no members. Nothing has to be created before a page is written. A
space gets settings of its own when somebody creates it, or changes something on
its page under **Spaces** in the menu.

A space that was set up exists without pages. It stays in the list and the page
tree until somebody deletes it.

## Roles

Each member of a space has one of three roles. A member is a person, a group, or
**Everyone**, which means everybody who is signed in. If several apply, the
highest one counts. Everyone can be Viewer or Can edit, not Full access.

<!-- matrix: roles -->
| Action | Without signing in | Viewer | Can edit | Full access |
| --- | --- | --- | --- | --- |
| Read pages (`page:read`) | yes | yes | yes | yes |
| Find pages in search (`search:read`) | yes | yes | yes | yes |
| Open files (`asset:read`) | yes | yes | yes | yes |
| Read comments (`comment:read`) | no | yes | yes | yes |
| Write comments (`comment:write`) | no | yes | yes | yes |
| Create pages (`page:create`) | no | no | yes | yes |
| Edit pages (`page:update`) | no | no | yes | yes |
| Move pages (`page:move`) | no | no | yes | yes |
| Delete pages (`page:delete`) | no | no | yes | yes |
| Review pages (`page:review`) | no | no | yes | yes |
| Add files (`asset:write`) | no | no | yes | yes |
| Delete files (`asset:delete`) | no | no | yes | yes |
| Manage the space (`space:manage`) | no | no | no | yes |

Managing a space means its name, members and settings, archiving and deleting it,
and its export and import. Two things apply on top of the table: the comment
setting of a page can let people comment without signing in or close the
comments, and a private wiki shows nothing without signing in.

### Which role applies

The role on the site and the role in the space come together like this. "None"
means that the space does not show anywhere for that person: not in lists,
counts, search, events or exports, and its addresses answer as if there were
nothing.

<!-- matrix: effective -->
| Role on the site | Role in the space | Open to the site | Members only | Personal space of somebody else |
| --- | --- | --- | --- | --- |
| Not signed in | none | Without signing in | None | None |
| Viewer | none | Viewer | None | None |
| Viewer | Viewer | Viewer | Viewer | None |
| Viewer | Can edit | Can edit | Can edit | None |
| Viewer | Full access | Full access | Full access | None |
| Editor | none | Can edit | None | None |
| Editor | Viewer | Can edit | Viewer | None |
| Editor | Can edit | Can edit | Can edit | None |
| Editor | Full access | Full access | Full access | None |
| Administrator | none | Full access | Full access | None |

Administrators of the site can open every space except personal ones.

Page rules and global grants still apply:

- A rule or grant that **denies** always wins, also over a role in the space.
- In a space that is open to the site, a rule or grant that allows works as before.
- In a members-only space, a page rule can give a member more. It lets nobody in
  from outside, and neither does a global grant.
- An API key keeps its own limits. It never does more than its owner may.

### Archived and deleted spaces

What a role still allows when the space is not active:

<!-- matrix: states -->
| Action | Archived | Deleted |
| --- | --- | --- |
| Read pages (`page:read`) | yes | no |
| Find pages in search (`search:read`) | yes | no |
| Open files (`asset:read`) | yes | no |
| Read comments (`comment:read`) | yes | no |
| Write comments (`comment:write`) | no | no |
| Create pages (`page:create`) | no | no |
| Edit pages (`page:update`) | no | no |
| Move pages (`page:move`) | no | no |
| Delete pages (`page:delete`) | no | no |
| Review pages (`page:review`) | no | no |
| Add files (`asset:write`) | no | no |
| Delete files (`asset:delete`) | no | no |
| Manage the space (`space:manage`) | yes | yes |

In an archived space comments stay as they are, also for administrators and for
whoever wrote them.

A deleted space disappears with its pages. People with full access find it under
**Spaces** and can restore it. Administrators, and the owner of a personal space,
can remove it for good together with its pages and their history. The space with
the home page can be neither archived nor deleted.

Removing a members-only or personal space for good also removes

- its files, except those that something elsewhere still needs: a page, also one
  that is archived or in the trash, an older version, a cover, a comment or a
  template
- the versions that pages had in the space before they moved out of it, with the
  reviews of these versions. The pages themselves stay.
- redirects from and to its addresses

Without the space, nothing would say any more that they were closed to others.

## Nobody is locked out

- The last person with full access cannot be removed or given a lower role. This
  also holds for removing yourself. Give full access to somebody else first.
- When somebody closes a space that nobody could manage by its member list, they
  become a member with full access.
- When an account is deactivated or a group changes and a space loses its last
  person with full access, the group of the site administrators (`admins`) gets
  full access. The audit log says so (`space.admin.replace`).

## Personal spaces

Administrators turn personal spaces on under **Spaces** in the administration.
The setup of a new installation turns them on; after an upgrade they are off. Everybody who can
create pages somewhere can then have one.

Nobody but the owner sees the content, the name or the existence of a personal
space, and that includes administrators. It has no other members and no public
links. It is left out of search, lists, counts, events, notifications, the
statistics and lists of the administration, webhooks and automation, the Git
mirror, the server log and the audit log. An API key of the owner can reach it
within its scopes.

Administrators have these exceptions. Each one is in the audit log:

| Exception | Audit event |
| --- | --- |
| When an account is deactivated, its personal space shows up under **Spaces** in the administration with the name of the owner and the number of pages. | `space.personal.list` |
| They can move its pages to another space. | `space.personal.hand_over` |
| They can remove it for good. | `space.personal.delete` |
| They can include all personal spaces in a site export. Without this choice the export leaves them out and says so. | `export.personal_spaces` |

Two more things can be seen. The audit log records that somebody moved a page of a
shared space into "a personal space". Whoever runs the server can read the
database and its backups.

## Files

A file that only pages of a members-only or personal space use belongs to that
space, also when these pages are in the trash. It lies in a folder that starts
with the key, and nobody else sees it, even when no page uses it any more. The
wiki sees to that when a file is uploaded for a page of the space, when a page is
saved there or moves there, when an [import job](MIGRATION.md#spaces) brings one
there, and when a space is closed.

- To rename, move or delete such a file, somebody needs that permission in the
  space. Their role on the site does not count there, and neither does having
  uploaded the file. If pages elsewhere use the file too, they need the permission
  there as well.
- Such a file stays in the folder of the space, whichever folder it is moved to.
- Uploading a file for no particular page needs a role on the site. A role in a
  space is enough for the pages of that space.
- When a page in somebody's personal space uses a file of a shared page, nobody
  else is told, and the file can still be changed or deleted.

## Moving and copying

Moving a page to another space changes who can read it. The dialog shows the
effect before anything happens:

- the pages that move along, and paths that are already in use, also in the trash
- how many people can no longer read or edit the pages, and how many more can
- links in other pages that will follow, those that keep the old address, and those
  that will lead nowhere
- whether the old addresses lead to the new ones
- public links that stop working
- pages that stop being rows of a [Base](BASES.md)
- whether versions from before the move stay visible only to people in the old space

A move needs the permission to move the page and to create one at the new place,
for each page that moves. If one of them cannot move, none does. Pages below that
you cannot see stay where they are.

Links in other pages follow a move, with two exceptions. Pages of an archived space
do not change. And when a page moves to a place in a members-only space, only the
links within that space follow: pages outside of it have other readers, who would
find the new path in them. These links keep the old address, which leads everybody
to the page who can open it.

From a shared space into a personal one nothing leads there afterwards: the old
addresses stop working and links in shared pages stay as they were. A move within
a personal space or out of it does leave redirects.

A public link is for the page that was shared, not for its address. It ends when
the page moves, also within a space, and when the page is deleted for good. A page
that comes back from the trash keeps its link. A link can include the pages below
its page, and one page can be restricted to fewer people than its space lets in:
see [page restrictions and public links](PAGE_ACCESS.md).

A Base belongs to the space of its page. In a personal space, the Base and its rows
are all in that space. A move into or out of a personal space that parts them ends
the row: the page stays, and its values in the Base are deleted.

A copy is a draft, belongs to the person who made it, and has no history, comments
or public links.

## Settings

| Setting | Meaning |
| --- | --- |
| Public links | Without them, existing public links to pages of the space do not open, and nobody can create new ones. Off when a members-only space is created, and turned off when a space is closed, unless whoever closes it keeps them on. Turning them on again also opens the old links. |
| AI policy | Which AI providers may get the text of the space: `off` (default), `local` or `any`. Set in the space's settings or with the API. A space that nobody has set up counts as `off`, and personal spaces are never used. See [AI features](AI.md). |
| Owner | The person to ask about the space. The owner always has full access. |
| Order | Administrators set the order of the spaces in the list and the page tree. |

## Export and import

People with full access can export a space as JSON or ZIP, and import a JSON
export into a space of theirs. Imported pages go into that space, whichever space
they come from, and links between them follow. The Bases of the space go along. A
Base that exists already on a page outside of the space is not replaced; the answer
names it. Comments go along too, except those that a rule hides from whoever
exports. A thread that the wiki has on another page already stays there and is not
added a second time.

The site export holds the spaces with members and settings. A restore creates the
spaces first, then the pages, then the Bases. Members whose account or group does not exist are
left out and named in the answer. A personal space is only restored for an owner
who exists and has none.

## Git and webhooks

The [Git mirror](CONFIGURATION.md) and webhooks are set up by administrators for
the whole site, so they also carry members-only spaces, but never personal ones.
Leave content out of the wiki if it must not reach them. The files of an archived
or deleted space stay in the repository until the space is removed for good, and
changes to them in the repository are refused.

## Audit events

`space.create`, `space.update`, `space.archive`, `space.unarchive`,
`space.delete`, `space.restore`, `space.purge`, `space.order`, `space.import`,
`space.export`, `space.member.set`, `space.member.remove`, and the events above.
Changes to groups are recorded as `admin.group.member.add` and
`admin.group.member.remove`. Nothing about a personal space is recorded except
the exceptions above.

## Known limits

- Somebody who tries to create a space with the key of a members-only space
  learns that the key is in use.
- A change to somebody's access reaches open pages and shared editing within
  seconds. With several server processes this needs `KAWAII_WIKI_EVENT_BUS=db`,
  which is the default. Every request uses the rules of that moment in any case.
- Files of a personal space that its owner deleted are not in the list of deleted
  files in the administration. The owner can bring them back or remove them for good
  with the API only.
- Accounts cannot be deleted or activated again in the interface, so a personal
  space of a deactivated account stays until an administrator hands it over or
  removes it.
