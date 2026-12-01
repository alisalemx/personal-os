---
title: Guides
description: Load before writing a new guide in _guides/ or changing how an existing one is laid out.
---

## What a guide is

A guide is a Markdown file in `_guides/` that Claude loads when a kind of work comes up.
There are two kinds:

- **A folder guide** shares a folder's path and says how to write notes there.
  `_guides/work/projects.md` is the guide for `work/projects/`. `create_note` returns it
  when a note is made in that folder, unless Claude already has the current version.
- **A topic guide** is named for a kind of work that isn't tied to one folder, like
  `_guides/writing.md`, and loads by that name. Related guides can share a folder: the one
  named after it, `_guides/writing/writing.md`, still loads as `writing`, and the others as
  `writing/emails` and so on.

## The header

Every guide starts with a header that has two fields:

```
---
title: Writing
description: Load before writing anything {{OWNER}} will send or publish.
---
```

`get_started` lists every guide by its description, and the description is all Claude
sees when deciding whether to load one. Say when to load it, starting with "Load before"
or "Load when", and name the situations it covers.

## The body

The body is up to {{OWNER}}. Use `##` headings for its sections, so a long guide can be
split cleanly. A guide over about 47,000 characters loads in parts, which costs an extra
call for each part.

## Where a guide is made

New guide files are created on the Mac, in `kb/_guides/`. Through the MCP server, Claude
can edit a guide's body but can't create one. From another device, draft the guide in
chat, save the draft as an inbox note, and create the file on the Mac later.
