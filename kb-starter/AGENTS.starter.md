@CONVENTIONS.md

Read `CONVENTIONS.md` before creating or editing notes. It holds the rules for
everything here. (Claude Code loads it through the line above; other agents open it.)

## Working in this folder

This folder syncs to GitHub automatically every couple of minutes, and the
{{KB_NAME}} MCP server edits the same files from the cloud. So:

- Don't rewrite or reformat notes you weren't asked to touch.
- Don't commit, pull, or push yourself unless asked. The sync job does it.
- If `git status` shows a rebase or merge in progress, stop and tell {{OWNER}}.
- Never name a file `agents.md`, `claude.md`, `claude.local.md`, `agents.override.md`, or
  `gemini.md`, in any folder or capitals, apart from this one. Claude Code, Codex, and
  Antigravity read a file with one of those names as instructions for the folder it's in.
  The {{KB_NAME}} server refuses them, so give a note a longer name, like `claude-notes.md`.
- {{OWNER}} may edit these notes in Obsidian. Its settings in `.obsidian/` sync between Macs
  (normal Markdown links, new notes in `inbox/`, templates from `_templates/`). The
  open-notes files (`workspace*.json`) are ignored because they change on every click.
- Obsidian rewrites its own settings files when it opens, with no newline at the end.
  If you edit a `.obsidian/*.json` file, leave out the final newline too, or the file
  shows as changed every time Obsidian opens.

## Doing by hand what the MCP server does by itself

- Never delete a note. Retire it by moving it into `archive/` at the same path. The
  sync job adds the "Archived" banner, and takes it off a note moved back out.
- When the archive already holds an older copy at that path, ask {{OWNER}} before the new one
  replaces it. With a yes, the older copy goes (its whole folder, for a folder), and git
  history keeps it.
- Moving or renaming a note outside Obsidian (`mv`, `git mv`): fix the relative links
  to and from it in every note yourself.
- Moving a note to a different kind of folder: give it that folder's `type` and header
  fields, in the order of its template in `_templates/`. Keep the values it already
  has, and drop old fields that are empty.
- **A file for a note:** copy it into the `files/` folder beside the note and link it
  from the note. Obsidian puts pasted images there by itself. If this conversation
  changed the note through the {{KB_NAME}} connector, use `save_file` and its upload link
  instead, since `kb/` can be up to 2 minutes behind that change.
- **A file from a cloud session:** don't commit it with your checkout or push it to `main`,
  because a cloud session's copy can be behind GitHub, and a push from it can undo newer
  edits. Call `save_file` for the note. If the session can't reach its upload link, run the git
  commands its reply gives, then call `save_file` again with `from_branch`.
- A new kind of note, once {{OWNER}} agrees: add its template in `_templates/` and its row
  to the table in `CONVENTIONS.md`. New guides go in `_guides/`.
- **Searching the files directly:** leave `archive/` out.
- **Undoing a change the server refuses:** `undo_change` only reverses changes to notes,
  their files, guides, and templates. A sync that also touched a skill, this file,
  `README.md`, `CONVENTIONS.md`, or Obsidian's settings is undone here. Once {{OWNER}} agrees, run
  `git revert --no-edit <id>`, and the sync job pushes it. If the revert stops on a
  conflict, the sync job waits and shows a notification. Resolve the conflict and run
  `git revert --continue`, or run `git revert --abort` and put the files back by hand.

## Skills

`_skills/` holds {{OWNER}}'s own skills, one folder each with a `SKILL.md`, like
`_skills/weekly-review/`. The sync job links each one into `~/.claude/skills/`,
`~/.agents/skills/`, and, on a Mac with Antigravity, `~/.gemini/config/skills/`
(`scripts/link-skills.sh` in the workspace), so the folder here is the skill every agent
runs and an edit is live as soon as it syncs. Never copy a skill out.

- A skill holds the steps for a job. General guidance goes in a guide under `_guides/`,
  and the skill points to it.
- Write every reference so an agent can find it: the full path on the Mac, plus the
  `get_context` name when it's a guide. A skill is read through a link from another
  folder, so a relative link only works for files inside the skill's own folder.
- The {{KB_NAME}} server doesn't load skills and can't change this folder. Its `undo_change`
  refuses a change that touched a skill, so a skill edit is undone here on the Mac.

## Keeping this file and the README current

When you add, rename, or retire a top-level folder here, or change how this folder works
on the Mac (Obsidian's settings, what the sync does, skills), update `README.md` and
this file before you finish. The workspace's and the server's docs describe this folder
too, so check those as well. The full rule is in the workspace's `AGENTS.md`
(`../AGENTS.md` on the Mac).

## When {{OWNER}} says the sync is stuck

The sync job stops when the same lines of a note changed both here and through
Claude. Local work is safe in a "Sync from Mac" commit. To fix it:

1. `git fetch origin && git rebase origin/main`
2. For each conflicted note, keep both sides' content, merged sensibly. For the
   `updated` field, keep the later date.
3. `git add` the notes, `git rebase --continue`, then `git push`.
4. Tell {{OWNER}} in a sentence or two what was merged.

The sync also stops when `git status` shows "Unmerged paths" with no rebase or merge in
progress. That's an edit saved while a sync ran, on the same lines as a change from
Claude. The note has conflict markers, and the Mac's edit is also kept in
`git stash list` as "autostash". Merge both sides in the note as in step 2, `git add`
it, and drop that stash entry. The next sync commits and pushes it. Then tell {{OWNER}} what
was merged.
