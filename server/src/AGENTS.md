# How the server behaves

Read this before changing how the server works. The rules for working in this repo (what
the server may write, deploying, testing, limits) are in `../AGENTS.md`. File names below
are in this folder unless they say otherwise.

## Names

- `OWNER_NAME` and `KB_NAME` in `../wrangler.jsonc` go into every tool description,
  reply, and sign-in page (`names.ts`). `index.ts` sets them before anything else runs,
  so text that names the owner is built inside a function, never in a constant at the
  top of a file.
- Commits made through the server are signed `Claude (<KB_NAME>)` (`github.ts`).

## Notes and folders

- The folder structure isn't hard-coded. It comes from `_templates/` in the notes repo:
  one template per folder, whose header fields are the allowed fields. Adding a template
  adds a folder. `_templates/work/projects.md` is the `work/projects/` folder, and a
  folder filter like `work` covers everything inside it. A note belongs to the deepest
  folder with a template that holds it.
- Any folder can hold subfolders, at any depth, each with a main note named after it
  (`people/jordan/jordan.md`). A note can't go in a subfolder until its main note exists,
  and `create_note` starts one with the folder set to the subfolder and the file name to
  its name. A first-level main note has its folder's fields. Every other note in a
  subfolder has the `notes` fields of its side (`work/notes`). Moving, renaming, or
  archiving a main note takes the subfolder along.
- Projects always get a folder: `create_note` in `work/projects` makes
  `work/projects/<name>/<name>.md` (`OWN_FOLDER` in `notes.ts`). Anything else starts as
  one note and gets a folder by moving it. `get_started` names the people folders with
  their subfolders (`LISTED_FOLDERS`).
- A status can retire a note into the archive in the same commit (`ARCHIVE_STATUSES`).
  The starter has none.
- Moving a note fits its header to the new folder: the template's fields in order, the
  new type, and any other field kept only if it holds a value. Editing does the same.
- A note whose header doesn't parse is still read and searched, but edits to it are
  refused and moves leave its header as it is, since writing it back would save an empty
  header.
- Edits need the version from `read_note`. If the note changed in the meantime, the edit
  is refused, so newer work is never overwritten.
- `undo_change` reverses one commit, made through Claude or by the Mac sync. It's refused
  when any of its files changed again afterwards, and when the commit touched something
  the server doesn't manage.
- Note file names are lowercase words with hyphens, and a move can't make a name that
  differs from another note only in capitals, since the Mac's disk treats them as one
  file.
- A note can't be called `agents.md` or `claude.md`. `../AGENTS.md` says why.

## Moves, links, and the archive

- Links are fixed on every move and archive. The index keeps a `links` table (which note
  links to which, archived notes included, plus header fields holding a note path), so a
  move rewrites the relative links in the moved notes and in every note that points at
  them, in the same commit. Notes changed since the last index run are checked too.
- Archiving adds a banner under the note's header (`> [!warning] Archived <date>` plus a
  line saying it's history only), and restoring takes it off. A subfolder gets it on every
  note. `read_note` and `list_notes` repeat the warning. The Mac sync does the same for
  notes archived or restored by hand (`../../scripts/archive-banners.sh`), and the
  wording in both places must match.

## Search

- Search runs keyword (D1 full-text) and meaning (Workers AI `bge-m3` embeddings in
  Vectorize) together and merges the rankings. Archived notes aren't searchable.
- A question word that no note uses is swapped for the closest words the notes do use,
  found in `chunks_vocab`, the index's word list. Those words only count in the 5
  sections that match the question best by meaning.
- A note ranks by its best-matching section alone.
- Search keeps work and life apart. Without a folder filter, it first compares the
  question by meaning with a short list of work and life topics (`SIDE_TOPICS` in
  `search.ts`). If that's unclear, it looks at the top 3 work and life matches and picks
  a side if one holds 70% of their weight. The other side is left out, and any of its
  notes that ranked in the top 3 overall are named by title only, so Claude opens
  personal notes on purpose. A question that's unclear both ways sees both sides.
- Notes in `people/` and `inbox/` get a side when they're indexed (the `side` column):
  life if tagged `private`, otherwise from comparing the whole note with the same topics.
  Someone who fits both stays on both. `about/` is always both.
- A cron job runs every minute and re-indexes anything that changed outside the server
  (Mac sync, edits on github.com). Writes refresh the index too, after the reply is sent.
  Meaning search can take a few minutes to catch up, because Vectorize processes writes
  in the background.
- A note or file that fails to index 3 times in a row is skipped until it changes.
  `get_started` tells Claude to mention it. Reaching Cloudflare's request limit isn't a
  failure: the run stops and the next one carries on.
- Each search, and each note or file opened, is logged in D1 for 90 days
  (`searchlog.ts`). `../AGENTS.md`, under "Testing", says how the log is used.
- Folder filters in meaning search need a Vectorize metadata index on `folder`, which
  `npm run first-deploy` creates.

## Rules and guides

