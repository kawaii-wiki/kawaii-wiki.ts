<!-- i18n: language-switcher -->
[English](PAGE_ACCESS.md) | [日本語](PAGE_ACCESS.ja.md)

# Page restrictions and public links

[Spaces](SPACES.md) say who can read and edit the pages in them. A **restriction**
narrows that for one page, or for a page and everything below it. A **public
link** lets somebody without an account read a page.

## Restrictions

To restrict a page, open it and choose **More actions**, then **Who can open
this page**. A restricted page says so below its title and carries a lock in the
page tree. A restriction names the only people who get in, and what each of them
may do at most:

| Role in the restriction | What it leaves them |
| --- | --- |
| Can view | Read the page, its comments and files |
| Can edit | Also write, move, delete and comment |
| Full access | Also change who can open the page |

A member is a person, a group, or **Everyone**, which means everybody who is
signed in. If several apply to somebody, the highest one counts. Everyone can be
Can view or Can edit, not Full access.

A restriction holds for **this page only**, or for **this page and the pages below
it**. A page below a restricted one can have a restriction of its own. Then both
hold: somebody has to be named in each of them, and gets the lowest of the roles.

A restriction never gives anybody more than they have already. Whoever cannot
edit in the space cannot edit a restricted page there, whatever role the
restriction names.

<!-- matrix: actions -->
| Action | Left out | Can view | Can edit | Full access |
| --- | --- | --- | --- | --- |
| Read pages (`page:read`) | no | yes | yes | yes |
| Find pages in search (`search:read`) | no | yes | yes | yes |
| Open files (`asset:read`) | no | yes | yes | yes |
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

This is what the restriction lets through. The role in the space still decides
whether somebody may do it at all.

### What somebody ends up with

"View" is reading, "Edit" is writing as well, and "Restrict" is editing and also
changing who can open the page.

<!-- matrix: effective -->
| Role in the space | No restriction | Left out | Can view | Can edit | Full access |
| --- | --- | --- | --- | --- | --- |
| Not signed in | View | None | None | None | None |
| Viewer | View | None | View | View | View |
| Can edit | Restrict | None | View | Edit | Restrict |
| Full access | Restrict | Restrict | Restrict | Restrict | Restrict |

People with full access to the space are held by no restriction, so that nothing
gets out of reach of the people who look after it. That includes the
administrators of the site, in every space but the personal ones. A visitor who
is not signed in can never be named, so a restricted page is never open to them.

### Who can change a restriction

Somebody who can edit the page and, where restrictions hold already, has Full
access in each of them. Restricting a whole space, which means its first page
with everything below, is for the people who manage the space. A personal space
has no restrictions: only its owner is in it.

Before a change is saved the dialog says how many people can no longer read or
edit the page, how many more can, and which public links stop working. A change
that takes something away from you needs a second confirmation. If you lock
yourself out, anybody with full access to the space can let you back in.

### What a restricted page looks like to others

It looks like there is nothing there. Its title, path and content do not appear in
the page tree, lists, search and its snippets, counts, the graph, backlinks,
calendar, recent changes, notifications, mentions, live updates, shared editing,
exports, the sitemap or the feed. Asking for it answers `404`, as for a page that
does not exist, and a link to it looks like a link to a page that nobody has
written. The same holds for the API, [MCP](MCP.md) and [Bases](BASES.md): a
restricted row is not listed or counted, and relations, rollups, formulas and CSV
files are worked out without it.

A file that restricted pages use is opened only by somebody who can see a page
that uses it. A page elsewhere that uses the same file opens it to its readers.
When a page is in the trash, or a file is used no longer, it stays out of reach of
those whom the restriction leaves out. To rename, refile or delete such a file,
you need to be able to do that on every restricted page that uses it: **Can view**
is not enough.

Somebody who watches a page and is left out gets no notification about it, also
not later, when the page moves or is deleted for good.

### Moves, copies, deletion

- A restriction goes along with its page. It also stays at the old address while
  other pages or versions of pages are there.
- A restriction that a page has from a page **above** it does not go along. A page
  that moves out from under a restricted one is open to whoever can read its new
  place, and the move dialog says how many more people that is.
