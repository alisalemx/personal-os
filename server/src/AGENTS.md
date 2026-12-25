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
- Several edits to one note go in one `edit_note` call (`edits`) and land as one commit, so one
  undo reverses them all. They're applied in order under the one version check
  (`editBodyAll` in `notes.ts`). The first that fails stops the batch, nothing is written, and
  the error names it.
- `undo_change` reverses one commit, made through Claude or by the Mac sync. It's refused
  when any of its files changed again afterwards, and when the commit touched something
  the server doesn't manage.
- Note file names are lowercase words with hyphens, and a move can't make a name that
  differs from another note only in capitals, since the Mac's disk treats them as one
  file.
- A note can't take a name the Mac reads as instructions, like `claude.md`. `../AGENTS.md`
  lists the names and says why.

## Waiting on people

- A person note's `waiting` field lists its open follow-ups, one line each:
  `YYYY-MM-DD them: what` when they owe the owner something, `YYYY-MM-DD me: what` when the
  owner owes them. The date is when to follow up. The format lives in the template's comment, so
  `create_note` shows it. An owner who doesn't want it takes the field out of the template.
- `list_waiting` reads the lines from the index (`waitingRows` in `search.ts`) and groups them
  into overdue, due today, and coming up (`waiting.ts`). A line that doesn't fit the format, or
  whose date isn't a real day, is listed apart, so a typo shows up. YAML turns an unquoted line
  like `- 2026-12-29 them: intro` into a one-key map, and that's read back into the line.
- With no `side` it lists everyone and marks a person on the life side only as "personal". With
  one, it lists that side and the people on both. It always knows the side, whatever
  `SEPARATE_WORK_AND_LIFE` says.
- It looks only in `people/`, at notes with the type `person`.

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

- An older copy already in the archive blocks archiving until the owner agrees. The refusal
  names its title and dates, and `replace` lets it give way in the same commit, the whole
  folder for a folder, so old and new files don't mix (`planMove`). A status that archives a
  note never replaces.

## Search

- Search runs keyword (D1 full-text) and meaning (Workers AI `bge-m3` embeddings in
  Vectorize) together and merges the rankings. Archived notes aren't searchable.
- A question word that no note uses is swapped for the closest words the notes do use,
  found in `chunks_vocab`, the index's word list, fetched by letter
  range so each word reads a few hundred rows and not the whole list. Those words only count in the 5
  sections that match the question best by meaning.
- Notes and files are searched by section. `chunkBody` in `search.ts` cuts a section over
  1,500 characters (`CHUNK_MAX`) at blank lines, then between the lines of a list or table,
  then at sentence ends, and last by length. `embed()` cuts anything over 3,000 characters
  (`EMBED_MAX`), which keeps the side check's input the length it was tuned on.
- A note ranks by its best-matching section alone.
- Search keeps work and life apart. Without a folder filter, it first compares the
  question by meaning with a short list of work and life topics (`SIDE_TOPICS` in
  `search.ts`). If that's unclear, it looks at the top 3 work and life matches and picks
  a side if one holds 70% of their weight. The other side is left out, and any of its
  notes that ranked in the top 3 overall are named by title only, so Claude opens
  personal notes on purpose. A question that's unclear both ways sees both sides.
- `SEPARATE_WORK_AND_LIFE` set to `no` in `../wrangler.jsonc` turns that off (`keepsSidesApart`),
  and the `search` tool's description changes with it. It's for an owner whose notes don't
  split that way. Any other value, or none, leaves it on.
- Notes outside `work/`, `life/`, and `about/`, like the ones in `people/`, `inbox/`, or a
  top-level folder the owner added, get a side when they're indexed (the `side` column):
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
  new status) waits in a pull request until the owner merges it. The server's instructions, the `skill://personal-os/SKILL.md`
  resource, and the `transfer_memories` and `remember` prompts only point at those rules.
