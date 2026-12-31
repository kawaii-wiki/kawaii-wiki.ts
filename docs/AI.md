<!-- i18n: language-switcher -->
[English](AI.md) | [日本語](AI.ja.md)

# AI features

kawaii-wiki can use an AI provider that you choose, for three things:

- **AI writing help** in the editor: rewrite, summarize, translate, continue, or follow an instruction.
  The suggestion is shown as text, and the page changes only when you choose to use it.
- **Ask the wiki**: questions and follow-up questions, answered from pages that you can read, with the
  pages and the versions that were used.
- **Search by meaning** (“Also find pages that use other words” on the search page): finds pages whose words differ from your search.

All of it is off by default.

> The provider adapters follow the providers' published API documentation and are tested against
> stand-in servers. No real provider (OpenAI, Gemini or Ollama) has been called while building them.
> Try it with a space that holds nothing sensitive first.

## Turning it on

Three people decide, and all three have to say yes:

1. The **operator** sets a provider in the server's environment and restarts the server.
2. An **administrator** turns AI on in Admin → AI. That page lists the models, their addresses, whether
   each is on your network, what is sent, the limits, the search index and the use of the last 30 days.
   It also shows which spaces allow AI, and changes them.
3. For each space, someone with full access to it chooses in the space's settings which providers may
   receive its text: **None** (the default), **This network only**, or **Also outside services**.
   A space that nobody has set up counts as None. Personal spaces are never used.
**Also outside services** is asked about before it is saved, also while every provider is on your
network: it holds for whatever provider the operator sets later.

## Providers

| `KAWAII_WIKI_AI_PROVIDER` | Default address | Requests |
| --- | --- | --- |
| `openai` (OpenAI and compatible servers) | `https://api.openai.com/v1` | `/chat/completions`, `/embeddings`; the key as a bearer token |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `:generateContent`, `:batchEmbedContents`; the key in `x-goog-api-key` |
| `ollama` | `http://127.0.0.1:11434` | `/api/chat`, `/api/embed` |

Models on a network of your own, with Ollama:

```sh
KAWAII_WIKI_AI_PROVIDER=ollama
KAWAII_WIKI_AI_MODEL=llama3.2
KAWAII_WIKI_AI_EMBEDDING_MODEL=nomic-embed-text
KAWAII_WIKI_AI_LOCAL_ONLY=true
```

With a cloud service:

```sh
KAWAII_WIKI_AI_PROVIDER=openai
KAWAII_WIKI_AI_API_KEY=...
KAWAII_WIKI_AI_MODEL=<a model of the service>
KAWAII_WIKI_AI_EMBEDDING_MODEL=<an embedding model of the service>
```

Other providers can be added behind the same contract
(`apps/server/src/ai/providers/index.ts`).

## Settings

The keys are read from the environment only. They are not stored in the database, sent to a browser,
written to the log or to the audit log.

| Variable | Default | Purpose |
| --- | --- | --- |
| `KAWAII_WIKI_AI_PROVIDER` | unset (off) | `openai`, `gemini`, `ollama`, or `none` |
| `KAWAII_WIKI_AI_MODEL` | | The model that writes. Required with a provider |
| `KAWAII_WIKI_AI_BASE_URL` | the provider's | Another address, such as a server of your own |
| `KAWAII_WIKI_AI_API_KEY` | | Required for the default addresses of `openai` and `gemini` |
| `KAWAII_WIKI_AI_EMBEDDING_MODEL` | unset | Turns on search by meaning. Without it, answers find pages by their words |
| `KAWAII_WIKI_AI_EMBEDDING_PROVIDER`, `_EMBEDDING_BASE_URL`, `_EMBEDDING_API_KEY` | as above | For embeddings from somewhere else. The key above is reused only for the same provider and address |
| `KAWAII_WIKI_AI_LOCAL_ONLY` | `false` | Refuse every provider that is not on this network |
| `KAWAII_WIKI_AI_FORWARDS_TO_CLOUD` | `false` | Say `true` when an address on your network is a gateway to a service outside it |
| `KAWAII_WIKI_AI_CHAT_RETENTION_DAYS` | `30` | Days after its last message until a chat is deleted; `0` keeps none |
| `KAWAII_WIKI_AI_TIMEOUT_SECONDS` | `60` | The longest one request may take |
| `KAWAII_WIKI_AI_MAX_OUTPUT_TOKENS` | `2048` | The longest answer the provider is asked for |
| `KAWAII_WIKI_AI_MAX_INPUT_CHARS` | `24000` | The most text of pages, drafts and earlier turns in one request |
| `KAWAII_WIKI_AI_DAILY_REQUESTS_PER_USER` | `100` | Per person in 24 hours |
| `KAWAII_WIKI_AI_DAILY_REQUESTS` | `1000` | For the whole site in 24 hours |
| `KAWAII_WIKI_AI_DAILY_INDEX_REQUESTS` | `2000` | Embedding requests for the index in 24 hours |
| `KAWAII_WIKI_AI_REQUESTS_PER_MINUTE` | `10` | Per person |
| `KAWAII_WIKI_AI_CONCURRENCY` | `4` | Requests at the same time, at most 2 of them per person |
| `KAWAII_WIKI_AI_INDEX_INTERVAL_SECONDS` | `60` | How often the index catches up |
| `KAWAII_WIKI_AI_INDEX_QUIET_SECONDS` | `20` | A page is indexed once it was left alone this long |

A provider that is busy (429 or 503) is asked twice more. The counts of concurrent requests and of requests per minute are kept by each server process. The daily
counts are kept in the database.

## What is sent where

