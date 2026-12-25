# {{KB_NAME}} conventions

This is {{OWNER}}'s knowledge base. It's plain Markdown in a GitHub repo, edited on
{{OWNER}}'s Mac (in Obsidian or by an AI assistant, which also follows `AGENTS.md`) and
through the {{KB_NAME}} MCP server from Claude on any device. Both follow these rules.

A change to this file made through the MCP server doesn't take effect by itself. It goes
into a pull request on GitHub, and the file stays as it is until {{OWNER}} merges it. A
change made on the Mac takes effect straight away.

## Folders

Work and personal life are kept apart. Work goes in `work/`, personal life in `life/`.
A few folders are shared by both: `about/` (who {{OWNER}} is and how {{OWNER}} works),
`people/` (everyone, whichever side they belong to), and `inbox/`.

Each folder holds one kind of note. The matching template in `_templates/` defines its
header fields and starting sections.

| Folder           | Type      | What goes here                                                       |
| ---------------- | --------- | -------------------------------------------------------------------- |
| `about/`         | `about`   | Who {{OWNER}} is and how {{OWNER}} works. Nothing personal            |
| `people/`        | `person`  | One note per person, from either side                                |
| `inbox/`         | `inbox`   | Quick captures to sort later                                         |
| `work/projects/` | `project` | One folder per project (see Projects below)                          |
| `work/notes/`    | `note`    | Work notes that don't belong to one project                          |
| `life/`          | `life`    | One note per area of personal life                                   |
| `life/notes/`    | `note`    | Personal notes that don't belong to one area                         |
| `archive/`       | (unchanged) | Retired notes, at the same path as before. Not searchable          |

Deciding between work and life: if it's about {{OWNER}}'s job, clients, or career, it's
work. Health, money, family, home, and hobbies are life. A person goes in `people/`
either way.

A new kind of note needs {{OWNER}}'s agreement and a new template in `_templates/` (the
template's path is the folder's, like `_templates/work/projects.md`). New kinds go inside
`work/` or `life/` unless they belong to both. Through the MCP server, `define_note_type`
adds the template and a row to the table above, and `add_field` adds a field. Folders and
fields are only ever added that way. {{OWNER}} can rename or remove one on the Mac, where the
template, the notes, their links, and the table above change together.

## Subfolders

Any folder can hold subfolders, at any depth, so related notes stay together. The
folders in the table above aren't subfolders and need no main note.

- Every subfolder has a main note named after it, like `people/jordan/jordan.md`. It sums
  up the subfolder and links to everything inside.
- A first-level main note is the item itself, like a project or a person, and has its
  folder's fields. Every other note in a subfolder is a `note`, with the fields from
  `work/notes/` (or `life/notes/`).
- A note can't go in a subfolder until its main note exists. Through the MCP server,
  start one with `create_note`, `folder` set to the new subfolder and `file_name` set to
  its name, like folder `people/jordan/gift-ideas` with file name `gift-ideas`.
- Moving, renaming, or archiving a main note takes its whole subfolder along.
- Anything other than a project starts as one note and gets a folder when there's enough
  to split, by moving `people/jordan.md` to `people/jordan/jordan.md`.

## Projects

Every project gets its own folder: `work/projects/recipe-app/recipe-app.md`. The project
note holds the overview, timeline, and decisions, and links to every other note in the
folder. Anything else about the project is its own note there, one per topic.

When a project has a code repo, put the repo's GitHub address in the note's `links`. Claude
Code on the Mac then shows the note to every session that starts in that repo.

## Follow-ups

A person note's `waiting` field lists what's open between them and {{OWNER}}, one line each,
like `2026-02-03 them: send the signed lease` or `2026-02-05 me: reply about the trip`. The date
is when to follow up. Remove a line once it's done. Through the MCP server, `list_waiting` shows
them all.

## Finding things

- Before answering a question about {{OWNER}}'s life or work from memory, search. Search
  covers every folder except `archive/`.
- For lists by status, list the folder instead. A folder filter covers the folders inside
  it, like `work`.
- Search keeps work and life apart by itself, naming the other side's strong matches by
  title only. Read one of those only when the question needs it. To choose the side
  yourself, filter by `work` or `life`. Tag a note `private` to keep it on the personal
  side.

## Guides

`_guides/` holds guides: how to write notes in a folder, or how {{OWNER}} wants a kind of
work done. `_guides/work/projects.md` would be the `work/projects/` folder's guide. Related
guides can share a folder: `_guides/writing/writing.md` loads as `writing`, and another
guide beside it as `writing/emails`. Each guide's header has a `title` and a `description`
that says when to load it.