- The rules for saving are in the notes repo's `CONVENTIONS.md` and reach Claude through
  `get_started` on every device. Edit that file to change behavior. An edit on the Mac
  takes effect at once. One made through the server (`edit_note`, a new note type, or a
  new status) is put back by the Mac sync and held until the owner approves it, and the
  tool's reply says so. The server's instructions, the `skill://personal-os/SKILL.md`
  resource, and the `transfer_memories` and `remember` prompts only point at those rules.
- A change to the owner's AI instructions (`about/preferences.md`) or `CONVENTIONS.md`
  gets a second look before it's committed (`rulescheck.ts`). Clef, Cloudflare's decision
  model on Workers AI, answers seven yes or no questions about it (runs commands, sends
  data, trusts a source, grants access, skips checks, hides things, planted). The verdict
  goes into the commit message as a `Clef-Check` trailer: flagged when any answer reaches
  50%, clear below that, or not checked with the reason. The Mac's hold reads it, and the
  change is held either way. It runs in `Repo.putFile` and `Repo.commit`, so every tool
  and undo goes through it. It never stops a write: Clef gets 5 seconds, and a failure is
  written as not checked. The tool's reply never mentions it, and `recent_changes` shows
  only a commit's first line, so whoever planted a change gets nothing to reword against.
  A change worded to slip past Clef can still get through, so it only adds a warning to
  the hold.
- `_guides/` holds guides. A guide that shares a folder's path is that folder's guide, and
  any other guide loads by its name. `get_started` lists them and `get_context` loads
  them. Creating a note returns its folder's whole guide, and editing one returns a
  pointer to it.
- `get_context` returns everything asked for in one result when it fits in 47,000
  characters, and in parts when it doesn't (`parts.ts`). Guides and notes keep the order
  asked, and one that fits in a part of its own moves to the next part whole. Only one too
  long for a part gets cut: at a `## ` heading where it can, then a `### ` heading, then a
  paragraph, never inside a code block or straight after a heading. Each part says which
  part it is and how to load the next, with the `version` (the commit the first part
  read), so an edit in between can't repeat or skip a section.
- Notes directly in `life/` stay out of `get_started` and are listed by title, to load
  when needed.

## Files

Notes can have images and documents (png, jpg, gif, webp, heic, pdf, docx, xlsx, pptx,
csv; up to 20 MB each). All the rules are in `files.ts`.

- A file sits in a `files/` folder next to the note it belongs to, and the note links to
  it, so a file moves and archives with its folder. A note directly in a flat folder
  shares that folder's `files/`.
- Search reads them. Workers AI's `toMarkdown` turns a PDF or Office file into text and
  describes an image (HEIC goes through the Images binding as JPEG first), and that text
  is chunked and embedded like a note.
- `read_file` returns images as images, shrunk to 1568 px through the Images binding, and
  documents as text.
- Files from Claude chat: `save_file` checks the note and the name, then returns a signed
  upload link (`/upload/<token>`, one file, 30 minutes). Claude sends the file there from
  its code sandbox, or the owner opens the link and picks the file on a small page. The
  upload is one commit that adds the file and the link in the note. Bodies are read with a
  20 MB cap, whatever size they claim. The sandbox can only reach the server when its host
  (from `PUBLIC_URL`) is in claude.ai's allowed domains for code execution. `save_file`
  can also fetch a file from a web address.
- Claude Code on the Mac uses the same upload link. The Mac's copy of the notes can be up
  to 2 minutes behind GitHub, so copying a file into `kb/` by hand right after a change
  through the server could clash with it.
- Uploads never handle the file in JavaScript beyond reading its bytes: base64 goes
  through `node:buffer`, which is native, so big files stay inside the Worker's CPU limit.

## Sign-in and what the server can reach

- Only the owner's GitHub account is let in, checked by its account number so a renamed
  username can't be reclaimed by someone else (`ALLOWED_GITHUB_IDS` in
  `../wrangler.jsonc`).
- Sign-in only returns to Claude (claude.ai, claude.com) or an app on the same computer
  (localhost), so an app posing as Claude can't collect a token (`ALLOWED_REDIRECT_HOSTS`).
- The GitHub sign-in token is thrown away. Sign-in only proves who you are. The server
  writes with its own token, limited to the notes repo.
- Refresh tokens last 90 days after last use.
- The server only writes what it manages, and `undo_change` and the link fixing in a move
  keep to the same list (`undo.ts`). `../AGENTS.md`, under "What the server may write",
  has the list and the reasons.

## Safety reasons worth keeping

- **Notes and code are separate repos.** The Mac sync commits everything in `kb/`, so
  code there would reach GitHub half-written. GitHub can limit the server's token to one
  repo but not to one folder, so a shared repo would let Claude edit the server's code
  through the connector. Every Claude plugin install copies the whole workspace repo, so
  notes kept there would land on every machine that has the plugin.
- **The rules check only warns.** Clef can be fooled, so a change through Claude is held
  for the owner whatever Clef says.
