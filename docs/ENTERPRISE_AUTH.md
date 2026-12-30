<!-- i18n: language-switcher -->
[English](ENTERPRISE_AUTH.md) | [日本語](ENTERPRISE_AUTH.ja.md)

# SAML, LDAP and SCIM

The wiki can sign people in with a SAML 2.0 identity provider or an LDAP
directory, and a provider can manage accounts and groups over SCIM 2.0. They
work beside OIDC and local passwords.

Everything here is set with environment variables, so that keys and passwords
are not stored in the database or shown in a browser. The server refuses to
start when a setting is unsafe or cannot work, and says which one. **Admin >
Single sign-on** shows what is configured, warns about weak settings, and holds
the actions for day-to-day work.

This has been tested with generated SAML responses, SCIM requests written after
the RFCs and the documentation of common providers, and an OpenLDAP server. It
has not been tried against a commercial identity provider or Active Directory.
Try it with a test account before you rely on it.

## Before you start: keep a way in

Keep at least one administrator who signs in with a password of this wiki and a
second factor, and who is not managed by a directory or provider. Store the
credentials where you keep other emergency credentials. You need this account
when the identity provider is down, its certificate has changed, or a setting is
wrong. The single sign-on screen warns when there is none.

The wiki also protects itself:

- The last active administrator cannot be deactivated or demoted, whether by an
  administrator, a directory sync or SCIM. A sync reports such an account as
  kept.
- SAML and LDAP sign-ins never take over an administrator account by its
  address, and SCIM never adopts one. That covers everybody who can administer
  the site, by role, through a group or by a grant. (OIDC links a verified
  address as before, administrators included.)
- Turning a provider off does not touch local passwords.

## Accounts, addresses and linking

Each provider needs the list of email domains that it may vouch for
(`SAML_EMAIL_DOMAINS`, `LDAP_EMAIL_DOMAINS`, `SCIM_EMAIL_DOMAINS`). Addresses of
other domains are refused.

A person is recognised by the identifier that the provider gives (the SAML
NameID or subject attribute, or the unique attribute in LDAP), not by the
address. When somebody signs in for the first time:

1. No account has the address: the wiki makes one, unless
   `..._ALLOW_REGISTRATION=false` or registration is turned off on the site.
2. An account has the address: the sign-in is refused and appears under
   **Requests to link accounts**. Approve it only when you know that it is the
   same person.

`..._LINK_BY_EMAIL=true` links such accounts without asking, but only when the
account is not an administrator, is not linked to another identity of the same
provider, and its address can be trusted: SCIM created it, or the site requires
email verification and the person followed a link sent to that address (to
verify it, or to reset the password). Otherwise somebody could register with
another person's address and wait for them to sign in. Turning registration off,
or verification on, does not make older accounts trusted.

Linking leaves the account as it is, whether this setting does it, you approve a
request or `SCIM_ADOPT_EXISTING` does: its password, passkeys, second factor,
sessions and API keys keep working. If somebody else may have registered the
account, do not link it. Turn these settings on only when nobody outside your
organisation could have registered here.

OIDC providers keep their earlier behaviour: a verified address is linked to the
account that has it.

SAML and OIDC sign-ins rely on the provider for a second factor. LDAP sign-ins
are asked for the wiki's second factor where a password sign-in would be.

A SAML or OIDC sign-in ends only in the browser that began it, so a link from
somebody else cannot sign a person in to that somebody's account. For OIDC, open
the wiki under the host name of `OIDC_REDIRECT_URI`: under another name the
first try fails, and the next one, from the right name, works.

Accounts made by a provider or directory have a random password. If the site
sends mail, their owners can set a password with **Forgot password**. A
deactivated account cannot sign in either way.

## SAML 2.0