- No tool writes `CONVENTIONS.md` to the main branch. A change goes on a new branch cut from
  main, as one commit, with a pull request (`Repo.openReview` in `github.ts`, the wording in
  `review.ts`, the tools' paths in `rules.ts`). One pull request per change.
  - The branch is `review/conventions-<short id>`, or `review/flagged-conventions-<short id>`
    when Clef flags the change. The Mac sync reads only the branch list.
  - The pull request opens with Clef's verdict, then the lines added, removed, and moved, each
    with its headings. The tool's reply gives the link and never the verdict, and names an
    earlier pull request that's still open.
  - `define_note_type`, and a new status through `add_field`, commit the template to main so
    it works at once, and open a pull request for the line in the rules. If that can't be
    opened, the reply says the line is missing, since the template is already saved.
  - `Repo.putFile` and `Repo.commit` refuse any change that holds the file (`refuseReviewed`).
    `undo_change`, `move_note`, and `archive_note` refuse it too.
  - Listing open pull requests comes first and needs the token's pull request permission.
    Without it nothing is written, and the error says what to add. A branch whose pull
    request fails to open is deleted.
- Clef and the pull request read the same account of a change (`lineChanges` in
  `rulescheck.ts`), since a rule under another heading can mean the opposite with no word
  changed. `placedLines` gives every line the headings above it, on both sides. A line with
  no partner is added or removed. A paired line is listed as moved when it changed place or
  its headings changed around it. Clef also gets a kept line under other headings as both
  added and removed, because listed only as moved it can score just under the threshold.
  Nothing a line says can pass for the note about where it is. `test/rulescheck.test.ts`
  checks this with thousands of random changes. It doesn't read headings underlined with
  `===` or `---`, or fences inside deeply indented list items. An HTML comment is invisible
  in the pull request's text and shows only in its diff.
- A change to the owner's AI instructions (`about/preferences.md`) or `CONVENTIONS.md`
  gets a second look before it's committed (`rulescheck.ts`). Clef, Cloudflare's decision
  model on Workers AI, answers seven yes or no questions about it (runs commands, sends
  data, trusts a source, grants access, skips checks, hides things, planted). The verdict
  is flagged when any answer reaches 50%, clear below that, or not checked with the reason.
  For the AI instructions it goes into the commit as a `Clef-Check` trailer, which the Mac's
  hold reads, and for the rules it opens the pull request. The change waits either way. It
  runs in `Repo.putFile`, `Repo.commit`, and `Repo.openReview`, so every tool and undo goes
  through it. It never stops a write: Clef gets 5 seconds, and a failure is
  written as not checked. The tool's reply never mentions it, and `recent_changes` shows
  only a commit's first line, so whoever planted a change gets nothing to reword against.
  A change worded to slip past Clef can still get through, so it only adds a warning to
  the hold.
- `_guides/` holds guides. A guide that shares a folder's path is that folder's guide, and
  any other guide loads by its name. A guide named after its own folder takes the folder's
  name (`guideName` in `notes.ts`), so `_guides/writing/writing.md` loads as `writing` and the
  one beside it as `writing/copy`. `get_started` lists them and `get_context` loads
  them. Creating a note returns its folder's whole guide, unless Claude passed the
  guide's current version in `guide_versions`, which gets a one-line reminder. Editing one
  returns a pointer to it. `get_context` shows each guide's version.
- `get_started` is one text while it fits in 47,000 characters. Once it doesn't
  (`startedParts` in `parts.ts`), the folders and the rules come first and the `about/` notes
  move to the next part, since the rules matter most to an assistant that stops after part 1.
- `get_context` returns everything asked for in one result when it fits in 47,000
  characters, and in parts when it doesn't (`parts.ts`). `read_note` does the same with a long
  note. Guides and notes keep the order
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
  upload link (`/upload/<token>`, 30 minutes). With `files`, one link takes several: each is
  its own request, stored as a blob and listed in D1 (`uploads`), and the one that brings the
  last file commits them all with their links. Claude sends the file there from
  its code sandbox, or the owner opens the link and picks the file on a small page. The
  upload is one commit that adds the file and the link in the note. Bodies are read with a
  20 MB cap, whatever size they claim. The sandbox can only reach the server when its host
  (from `PUBLIC_URL`) is in claude.ai's allowed domains for code execution. `save_file`
  can also fetch a file from a web address.
- A Claude Code session in the cloud can push to the notes repo but often can't reach the
  upload link, since its network allows only the hosts its environment lists. So the link's
  reply also gives git commands that put the file alone on a branch named
  `upload/<name>-<4 random hex>`, without touching the session's checkout, and `save_file` with
  `from_branch` takes it from there (`saveFromBranch`). The branch has to hold exactly one file,
  so a real branch or a stale clone can't be swept in. The file gets the same type and size
  checks as an upload, and the branch is deleted afterwards. The push command writes `${commit}`
  with braces, since zsh reads `$commit:r` as a modifier.
- Claude Code on the Mac uses the same upload link. The Mac's copy of the notes can be up
  to 2 minutes behind GitHub, so copying a file into `kb/` by hand right after a change
  through the server could clash with it.
- Uploads never handle the file in JavaScript beyond reading its bytes: base64 goes
  through `node:buffer`, which is native, so big files stay inside the Worker's CPU limit.

## Sign-in and what the server can reach

- Only the owner's GitHub account is let in, checked by its account number so a renamed
  username can't be reclaimed by someone else (`ALLOWED_GITHUB_IDS` in
  `../wrangler.jsonc`).
- Sign-in only returns to the hosts in `ALLOWED_REDIRECT_HOSTS` (Claude's, unless the owner
  adds one, like Antigravity's or ChatGPT's) or an app on the same computer (localhost), so an app posing as Claude can't collect a token.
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
- **The rules check only warns.** Clef can be fooled, so a change through Claude waits
  for the owner whatever Clef says.