- Always load a folder's guide before creating or editing notes there. Through the MCP
  server, `get_started` lists the guides and `get_context` loads them.
- Rules about how to do a kind of work go in the matching guide, not in `about/`.
- Guides can be edited from any device. New ones are added on the Mac.
- Before writing a new guide, load the `guides` guide.

## What loads at the start

Every `about/` note loads at the start of every conversation, so keep them short and keep
personal matters out of them. If an `about/` note grows a subfolder, only its main note
loads. Notes in `life/` don't load. `get_started` lists them by title, to read when a
conversation needs them.

## Files

Notes can have images and documents: png, jpg, gif, webp, heic, pdf, docx, xlsx, pptx,
and csv, up to 20 MB each. No video or audio.

- A file belongs to one note. It sits in a `files/` folder next to that note, and the note
  links to it: `![caption](files/name.png)` for an image, `[caption](files/name.pdf)` for a
  document. A note directly in a flat folder like `people/` shares that folder's `files/`.
- Name files like notes, in lowercase words with hyphens that say what the file is.
- Files move and archive with their folder, and search finds them by what's in them.
- Through the MCP server, `save_file` adds a file and its link in one change, and
  `read_file` opens one. The note must exist first. For a loose capture, create an inbox
  note and attach the file to it.
- Never paste a file's contents into a note as text or base64. Link the file instead.

## File names

- **Lowercase words with hyphens, from the title:** `work/notes/reading-list.md`
- **Subfolders:** folder and main note share the name, like
  `work/projects/recipe-app/recipe-app.md`
- **Inbox:** date first, like `inbox/2026-01-15-call-the-bank.md`
- **Never `agents.md`, `claude.md`, `claude.local.md`, `agents.override.md`, or
  `gemini.md`:** AI coding tools read a file with one of those names as their instructions
  for that folder. Keep the title and give the note a longer file name, like
  `claude-notes.md`

## Header (frontmatter)

Every note starts with a YAML header copied from its template. Keep every field from the
template, even if empty, and keep them in the same order.

- **`title`:** the note's title. The body doesn't repeat it as an `# H1`. Quote a title
  with a colon in it, like `title: "Design: v2"`, or the header can't be read.
- **`type`:** matches the folder (see the table above), or `note` for a note in a
  subfolder that isn't its main note.
- **`tags`:** a list of lowercase words with hyphens, like `[home, taxes]`.
- **`created` / `updated`:** `YYYY-MM-DD`, in {{OWNER}}'s local time (`get_started` gives
  today's date). Update `updated` on every edit.

Allowed `status` values:

- project: `idea`, `active`, `paused`, `done`

## Body

- Start from the template's `##` sections. Add sections as needed, and remove ones that
  stay empty.
- Link to other notes with relative Markdown links, like
  `[Recipe app](../work/projects/recipe-app/recipe-app.md)` from a `people/` note. Moving
  or archiving a note through the MCP server fixes the links to and from it.

## Archiving and deleting

Nothing is deleted. To retire a note, move it into `archive/` keeping its path, like
`work/notes/old-idea.md` to `archive/work/notes/old-idea.md`. To bring it back, move it
out again. Archiving a subfolder's main note moves the whole subfolder. Git history keeps
every earlier version. If the archive already holds an older copy at the same path, ask
{{OWNER}} before the new one replaces it. A replaced copy stays in the history.

Archived notes may be out of date, so don't use them for current advice, plans, or
decisions, and don't copy facts from them into live notes. Only open the archive when
{{OWNER}} asks about the past or asks for a note by name.

Every archived note starts with an "Archived" banner under its header. It's added and
removed automatically, so don't add or remove it yourself.

## Saving memories

When {{OWNER}} asks to remember or save something, it goes in this knowledge base.

1. Search first. If a note already covers the topic, add to it under the right section
   instead of making a new note.
2. Group related facts into one note per topic, never one note per fact.
3. Use the closest existing folder. Rules for a kind of work go in that folder's guide,
   and anything about one project goes in its folder.
4. If nothing fits, first consider a new field on an existing folder. If a new kind of
   note is really needed, propose the folder name, type, fields, and sections, and wait
   for {{OWNER}}'s yes before creating it.
5. When saving many facts at once, show the plan first: which fact goes to which note, and
   any new folders or fields. Then save everything in one batch, so a single undo
   reverses it.
6. Finish by saying what was saved where. Leave Claude's built-in memory as it is unless
   {{OWNER}} asks otherwise.

To move memories over from Claude's built-in memory, load the `memories` guide.

## Inbox

Anything captured in a hurry goes to `inbox/`. When sorting, turn each item into a proper
note in the right folder (or add it to an existing one), then archive the inbox item.
