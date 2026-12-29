<!-- i18n: language-switcher -->
[English](INLINE_COMMENTS_RFC.md) | [日本語](INLINE_COMMENTS_RFC.ja.md)

# Inline Anchored Comments RFC

Status: implemented, including words inside a block. See
[As built](#as-built) for what differs from the proposal below.

Related issues: #258, #479.

## Problem

Page-level comments are useful for discussion, but reviewers often need to point
at a specific heading, list item, paragraph, or embedded block. A full Google
Docs style range-comment system is expensive because Markdown edits constantly
shift offsets and can invalidate selections.

## Decision

Start with anchored block comments:

- Anchor to a stable block id derived from a heading slug, fenced-block id, or
  generated paragraph/list-item hash.
- Store the page path, anchor id, optional quote preview, and normal comment
  thread id.
- Render anchors in the reader and editor preview as small comment affordances.
- Fall back to page-level comments when the anchor cannot be resolved after an
  edit.

Do not implement arbitrary character-range selection in the first version. It is
the highest-risk part of the feature and can be added later behind the same
thread model.

## Data Model Sketch

Add a table next to `page_comments`:

```sql
CREATE TABLE page_comment_anchors (
  comment_id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  path TEXT NOT NULL,
  anchor_id TEXT NOT NULL,
  quote TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX page_comment_anchors_page_idx ON page_comment_anchors(page_id);
CREATE INDEX page_comment_anchors_anchor_idx ON page_comment_anchors(path, anchor_id);
```

The existing comment body, author, resolved state, and mention handling should
stay in `page_comments`.

## Anchor Generation

- Headings: use existing slugified heading ids from the Markdown renderer.
- Fences: prefer an explicit `id:` field when present; otherwise hash the fence
  type plus normalized body.
- Paragraphs/list items: hash normalized text with a short prefix such as
  `p-4f8a21`.
- On render, if multiple blocks collide, append an occurrence suffix.

## UI Landing Zone

- Reader: show a comment marker at the right edge of eligible blocks.
- Editor preview: show the same markers in preview/visual surfaces.
- Comments panel: group by anchor first, then by unresolved/resolved state.
- Empty anchor state: if the block disappeared, show the quote and a "page-level
  fallback" label rather than hiding the thread.

## Go/No-Go

Go for the block/heading version because it fits the current Markdown canonical
model and reuses the existing comment service. No-go for arbitrary ranges until
the editor has a proven stable mapping between Markdown source positions and
rendered preview nodes.

## As built

`packages/core/src/anchors/` reads the blocks of rendered HTML, finds an anchor on
them, and carries anchors over an edit. Server and browser use the same code.

**Selected words are supported.** The reason to defer them was that offsets in the
Markdown source shift. An anchor holds no offsets. It holds the words, 60
characters around them, and the text of their block, all as a reader sees them.

**Following an edit.** After each change of a page's text the server has the blocks
from before and after, and moves the anchors with them:

1. Blocks that did not change keep their anchors, also at another position.
2. Between blocks that stayed, a changed block is matched with the most similar
   one. A heading that was replaced at its place counts as renamed.
3. In a matched block, the words are followed character by character. When the
   block was split, they are looked for in its other part.
4. When the block is gone, its words are looked for elsewhere together with what
   stood around them. If they are not there, the anchor is marked as lost, and only
   the very same text brings it back.

**Finding a place without the text from before**, as after an import or in an open
browser, uses what the anchor holds. When two blocks are about equally similar, none
is taken: a detached comment can be attached again, but one at a wrong place
misleads. The anchor keeps its first `quote`, so that `changed` can be told from
`attached`.

**Differences from the data model above.** `page_comment_anchors` has no `path`,
because the page id survives a move. It has the words, their surroundings, the
beginning of the block, its position, a flag for a place that was removed, and a
version that keeps two edits at once from overwriting each other's result.
`page_comment_replies` holds which thread a reply belongs to, and
`page_comment_sources` who wrote an imported comment. `page_comments` is unchanged.

**Other differences**

- The id of a fence without `id:` is a hash of what it shows, not of its source, so
  that it can be computed from stored HTML too.
- `id:` with a single word is a setting in callouts and other fences with fields.
  Before, a callout showed the line as text. It still does so with a sentence, as
  in `id: the employee number is required`.
- A comment without a place is listed under "Text no longer on the page", apart
  from comments on the page as a whole.
- Words that a block repeats are told apart by all of the text around them, and
  blocks that say the same by their order.
- A comment on words that are not saved yet waits in the browser tab, and goes on
  at its words when the page is saved.
- A selection over several blocks becomes a comment on its part in the first one.
- A Base in the text is one block. A comment can be about the view as a whole, but
  not about words in its rows, because not every reader may see the same rows.

**Confluence.** `readInlineCommentMarkers` reads `ac:inline-comment-marker` from
Confluence's storage format, and `confluenceCommentAnchors` finds the same places
on the imported page. The importer (#487) can store the result as it is.
