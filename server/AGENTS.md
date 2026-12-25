# Personal OS server

The MCP server for the owner's knowledge base. `README.md` is short and written for a
person. This file holds the rules for working here. `src/AGENTS.md` says how the code
behaves, so read it before changing how the server works.

## Keep the docs in step with the code

Update them in the same commit as the code:

- A tool added, removed, renamed, or changed in `src/tools.ts`: the **Tools** table in
  `README.md` lists every tool registered with `server.registerTool`, one line each.
  Prompts and resources are covered in `src/AGENTS.md`.
- A change to how notes, folders, links, files, search, or sign-in behave:
  `src/AGENTS.md`.
- A change to a rule for working here, the plugin, testing, or limits: this file.

`npm run type-check` fails if the tool names in the code and the table differ. It can't
tell whether a description is still accurate, so check those against the code yourself.

## What the server may write

The server writes notes in the template folders (live or archived), the files beside
them, guides (body edits through `edit_note`), and templates (new folders and fields,
add-only). Keep it to those. It never writes `CONVENTIONS.md` to the main branch: a change
to it goes on a `review/` branch with a pull request, and the owner's merge is what puts it
on main (`src/AGENTS.md`, under "Rules and guides"). Besides `main` and its own `review/`
branches, it touches only `upload/` branches: `save_file` reads the one file on one, and deletes
the branch once the file is on main. It must never change `_skills/`,
`AGENTS.md`, `README.md`, or Obsidian's settings in the notes repo, and putting one back
to an earlier version counts as a change. Claude Code on the Mac runs those skills and
follows those files, and it can run commands there, while nothing holds a change to them
for the owner's approval. Ask the owner before adding anything that loads or writes
skills.

`undo_change` follows the same rule. A commit from the Mac sync can hold any file in the
repo, so `checkUndo` in `src/undo.ts` checks every file in the commit, and where a renamed
one came from. If one is outside the list it refuses the whole commit, names those files,
and says to undo the commit on the Mac. Keep that check in front of anything the tool
writes.

A path that Claude gives is checked where it comes in: `cleanPath`, then
`requireNotePath` or, in `edit_note`, the checks for a guide and the rules file. A tool
that gets its paths any other way, like from a commit or from the repo's file list,
checks them with `isManagedPath` in `src/undo.ts` before it writes. It's true only for what
the server may write to the main branch, so it leaves out `CONVENTIONS.md`. `read_note` reads
further than this list, since it opens any Markdown file by path.

The server also never writes a file named `agents.md`, `claude.md`, `claude.local.md`,
`agents.override.md`, or `gemini.md`, in any folder and in any capitals. Claude Code, Codex,
and Antigravity on the Mac read a file with one of those names as instructions for its folder, with no approval
step, as soon as a session opens any file there. `isInstructionName` in `src/notes.ts`
holds the list. `requireNotePath` refuses such a path unless the note is only being read.
`newNote` and `checkNewFolder` refuse to create one, with a hint to pick another file
name. `isManagedPath` leaves it out, so undo refuses it, and a move leaves the links inside
it alone and says which notes still point at the old path (`planMove` in `src/move.ts`).

## Matched by the Mac scripts

Five values here are also written in the workspace's scripts. Change them together.

- The commit author, `Claude (<KB_NAME>)` in `src/github.ts`, is `SERVER_AUTHOR` in
  `../scripts/config.sh`. The Mac uses it to tell a change made through Claude from an
  edit made on a Mac. Both are built from `KB_NAME`, so `KB_NAME` in `wrangler.jsonc` and
  in `personal-os.config` must be the same. If they differ, changes to the owner's AI
  instructions made through Claude stop being held, and the Mac's check that the server
  never commits `CONVENTIONS.md` to main stops working.
- `REVIEW_PREFIX` and `FLAGGED` in `src/review.ts` are the same names in
  `../scripts/reviews.sh`, and `../scripts/agent-rules.sh` looks for `review/flagged-` too.
  The Mac finds open pull requests from the branch names alone, so if they differ, one sends
  no notification and no reminder.
- `ARCHIVE_NOTICE` in `src/notes.ts` is `NOTICE` in `../scripts/archive-banners.sh`, the
  wording of the banner on archived notes.
- `INSTRUCTION_NAMES` in `src/notes.ts` is `INSTRUCTION_FILES` in
  `../scripts/kb-sync.sh`, which sends a notification if a file with one of those names
  ever arrives through Claude.
- `CHECK_TRAILER` in `src/rulescheck.ts` is `CHECK_TRAILER` in `../scripts/agent-rules.sh`,
  the commit trailer with Clef's verdict on a held change to the AI instructions. The
  script also reads its format (`<path> flagged`, `clear`, or `not checked`, then the
  scores in brackets), and `AI_INSTRUCTIONS` is `NOTE_PATH` in `agent-rules.sh`. If any of
  them differ, a flagged change gets the ordinary notification.

## Deploying

Deploy with `npm run deploy`, never `npx wrangler deploy`. It checks the installed
packages against `package-lock.json`, then runs the type check, the tests, the migrations, and the saved search questions first, and stops if one fails.
`.claude/settings.json` blocks the direct command for Claude.

A deploy bundles whatever is in `node_modules`, and the sync can pull a new
`package-lock.json` without installing it, so `scripts/check-packages.mjs` stops a deploy
from older packages, which could bring a fixed vulnerability back. Run `npm install` when it
does.