The wiki is the service provider. `KAWAII_WIKI_PUBLIC_ORIGIN` must be the
`https` address people use.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SAML_ENABLED` | `false` | Turn the provider on |
| `SAML_PROVIDER_ID` | `saml` | Part of its URLs; do not change it later |
| `SAML_PROVIDER_LABEL` | `SAML` | Name on the sign-in button |
| `SAML_IDP_SSO_URL` | required | Sign-on URL of the identity provider (HTTP-Redirect) |
| `SAML_IDP_ENTITY_ID` | required | Its issuer / entity ID |
| `SAML_IDP_CERT`, `SAML_IDP_CERT_FILE` | required | PEM certificate or public key that signs; several while it rotates |
| `SAML_SP_ENTITY_ID` | metadata URL | Entity ID of the wiki |
| `SAML_WANT_RESPONSE_SIGNED` | `true` | Also require a signature on the response, not only the assertion |
| `SAML_CLOCK_SKEW_SECONDS` | `60` | Allowed clock difference, at most 300 |
| `SAML_EMAIL_ATTRIBUTE`, `SAML_NAME_ATTRIBUTE`, `SAML_GROUPS_ATTRIBUTE` | common names | Attribute names |
| `SAML_SUBJECT_ATTRIBUTE` | NameID | A lasting identifier to use instead of the NameID |
| `SAML_EMAIL_DOMAINS` | required | Comma-separated domains |
| `SAML_LINK_BY_EMAIL` | `false` | See above |
| `SAML_ALLOW_REGISTRATION` | `true` | Make accounts for new people |
| `SAML_DEFAULT_ROLE` | `viewer` | Role of new accounts |
| `SAML_GROUP_MAP` | none | `Group name=wiki-group;…` |
| `SAML_ROLE_MAP` | none | `Group name=editor;…` (`admin`, `editor`, `viewer`) |

At the identity provider, register:

- ACS URL `https://wiki.example.com/api/auth/saml/saml/acs`
- Entity ID and metadata
  `https://wiki.example.com/api/auth/saml/saml/metadata`
- Signed responses and assertions with SHA-256 or stronger, not encrypted
- A persistent NameID, or an email NameID (not transient)
- The attributes for email, name and groups

The wiki refuses responses that are unsigned or signed with SHA-1; meant for
another audience, address or issuer; expired or not yet valid; used before; not
asked for (sign-in started at the provider is not supported); encrypted; holding
a document type; or finished in another browser than the one that started. The
reason is written to the audit log (`auth.saml.failed`).

A response may hold at most 5,000 XML nodes (elements, attributes and pieces of
text), nested no more than 32 deep, and each namespace declaration or
`PrefixList` in it may be at most 256 characters, all `PrefixList`s together
1,024. The signature is checked before anything in a response can be trusted,
and what goes beyond these takes far more time and memory to check than to send.
A few hundred groups fit; if people are in more, have the provider send only
those that the wiki maps. After ten refused
responses from one address within a minute, only ordinary ones, of up to 1,000
nodes, are read from it for a minute, and likewise while ten from it are being
checked at once. Behind a reverse proxy, set
`KAWAII_WIKI_TRUST_PROXY_HEADERS=true`, or everybody counts as one address.

## LDAP and LDAPS

People type their directory username and password into the wiki. The wiki finds
the entry with a search and then signs in to the directory as that entry.

| Variable | Default | Purpose |
| --- | --- | --- |
| `LDAP_ENABLED` | `false` | Turn the directory on |
| `LDAP_PROVIDER_ID` / `LDAP_PROVIDER_LABEL` | `ldap` / `LDAP` | As for SAML |
| `LDAP_URL` | required | `ldaps://host:636` or `ldap://host:389` |
| `LDAP_STARTTLS` | `false` | Encrypt an `ldap://` connection with StartTLS |
| `LDAP_CA_CERT`, `LDAP_CA_CERT_FILE` | system CAs | Certificate authority of the directory |
| `LDAP_ALLOW_INSECURE` | `false` | Allow an unencrypted or unverified connection |
| `LDAP_TLS_SKIP_VERIFY` | `false` | Do not check the certificate (needs `ALLOW_INSECURE`) |
| `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` | anonymous search | Account that searches; give both or neither |
| `LDAP_BASE_DN` | required | Where people are |
| `LDAP_USER_FILTER` | `(uid={{username}})` | How a username finds its entry |
| `LDAP_UNIQUE_ATTRIBUTE` | `entryUUID` | An identifier that never changes |
| `LDAP_EMAIL_ATTRIBUTE` / `LDAP_NAME_ATTRIBUTE` | `mail` / `displayName` | |
| `LDAP_GROUP_BASE_DN` | none | Where groups are; needed for the maps |
| `LDAP_GROUP_FILTER` | `(member={{dn}})` | Groups of an entry; `{{dn}}` or `{{username}}` |
| `LDAP_GROUP_NAME_ATTRIBUTE` | `cn` | Name used in the maps (case does not matter) |
| `LDAP_SYNC_INTERVAL_MINUTES` | `0` (manual only) | How often to sync, at most 10080 |
| `LDAP_SYNC_MAX_DEACTIVATIONS` | `10` | A sync that would switch off more changes nothing |
| `LDAP_TIMEOUT_SECONDS` | `10` | |
| `LDAP_EMAIL_DOMAINS`, `LDAP_LINK_BY_EMAIL`, `LDAP_ALLOW_REGISTRATION`, `LDAP_DEFAULT_ROLE`, `LDAP_GROUP_MAP`, `LDAP_ROLE_MAP` | | As for SAML |