- A move or copy is refused when the restrictions that would go with it close a
  whole space that you do not manage, or would also hold on pages that are already
  at the destination. The dialog says so before anything happens.
- A copy is restricted like its source, including what the source has from above.
  Whoever copies gets Full access to the copy.
- A file that is renamed in the [Git mirror](CONFIGURATION.md) keeps what held
  for it, including what it had from above.
- Deleting a page for good removes its restriction, unless other pages or versions
  are still at the address. Removing a space removes its restrictions.
- A site or space export holds the restrictions, and an import sets them before
  the pages arrive. Accounts and groups that do not exist are left out and named
  in the answer; the restriction stays. An import adds restrictions and removes
  none. An [import job](MIGRATION.md) does not restrict anything, and says so for
  pages that were restricted in the wiki they come from. The exception is a
  Confluence import that was asked to
  [carry restrictions over](CONFLUENCE.md#carry-restrictions-over).

## Public links

Open a page and choose **Share** to make a link. Somebody with the link can read
the page without an account. The people who can edit the page can manage its
link.

| Choice | Meaning |
| --- | --- |
| Include the pages below | The link also opens the pages below, with their own navigation. Off by default. |
| Let search engines list it | Off by default: the pages of the link say `noindex`. |
| Stops working after | The link works until the end of that day. The API takes an exact time (`expiresAt`). |
| Change the link address | The old address stops working at once, and the new one has the same settings. |
| Stop sharing | The link stops working at once. |

A page has one link at a time. Creating one again returns the one that there is.

### What a link with subpages opens

A page below the shared one is part of the link only while all of this holds. It
is asked again for every request.

- The page is published: not a draft, and not scheduled for later.
- It has no restriction, of its own or from above.
- No page rule keeps it from visitors who are not signed in.
- The person behind the link can read it, and can still sign in. That is whoever
  made the link, or whoever last switched **Include the pages below** on.
- It has not moved since the link was made. A page that moves in, out, or within
  the tree is left out. To take it in, save the link once without the pages
  below and then include them again, or stop sharing and make a new link.

A page that is written below the shared one later is part of the link, as long
as these hold.

A link opens no file but those of the pages that it opens. Files are served from
the address of the link, so they also work on a private wiki, and only there.

### When a link stops working

- It is revoked or has expired.
- Its page moves, is deleted for good, or goes to the trash or the archive. A
  page that comes back keeps its link. Another page at the old address is never
  opened by it.
- Its page gets a restriction, from itself or from above. This ends the link for
  good: removing the restriction does not bring it back.
- Public links are turned off for the space or for the site. Turning them on
  again opens the old links.
- [SCIM or an LDAP sync](ENTERPRISE_AUTH.md#what-deactivation-does) deactivates
  the account of the person who made it. This ends the link for good. When an
  administrator deactivates the account, the link keeps opening its page.

Each of these takes effect with the next request. Somebody who has the page open
in a browser keeps what they have already received.

### Turning public links off

Administrators can turn public links off for the whole site under **Spaces** in
the administration (`publicSharing` in the site settings). People with full
access to a space can turn them off for that space; see
[Spaces](SPACES.md#settings).

Requests through links are limited to 600 a minute for each address, and changes
to links to 30 a minute for each person.

## Checking access

**Check what somebody can do**, at the end of **Who can open this page**, shows
administrators and people with full access to the space why somebody gets what at
a page: their role on the site and in the space, matching page rules
and grants, each restriction that holds with the role it gives them, and the
public links that open the page. The same is available from
`GET /api/page/access/explain`.

## Files in the browser

Pictures, attachments and other files under `/assets/` follow the access rules of
the pages that use them. Scripts and API clients say who they are with the
`Authorization` header. A picture or a download link cannot send that header, so
the web app also asks for a cookie, after each way of signing in and each time it
is opened. Somebody who was signed in before an upgrade gets it on the next load.

What the cookie can do:

- It signs in `GET` and `HEAD` of `/assets/*` and no other request. No API route
  reads it, so nothing can be changed with it.
- It is not the session token. It names the session, is signed with a key derived
  from `JWT_SECRET`, and is good for nothing else.
- `kawaii_asset` is `HttpOnly`, `SameSite=Strict`, `Path=/assets`, and `Secure`
  over HTTPS. It only counts together with `kawaii_asset_live`, a random value
  that is worth nothing alone. The web app deletes that one the moment somebody
  signs out, and it cannot be made again from the first.
- A page of another origin cannot show or read a file with it, a neighbouring
  subdomain included. Following a link from there to a file does open it.
- A neighbouring subdomain can plant cookies of the same names in a browser. It
  reads and changes nothing with them. The worst it does is that private pictures
  fail to load: the reader's requests are then refused, or, with cookies of an
  account of its own here, answered with only what that account may open.
- API keys get no cookie. Send them in the header.

It stops with the session. Signing out stops it at once, also when the server
cannot be reached. A changed or reset password, ended sessions, a deactivated
account and the end of the session (`KAWAII_WIKI_JWT_TTL_SECONDS`) refuse it with
the next request. Signing in as somebody else replaces it. A change of a role, a
space or a restriction holds with the next request.

Files that a signed-in reader gets are marked `Cache-Control: private, no-store`.
Do not let a proxy or CDN keep `/assets/*` in spite of that. Every file is sent
with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline';
sandbox`, so one that is opened by itself runs nothing and cannot act as the
reader. For a signed-in reader the policy also has `frame-ancestors 'self'`: a
page of another origin cannot put the file in a frame.

What to check in a deployment:

- A reverse proxy passes `Cookie` and `Set-Cookie` through for `/assets/*` and
  `/api/auth/asset-session`.
- When the web app is served from another origin than the API (`VITE_API_URL`),
  the addresses of pictures lead to the web app's origin. Forward `/assets/*` and
  `/api/auth/asset-session` there to the API. Without that, files that need a
  sign-in do not show.
- With `ASSET_PUBLIC_BASE_URL`, that host serves the files and asks nobody who
  they are. The access rules do not apply there.
- A file opened from a link on another site, in webmail for example, opens as
  signed out, because of `SameSite=Strict`.
- Two wikis on one host name, on different ports, share the cookie names and
  replace one another's. Give each its own host name.
- In a private wiki, a logo or background that is an uploaded file does not show
  on the sign-in page, where nobody is signed in yet.

## API

| Request | What it does |
| --- | --- |
| `GET /api/page/access?path=` | The restriction of a page and those from above. Members are listed for those who can change them. |
| `PUT /api/page/access` | Set a restriction: `path`, `scope` (`page` or `subtree`), `members`, and `confirm` for a change that takes something from you. |
| `DELETE /api/page/access?path=` | Remove the restriction of a page (`confirm=true` as above). |
| `POST /api/page/access/preview` | What a change would do, without making it. |
| `GET /api/page/access/candidates?path=` | People and groups that a restriction can name. |
| `GET /api/page/access/explain?path=&userId=` | Why a person, or without `userId` a visitor, gets what. |
| `GET /api/page/share?path=` | The link of a page, and the links of pages above that open it. |
| `POST /api/page/share` | Make a link: `path`, `expiresAt`, `includeSubpages`, `allowIndexing`. |
| `PATCH /api/page/share/:token` | Change `expiresAt`, `includeSubpages` or `allowIndexing`. |
| `POST /api/page/share/:token/rotate` | Give the link a new address. |
| `DELETE /api/page/share/:token` | Stop sharing. |
| `GET /api/shared/:token` | Without an account: the shared page, and the list of pages below that the link opens. |
| `GET /api/shared/:token/pages/:id` | One of those pages. |
| `GET /api/shared/:token/assets/*` | A file of one of the pages that the link opens. |

## Audit events

`page.restriction.set`, `page.restriction.remove`, `page.share.create`,
`page.share.update`, `page.share.rotate`, `page.share.revoke`. Links appear only
as a short hash of their address.

## Known limits

- A copy of the text in the reader's hands, a link to the page or its title that
  somebody wrote into another page, is not taken back by a restriction.
- A file that only a restricted page used becomes an ordinary unused file when
  that page is deleted for good.
- An older release ignores restrictions. Read [upgrading](UPGRADING.md) before
  going back to one.