The first deploy on a new Cloudflare account is `npm run first-deploy`. It creates the
Vectorize index and its `folder` metadata index (deploys don't create those), deploys,
which creates the KV namespace and the D1 database and writes their ids into
`wrangler.jsonc`, and then applies the migrations. Commit `wrangler.jsonc` after it.

A change to a README or an `AGENTS.md` needs no deploy.

Secrets are set with `npx wrangler secret put <NAME>`:

| Name                    | What                                                              |
| ----------------------- | ----------------------------------------------------------------- |
| `GITHUB_CLIENT_ID`      | GitHub OAuth app, callback `<PUBLIC_URL>/callback`                |
| `GITHUB_CLIENT_SECRET`  | Same OAuth app                                                    |
| `COOKIE_ENCRYPTION_KEY` | Random, like the output of `openssl rand -hex 32`                 |
| `KB_GITHUB_TOKEN`       | Fine-grained token: only the notes repo, Contents and Pull requests read and write |

## Package vulnerabilities

Turn on Dependabot alerts for your copy of this repo (GitHub → Settings → Advanced
Security), since a copy doesn't inherit the setting. GitHub then emails you when a package
here has a known vulnerability. To fix one, run `npm audit fix`, then `npm run deploy`,
which stops if the update broke a check. Ask the owner before `npm audit fix --force`, since
it moves packages to versions that can break the server.

## The plugin

`plugin/` is a Claude plugin with one small skill, `personal-os`. The skill only makes
Claude reach for the knowledge base and load its rules, and holds none itself. The
server doesn't list, search, or serve the owner's own skills in `_skills/`.

- The plugin doesn't bundle the connector. The connector is added once in claude.ai
  under Customize → Connectors, which covers every device, Cowork, and Claude Code.
  Bundling it too would duplicate every tool and sign-in there.
- Don't also install the plugin in Claude Code itself (`claude plugin install`). A local
  install takes precedence over the one synced from claude.ai and never updates with it.
- Antigravity uses the same skill through a link, and the ChatGPT app through a copy that the
  Mac's sync refreshes (`../docs/AGENT-PLUGINS.md`), so word it for any assistant.
- The workspace repo is also a plugin marketplace (`../.claude-plugin/marketplace.json`),
  so the plugin updates from GitHub. It's added once in Customize → Plugins → Add
  marketplace, with the owner's copy of the repo.
- After changing what the plugin does (its skill or `plugin.json`), bump `version` in
  `plugin/.claude-plugin/plugin.json` and push.
- `src/tools.ts` imports the skill's `SKILL.md` to serve it as a resource, so a change to
  it needs a deploy too.

## Testing

`npm test` runs the unit tests in `test/` (Vitest), and `npm run deploy` runs them too. Add
a test with every fix. Beyond that, test in two steps.

- Search. `npm run search` runs `scripts/search-worker.ts` under `wrangler dev` with the
  real D1, Vectorize, and AI (a config built from `wrangler.jsonc` into `.wrangler/`), so
  the search code in this folder runs against the real index before it's deployed.
  `try "question"` shows what it returns. `report [days]` reads the search log and lists
  the likely misses (`src/searchlog.ts` says how each is judged). `check` runs the saved
  questions, each with the note it should find, and `npm run deploy` stops when one fails.
  Save one with `add "question" path/to/note.md` whenever a miss gets fixed, and drop one
  with `remove <id>`. They're kept in D1 (`search_checks`), not in a repo, because they're
  questions about the owner's life. If a deploy has to go out past a failing one, ask the
  owner, then set `SKIP_SEARCH_CHECK=1`. The worker has no sign-in, so never deploy it.
- Then live, after `npm run deploy`, through the connector. Use throwaway notes and undo
  each change with `undo_change`, newest first, so the notes end where they started. Test
  commits stay in the notes history, so keep live tests few.

A Claude session that was already connected keeps the tool descriptions it loaded before
a deploy. Its calls still reach the new code, and it sends a parameter its old schema
doesn't have as text, so a new number parameter accepts text too (`z.coerce.number()`). A new
tool can take a while to appear in it, so a missing one doesn't mean the deploy failed. ChatGPT
keeps its own copy of the tool list for ordinary chats, and its connector settings have a button
to refresh it.

## Limits

- Cloudflare caps the outside requests one run can make (50 on Workers Free). Past the
  cap, every request in that run fails. Indexing stops there and the next run carries
  on, without counting it against any file (`failureOutcome` in `src/search.ts`). Only a
  file that reaches the cap with a whole run to itself is counted.
- A move that rewrites links in many notes can hit the same cap. It fails as a whole,
  since the commit is only written at the end, so nothing is left half-moved.
- The index refresh after a write runs after the reply (`waitUntil`), so a big write
  can't turn into an error once it's committed. Keep it that way: after a write has gone
  through, nothing should be able to turn the result into an error.
- Claude Code saves a tool result over 50,000 characters to a file and shows Claude only
  the start of it. The ChatGPT Mac app cuts the middle out of one over about 49,000. So
  `get_started`, `get_context`, and `read_note` return a long result in parts of up to 47,000
  (`src/parts.ts`). The other tools return one result. `get_started` grows with
  `CONVENTIONS.md` and the `about/` notes.
- D1 bills by rows read, and Workers Free stops reads for the day at its limit. A query that
  can't use an index reads the whole table, so check a new query's `rows_read`, and replay
  only a sample of the search log. When D1 can't be read, `get_started` still works without
  the index. Anything new that reads D1 should do the same where it can.
- Files are capped at 20 MB (`MAX_FILE_BYTES` in `src/files.ts`). On Workers Free,
  requests get about 10 ms of CPU, so keep file bytes out of JavaScript: don't decode,
  loop over, or `JSON.stringify` them.
