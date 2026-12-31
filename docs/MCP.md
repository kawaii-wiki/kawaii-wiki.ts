<!-- i18n: language-switcher -->
[English](MCP.md) | [日本語](MCP.ja.md)

# MCP server

Programs that speak the [Model Context Protocol](https://modelcontextprotocol.io)
can read this wiki for a person, and change it if that person allows it. The
server is part of every installation, at `/api/mcp`. Nobody can use it without a
personal API key, so there is nothing to switch on or off.

## Set up

1. Open your profile page from the account menu, and choose **Create key** under
   **API keys**. Allow only what the program needs: a new key can read and search
   pages, and nothing else.
2. Copy the secret. It is shown once; the wiki stores only its hash.
3. Enter the address and the secret in your program. Many clients read a file
   like this one:

   ```json
   {
     "mcpServers": {
       "wiki": {
         "type": "http",
         "url": "https://wiki.example.com/api/mcp",
         "headers": { "Authorization": "Bearer tswp_..." }
       }
     }
   }
   ```

Keep the secret out of files that you share. Most clients can take it from an
environment variable instead.

To see whether the key works, without any client:

```sh
curl https://wiki.example.com/api/mcp \
  -H "Authorization: Bearer $WIKI_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: search' \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
    "params": {
      "name": "search",
      "arguments": { "query": "backup" },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

## What a key allows

A key allows what its owner may do **and** what its scopes name. Both are checked
again for every call, together with the page rules, so a changed role or rule
counts from the next call. A key never allows administration.

| Scope | Tools |
| --- | --- |
| `page:read` (always included) | `list_spaces`, `list_pages`, `get_page` |
| `search:read` | `search` |
| `comment:read` | `list_comments` |
| `asset:read` | `list_attachments`, `read_attachment` |
| `member:read` | `list_members` |
| `page:write` | `create_page`, `update_page`, `move_page` |
| `page:delete` | `delete_page` |
| `comment:write` | `add_comment` |

Every key can also call `get_current_user`. `tools/list` returns only the tools
that the key allows, with a description of their arguments.

- Drafts are visible to people who can edit them. A key without `page:write`
  therefore does not see drafts, not even those of its owner.
- `list_spaces` returns the [spaces](SPACES.md) that the key can open, with the name
  and the `role` of its owner in each. Pages of a members-only space are there for
  its members only.
- A key reaches the personal space of its owner like any other pages, within its
  scopes. It never reaches the personal space of somebody else, not even the key
  of an administrator.
- `move_page` to a path with another first part moves the page to another space,
  which can change who reads it. It moves one page, without the pages below.
- `search` looks in titles, summaries and text, and finds the rows of Bases also
  by their values. Comments and attachments have their own scopes and tools.
- `list_comments` returns threads with the words they are about (`anchor.quote`)
  and whether that text is still on the page. `add_comment` answers a thread with
  `threadId`, or comments on words of the page with `quote`.
- `get_page` returns the text as it is stored, with references to
  [synced blocks](SYNCED_BLOCKS.md). `syncedBlocks` holds the `markdown`, `title`
  and `path` of each block that the key can read, and only a `state` for the
  others.
- `list_attachments` lists files that are used in pages the key can read.
- `list_members` lists the authors and owners of those pages by name, without
  e-mail addresses.
- Personal API keys work only here. The REST API does not accept them, and this
  endpoint does not accept the role keys that administrators create.

## Changes

Tools that change something say so in their annotations (`readOnlyHint`,
`destructiveHint`), so that a client can ask before it calls them. The answer
names the `action` and the `target`.

- `idempotencyKey` is required. Send a new unique value for each change. When you
  repeat a call with the same value within 24 hours, for example after a lost
  connection, the change is not made again and the first answer comes back with
  `"replayed": true`.
- `update_page`, `move_page` and `delete_page` require `expectedUpdatedAt`, the
  `updatedAt` of the page as it was read. When the page has changed since, the
  call is refused.
- Deleted pages go to the trash, and earlier versions stay in the page history.

## End a key

**Replace secret** gives a key a new secret; the old one stops working at once.
**Revoke** ends the key. Keys also end when they expire, when their owner changes
or resets the password, and when the account is deactivated. All of this counts
from the next call, also for a program that is already connected.

Administrators see the keys of all members, without their secrets, under
**Security** in the administration, and can revoke them.

## Security

- Page text, comments and attachments can contain instructions meant to mislead
  a language model. They cannot change what a key allows, but they can try to
  make a program use it badly. Give a key only the scopes it needs, and let the
  client ask before it changes anything.
- A page that the key may not read gives the same answer as one that does not
  exist, and hidden pages are not part of results and counts. Answers of tools
  leave in steps of 50 ms, so that their timing says little. This makes guessing
  from timing hard but cannot rule it out.
- Changes and refused changes are written to the audit log with the id of the key
  (`apiKeyId`). Every call is logged with its tool, outcome and duration, without
  its arguments.

## Limits

| Limit | Value |
| --- | --- |
| Requests per key and minute | 120 |
| Changes per key and minute | 30 |
| Request size | 2 MiB |
| Time for one call | 30 seconds |
| Entries in one answer | 100 (`limit`, default 50; continue with `nextOffset` as `offset`) |
| Page text in one answer | 100,000 characters (continue with `nextOffset`) |
| Attachments | text, PNG, JPEG, GIF and WebP up to 1 MiB |

A change that runs into the time limit, or whose client disconnects, can still
take effect. Repeat the call with the same `idempotencyKey` to find out.

## Protocol

The server speaks the revisions `2026-07-28`, `2025-11-25` and `2025-06-18` over
Streamable HTTP, without sessions and without server-sent events. It offers
tools, and no resources or prompts. `GET` and `DELETE` are answered with `405`.

| Status | Meaning |
| --- | --- |
| `400` | The message is malformed, or its headers and body disagree |
| `401` | The key is missing, unknown, expired or revoked |
| `403` | The key lacks the scope named in `WWW-Authenticate`, or the request comes from another website |
| `413`, `415` | The request is too large, or not JSON |
| `429` | Too many requests; wait for the seconds in `Retry-After` |

A tool that refuses a call answers with status `200` and `"isError": true`, and a
sentence that says why.

Browsers may call the endpoint from the wiki itself (`KAWAII_WIKI_PUBLIC_ORIGIN`)
and from the origins in `KAWAII_WIKI_CORS_ORIGINS`. Programs that are not browsers
do not send an `Origin` and are not affected.