An `ldap://` URL without StartTLS, and skipping certificate checks, stop the
server unless `LDAP_ALLOW_INSECURE=true`; the admin screen then keeps warning.

For Active Directory, the usual settings are
`LDAP_USER_FILTER=(sAMAccountName={{username}})` and
`LDAP_UNIQUE_ATTRIBUTE=objectGUID`. Entries with the "account disabled" flag
cannot sign in, and a sync switches their accounts off. Other directories that
mark an account as locked in their own way should leave such entries out with
`LDAP_USER_FILTER`.

### Sync

**Sync now** in the admin screen, or the interval, reads the whole directory in
pages and then, for accounts that have signed in through it:

- deactivates those whose entry is gone or disabled,
- reactivates those that it had deactivated and that are back,
- updates names and addresses of the accounts it created, and
- updates their mapped groups and roles.

It never makes accounts. Nothing is changed when the list of people cannot be read
to the end, is empty, holds the same unique attribute twice, or would deactivate
more accounts than the limit. Run **Test connection** after changing settings.
Check the report or the `ldap.sync` audit entry after the first runs.

## SCIM 2.0

| Variable | Default | Purpose |
| --- | --- | --- |
| `SCIM_ENABLED` | `false` | Serve `/scim/v2` |
| `SCIM_TOKEN` | required | Bearer token, at least 32 characters (`openssl rand -base64 32`) |
| `SCIM_PREVIOUS_TOKEN` | none | Also accepted while you change the token |
| `SCIM_EMAIL_DOMAINS` | required | Domains of the addresses it may use |
| `SCIM_ADOPT_EXISTING` | `false` | Let a new SCIM user take an existing account with its address (never an administrator) |
| `SCIM_LINK_PROVIDER` | none | Id of the sign-in provider of the same identity source |
| `SCIM_LINK_ATTRIBUTE` | `externalId` | `externalId` or `userName`: what that provider sends as its subject |
| `SCIM_DEFAULT_ROLE` | `viewer` | Role of new accounts |
| `SCIM_GROUP_MAP` | none | `Group name=wiki-group;…` |
| `SCIM_ROLE_MAP` | none | `Group name=editor;…` |

Give the provider the base URL `https://wiki.example.com/scim/v2` and the token.
Users and groups can be created, read, replaced, patched, deleted, filtered and
paged (at most 200 a page). Bulk requests, sorting, ETags and passwords are not
supported.

So that provisioned people can sign in without a link request, set
`SCIM_LINK_PROVIDER` to the SAML, OIDC or LDAP provider of the same source, and
`SCIM_LINK_ATTRIBUTE` to the value that matches its subject (the SAML NameID, for
example). Without it, set `SAML_LINK_BY_EMAIL=true`, or approve each first
sign-in.

### Users

- A repeated create is answered with `409 uniqueness`: the same `userName`,
  `externalId` or address does not make a second account.
- An account that exists and was not made by SCIM is not taken over, unless
  `SCIM_ADOPT_EXISTING=true`. That includes the accounts that SAML, LDAP or OIDC
  sign-ins created: without it, SCIM cannot change or deactivate them. If people
  have signed in before you turn SCIM on, turn this on as well.
- `active: false` and `DELETE` deactivate the account, also when the rest of the
  request is refused. An LDAP sync that had switched it off already can then no
  longer switch it on again.
- After a `DELETE`, a create with the same address revives the account only when
  it carries the same `externalId` (or with `SCIM_ADOPT_EXISTING=true`), so that
  a new person with a reused address does not inherit it. With a role map, the
  role that the groups gave is gone by then.
