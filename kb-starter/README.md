# {{KB_NAME}} knowledge base

{{OWNER}}'s personal knowledge base, in plain Markdown. It's edited on the Mac (in Obsidian
or by Claude Code) and through the {{KB_NAME}} MCP server from Claude on any device. It
started from the Personal OS starter.

## Layout

Work and personal life are kept apart.

- **`about/`:** who {{OWNER}} is, and the instructions every AI assistant follows
  (`preferences.md`). Loads at the start of every conversation.
- **`people/`:** one note per person, from either side.
- **`inbox/`:** quick captures to sort later.
- **`work/`:** projects and work notes.
- **`life/`:** one note per area of personal life, and personal notes.
- **`archive/`:** retired notes, kept for history only.
- **`_templates/`:** the header fields and starting sections for each kind of note. Adding
  a template adds a folder.
- **`_guides/`:** guides Claude loads when a kind of work comes up. The `guides` guide
  says how one is laid out.
- **`_skills/`:** skills for AI agents on the Mac. The sync job links each one into Claude
  Code and the other agents. `check-approvals` reviews changes that wait for approval.

Images and documents sit in a `files/` folder beside the note they belong to.

## Getting started

`about/me.md` and `about/preferences.md` are empty. Fill them in, by hand or with Claude.
Nothing is copied into Claude Code's instructions until `preferences.md` has a `##`
section.

## How it stays in sync

A sync job on the Mac commits and pushes local changes to GitHub every couple of minutes.
The MCP server writes to the same repo, with one commit per change, so anything can be
undone from the history. Nothing is ever deleted: retired notes move to `archive/`.

## Rules

- **[CONVENTIONS.md](CONVENTIONS.md):** folders, file names, headers, archiving, and
  saving memories. Everyone editing here follows it.
- **[AGENTS.md](AGENTS.md):** extra rules for AI assistants working in the folder on the
  Mac, including how to fix a stuck sync.
