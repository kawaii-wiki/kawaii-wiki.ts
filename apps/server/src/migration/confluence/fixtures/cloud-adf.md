## Release plan

Ask @Aoi before :date[2027-01-15]. Status: :status[In progress]{color=yellow} 🚀

**Bold** *italic* ~~struck~~ `a*b` x2 commented words

- [x] Write the notes
- [ ] Send them

<!-- kw:columns v=1 -->

Left column

<!-- kw:column -->

Right column

<!-- /kw:columns -->

```callout
type: info

Read the plan.
```

````javascript
const fence = "```"
deploy(fence)
````

<!-- kw:table v=1 -->
| **Step** | **Owner** |
| --- | --- |
| Build \| test | Aoi |
| • tag • publish | ^ |

```callout
type: expand
title: Details

Hidden until opened.
```

![Diagram](ref:asset:attachment:101/diagram.png)

[https://example.com/a(b)](https://example.com/a%28b%29) [the file](ref:asset:attachment:101/diagram.png)

```embed
url: https://example.com/card
```

- Ship on Friday

Inside details

```synced
kwref:WyJzeW5jZWQiLCJwYWdlOjEwMCIsInBhZ2UiLCIiXQ~
→ [Home](ref:page:page:100)
```

````callout
type: confluence-macro
title: Confluence macro: gantt

```json
{
  "attrs": {
    "extensionKey": "gantt",
    "extensionType": "com.vendor.gantt",
    "parameters": {
      "rows": 3
    }
  },
  "type": "extension"
}
```
````

````callout
type: confluence-macro
title: Confluence content: futureNode

Content of a node from the future

```json
{
  "attrs": {
    "flavour": "x"
  },
  "content": [
    {
      "content": [
        {
          "text": "Content of a node from the future",
          "type": "text"
        }
      ],
      "type": "paragraph"
    }
  ],
  "type": "futureNode"
}
```
````