| Feature | Sent to the provider |
| --- | --- |
| Writing help | The selected text, or else the whole page in the editor, and your instruction |
| Ask the wiki | Your question, up to 4 earlier turns of the chat, and parts of up to 6 pages that you can read, with their titles. With search by meaning, your question also goes to the embedding provider |
| Search by meaning | Your search |
| The search index | The title and text of every page, drafts included, in the spaces that allow the embedding provider |

Comments, attached files, the contents of Base views, the values that rows of Bases have and personal
spaces are not sent. A row can be chosen because of a value it has, and then only the text of its page is
sent, so a row without text gives its place to the next page.

What a provider keeps of what it receives is governed by its own terms. For api.openai.com the server
asks not to store the request (`store: false`); that does not replace the provider's terms.

A [synced block](SYNCED_BLOCKS.md) is sent as part of its source page only, under the rules of that page
and its space. A page that shows the block holds a reference, so its words are not indexed, sent or
quoted with that page: search by meaning and Ask the wiki find them on the source page only, as the
search by words does, and somebody who cannot read the source gets nothing of them. Writing help gets
the page as it is written, with each reference (the ids of the source page and of the block) and without
what it shows, also when the words were selected in a shown block. A suggestion keeps a reference that
was sent and cannot add one.

## What people see

- **Writing help** shows what will be sent, then the suggestion, which can be corrected before it is
  used; a rewrite is compared with the old text. Nothing changes until a button that puts it into the
  page is pressed, and the editor can undo it. Closing the dialog stops nothing and keeps the
  suggestion. If the page was written on since, the dialog says so, no longer offers to replace the
  page with it, and a new request sends the page as it is now. In the visual editor the
  selected words are matched to the Markdown; where they cannot be told apart, the dialog says that
  the whole page is the target and offers copying first.
- **Ask the wiki** is reached from the sidebar, from search and from the command palette (Ctrl+K).
  Each answer lists its pages, quotes the sentence of each that comes closest to what was said, and
  opens them at that heading. It marks drafts, also in the copied text, and when a page has changed
  since, links the older version and offers to ask again. The spaces that are not looked in are named.
  You can open another chat or another page of the wiki while an answer is written; reloading stops
  it. While AI is off, kept chats can still be read and deleted.

## Who may use it, and permissions

- Only somebody who is signed in. Visitors and API keys are refused, so nobody without an account can
  spend your money. If anybody can register on your site, they can use AI within the limits: close
  registration, or lower the limits.
- A page is checked before its text is chosen, and again, with the rules of that moment, before anything
  made from it is shown. When access changes while an answer is written, the answer is thrown away.
- A kept chat hides an answer when one of the pages it was made from can no longer be read by you,
  because of a rule, a restriction, the space, or because it was archived or moved to the trash. Such an
  answer is not sent to the provider again. Once a page is deleted for good, the text made from it is
  erased within an hour.
- Chats belong to the person who asked. Nobody else can open them in the wiki; like pages, they are in
  the database that operators have.

## Where an address leads

The server looks the name of a provider up itself and connects to the address it checked. It follows no
redirect and uses no HTTP proxy from the environment.

- Loopback and private addresses (`10/8`, `172.16/12`, `192.168/16`, `100.64/10`, `fc00::/7`) count as
  **on this network**.
- Public addresses count as **outside** and need `https`.
- Link-local addresses, where cloud servers keep their credentials, and other reserved ranges are
  refused.
- A model whose name ends in `-cloud` or `:cloud` counts as outside: Ollama runs it on its own servers.
  To switch those off in Ollama itself, set `OLLAMA_NO_CLOUD=1`.

With `KAWAII_WIKI_AI_LOCAL_ONLY=true` the server connects to no public address for AI. It cannot see
what a server on your network does with what it receives.

## Text that tries to give orders

Pages are written by many people, and a page can hold text meant for a model.

- Page text is sent as data, apart from the instructions.
- The model is given no tools. It can write text and nothing else.
- Answers are shown without links, images or HTML of their own; only the numbers of cited pages lead
  somewhere.
- A suggestion for a page keeps only web and email addresses that your text or instruction had. New
  ones are made inactive and listed, and nothing can be added to the end of an old one: a space
  separates what follows it. Callouts and tabs can be rewritten. Any other new or changed block that
  is more than text, such as an embed, a diagram, an infobox or an event, becomes a plain code block,
  also inside a callout or tabs, and new mentions notify nobody. What a few words do can depend on the page around them, so the editor also reads
  the page as it would be and puts nothing in that would add a link, image, diagram, embed or synced
  block that the page does not have. Text that you copy and paste yourself is not checked.

This limits what such text can do, not what it can say. A model can be wrong or can follow text in a
page. Read answers and suggestions before you rely on them.

## Records

- The audit log records `ai.ask`, `ai.search`, `ai.assist`, `ai.conversation.delete`,
  `ai.settings.update` and `ai.index.rebuild` with identifiers, never questions, page text or answers.
- For each request the database keeps who asked, the kind, the model, how long it took, how many tokens
  the provider reported and how it ended, for 90 days.

## The search index

The database holds a hash and a compact vector for each part of a page, not its text. It follows edits
within a minute or so, and drops pages that are trashed, archived or deleted, spaces that stop allowing
the provider, and everything when AI is turned off. Vectors are compared inside the server process,
which suits wikis with thousands of pages; there is no separate vector database. Of a very long page only
the first 100 parts (about 120,000 characters) are indexed. The index is not copied when you move to
another database; it is built again.

## Not included

Answers are not streamed. Comments and attached files are not used. API keys and the
[MCP server](MCP.md) do not reach these features.