- The sign-in that `SCIM_LINK_PROVIDER` gave stays with a deleted account, which
  refuses it, until another user is given that subject.
- An account that an administrator deactivated stays deactivated.
- One email address is kept, the primary or work one.

### Groups

A SCIM group gets a wiki group. Its key comes from the name, or from
`SCIM_GROUP_MAP`. To protect restrictions, spaces, page rules and review
policies, which name groups by key, a group is refused when its key

- is a built-in group (`admins`, `editors`, `viewers`, `guests`),
- belongs to a group made in the wiki, or
- is named by any of those rules, or by the comment setting of a page, before the
  group exists,

unless `SCIM_GROUP_MAP` says that this is the group that is meant. Renaming a
SCIM group keeps the wiki key. Deleting it removes the memberships it gave; the
wiki group stays, so rules keep naming it, and only a group with the same
`externalId` takes it up again.

Changes are made one request at a time on each server, so that two cannot undo
one another. If several servers serve the wiki, send SCIM requests to one of
them.

## What group sync may change

A source adds and removes only memberships that it gave, in groups that its map
(or SCIM) covers.

- A membership that an administrator gave by hand stays.
- Adding by hand a membership that a source gave makes it manual, so it stays.
- Removing by hand a membership that a source gave does not hold: the next
  sign-in or sync, or the next SCIM request that lists the member, adds it
  again. Change it at the source or in the map.
- A membership given by two sources stays until both stop.
- With a role map, the role of accounts that the source created follows the
  groups, and a change made by hand is overwritten. Other accounts keep their
  role.

## What deactivation does

| | SCIM deactivation or delete, LDAP sync | An administrator deactivates | Removed only at a SAML or OIDC provider |
| --- | --- | --- | --- |
| New sign-ins | Refused | Refused | Refused by the provider; a local password still works |
| Sessions | End at once | End at once | Last until they expire |
| Personal API keys | Stop for good | Stop for good | Keep working |
| Public links the person made | End | Keep opening their page, not the pages below | Keep working |
| Pages, history, comments | Unchanged | Unchanged | Unchanged |
| Restrictions, space members, reviews that name the person | Still name them; give nothing while deactivated | Same | Unchanged |

Reactivating an account restores sign-in, not the old sessions, keys or ended
links. A space left without an administrator gets the site administrators.

A provider or directory can switch on again what it switched off. To keep such an
account off, choose **Keep deactivated** for it under Admin > Users.

Use SCIM, or an LDAP sync, when leavers must lose access promptly. A SAML or
OIDC provider alone does not tell the wiki that somebody left. Site API keys made
by administrators are not tied to a person; revoke them separately.

## Changing and turning off providers

- **Certificate of the identity provider**: put the old and the new PEM block in
  `SAML_IDP_CERT`, restart, switch the provider, then remove the old one.
- **LDAP password**: change `LDAP_BIND_PASSWORD` and restart.
- **SCIM token**: set the new `SCIM_TOKEN` and the old one as
  `SCIM_PREVIOUS_TOKEN`, restart, update the provider, then remove the previous.
- **Turning a provider off, or after its keys were exposed**: choose **End
  sessions** for it first. That signs out everybody who has used it, closes what
  they have open and stops their personal API keys. Then remove its variables (or
  set new keys) and restart. After the variables are gone, the provider is no
  longer listed.
- **After somebody may have got in**: passkeys and public links made during that
  time survive **End sessions**. Have the owners of the affected accounts remove
  passkeys that they do not know, and check the public links of their pages.
  Deactivating an account stops its passkeys.

## Several providers

Add more as `SAML_1_*`, `SAML_2_*`, `LDAP_1_*` and so on. Every id must be
unique across OIDC, SAML and LDAP. When somebody types an address on the sign-in
page, the providers for its domain are suggested.

## Audit and limits

The server log holds audit entries for sign-ins and refusals (`auth.saml.*`,
`auth.ldap.*`), links (`auth.link*`), syncs (`ldap.sync`), SCIM changes
(`scim.*`), account changes (`account.*`) and ended sessions. Passwords, tokens
and assertions are not written. There is no separate metrics endpoint.

LDAP sign-ins are limited like local password sign-ins. SAML routes
accept 100 requests a minute for each address. SCIM accepts 10 failed tokens a
minute for each address and requests up to 1 MiB.
