# The sync job and the session hooks

How the scripts in this folder work. Read this before changing one of them or
`setup.sh`. The rules for working in the workspace are in the `AGENTS.md` one folder up.
Paths below are from the workspace folder, and script names are in this one.

launchd runs `kb-sync.sh` every 2 minutes on every Mac
(`~/Library/LaunchAgents/com.personal-os.sync.plist`, written by `setup.sh`). One run does
these things in order: it updates this repo when `AUTO_UPDATE` is on, syncs the notes
(and notices pull requests for the notes rules), copies the owner's global AI
instructions, links the owner's skills, refreshes the skill in ChatGPT's plugin, and checks
that the project note hook is still there. The log is
`~/Library/Logs/personal-os-sync.log`.

## Settings (`config.sh`)

Every script reads `config.sh` first. It loads `personal-os.config` from the top of the
workspace, which `setup.sh` writes the first time it runs and git ignores, and fills in a
fallback for anything the file leaves out. The settings are the owner's name and the
knowledge base's name (which go into every notification and every message Claude reads),
the notes repo, `AUTO_UPDATE`, `COPY_INSTRUCTIONS`, `PROJECT_NOTES`, and the launchd job's name.
A setting that's missing keeps the behavior from before it existed. `docs/CUSTOMIZING.md`
describes each one for the owner, so update it with a new one. `config.sh` also has `say`, which
every script uses for a notification, and `public_url`, the server's address. `SERVER_AUTHOR`, the commit
author the scripts use to tell changes made through Claude apart, is built from the
knowledge base's name, the same way the server builds it in `server/src/github.ts`. The
two only match while `KB_NAME` here and in `server/wrangler.jsonc` are the same.

launchd starts no new run while one is still going, so nothing in a run may wait forever.
Each call to GitHub and the run as a whole have a time limit (see "Time limits" below).

## Updating this repo (`workspace-update.sh`)

With `AUTO_UPDATE=yes`, each run starts by pulling this repo's own changes from GitHub, so
a fix pushed from one Mac reaches the others within 2 minutes. When it pulls something,
the sync restarts once with the new scripts. It only fast-forwards `main`, and leaves the
repo alone while it's on another branch, has uncommitted changes, or has commits GitHub
doesn't have. Uncommitted changes that keep it behind for over an hour send one
notification (`held_back`), since nobody reads the log's line about each skip. It doesn't re-run `setup.sh`, so a change to the launchd job still needs
`setup.sh` run once on each Mac.

`server/` is part of this repo, so the same pull keeps it current, and a deploy never
runs from a folder that's behind GitHub. The job can't run `npm install` (launchd gives
it no Node), so the log says when a pull changed `server/package-lock.json`, and
the deploy stops when the installed packages are behind it (`server/AGENTS.md`).

It's off by default. Whatever it pulls runs on the Mac every 2 minutes, so it should only
pull from a repo the owner controls.

## Syncing the notes (`kb-sync.sh`)

It commits local edits as "Sync from Mac", rebases onto changes made through Claude or
on another Mac, and pushes.

When the sync can't finish, it stops and shows a macOS notification, at most one every
30 minutes while it stays stuck (`notify`):

- **The same lines changed in both places.** The rebase is aborted and the local commit
  is kept. `kb/AGENTS.md` explains how Claude Code should resolve it.
- **A rebase, merge, revert, or cherry-pick was left unfinished in `kb/`.** The sync
  waits for it to be finished by hand. A revert that stopped on a conflict leaves
  conflict markers in the notes, and a sync would push them.
- **A file in `kb/` has an unresolved conflict and nothing is left open.** An edit saved
  during a sync is set aside for the rebase and put back after it. If it clashes with a
  change that just arrived, git leaves conflict markers in the note and the edit in its
  stash. A sync would push those markers, so it waits while any file is unmerged, with
  the unfinished merge notification. `kb/AGENTS.md` says how Claude Code finishes it.
- **GitHub refuses the sign-in.** The notification says to run `gh auth login`.
- **Any other failure that lasts 10 minutes,** like GitHub refusing a push, or a fetch
  or push that keeps being stopped at its time limit, since it means Mac edits aren't
  reaching Claude. Being offline is quiet.
- **A run that was stopped at the run limit** (see "Time limits" below).

Two more send a notification without stopping the sync (`say`, which is never held back):

- **A file over 50 MB** is left out of the commit, since GitHub refuses files over
  100 MB and one would stop every push after it (Personal OS keeps files up to 20 MB). It
  notifies once per file, checking each staged file by itself, whatever its path.
- **A change to a guide made through Claude.** A change to `CONVENTIONS.md` waits in
  a pull request instead (see below). The skills in `_skills/` are watched the same way, and so is any
  file named like an instructions file, in any folder, like `AGENTS.md` or a note called
  `claude.md` (`INSTRUCTION_FILES`, the same names as `INSTRUCTION_NAMES` in
  `server/src/notes.ts`). The server refuses to change those, so a notification that
  names one means that check has broken. One made on a Mac sends nothing.

Before committing, `archive-banners.sh` adds an "Archived" banner to any note under
`kb/archive/` that doesn't have one, and takes it off any note that was moved back out.
That way a note archived by hand in Obsidian is marked the same way as one archived
through Claude, and AI assistants treat it as history. The wording matches the server's
(`ARCHIVE_NOTICE` in `server/src/notes.ts`).

## Time limits (`limit.sh`)

`limit.sh <seconds> <command>` runs a command and stops it when the time is up, along
with every process it started. It asks first (TERM), ends whatever is left 5 seconds
later (KILL), and exits with status 124. The sync uses it at two levels:

- **Each call to GitHub gets 5 minutes** (`NET_LIMIT`): the fetch in
  `workspace-update.sh`, the fetch and the push in `kb-sync.sh`, and the list of review
  branches in `reviews.sh`. A stopped fetch of
  this repo is logged and skipped, and the run carries on to the notes. A stopped fetch or push of the notes is logged and counts as a failure, so the
  10-minute notification above covers it. A stopped list of review branches is skipped, and
  the last list stands.
- **A whole run gets 30 minutes** (`RUN_LIMIT`), which is longer than its four calls to
  GitHub can take together. `kb-sync.sh` starts by running itself again under `limit.sh`
  (`PERSONAL_OS_GUARDED` marks the inner copy). When that copy is stopped, the log gets the
  list of what was still running, and a notification says a sync ran for 30 minutes
  without finishing (`notify`, so at most one every 30 minutes, with `osascript` under a
  30-second limit of its own). A copy stopped after the update step still copies the AI
  instructions and links the skills on its way out. launchd starts the next run as usual.

Both limits count only the time the Mac is awake: `limit.sh` counts turns of a loop, 5 a
second. Stopping git part-way loses nothing. A stopped fetch changes nothing, and a
stopped push either arrived or didn't, which the next fetch shows. If a stopped run
leaves a rebase open, the next run waits and sends the "unfinished merge" notification.

## Watching pull requests for the notes rules (`reviews.sh`)

`kb/CONVENTIONS.md` holds the rules for the notes. Claude Code loads it by itself in the
notes folder, and every Claude chat gets it from `get_started`. An edit made on a Mac takes
effect at once. An edit made through Claude never reaches `main`: the server puts it on a
branch named `review/...` with a pull request, and it takes effect when the owner merges it.

The script runs in every sync, after the fetch. It does two things:

- **It finds open reviews.** `git ls-remote` lists the `review/*` branches, and the list goes
  in `kb/.git/personal-os-reviews`. Each new branch sends one notification, with stronger
  wording for `review/flagged-...`, which is how the server names a change that Clef flagged.
  While the list isn't empty, `agent-rules.sh` adds a section to the agent files that has
  every session offer the review with the `check-approvals` skill, which merges or closes
  the pull request and deletes the branch. The next sync clears the list and the section.
- **It checks `main`.** The server's token can still write to `main`, so the server's own code
  is the only thing keeping it out. If a commit the server committed ever changes
  `CONVENTIONS.md` there, the sync sends a notification and logs the commit. It reads only
  main's own line of commits (`--first-parent`), since a merged pull request arrives as
  GitHub's merge or squash commit even when the commit inside it is the server's, and it goes
  by the committer's name, not the author's.

A new note type or a new status added through Claude writes a line in `CONVENTIONS.md` too,
so that line waits in a pull request. The folder and its template work straight away. A Mac
that was holding a change the way older versions did drops that record and says so. The
prefix and `flagged-` have to match the server's (`server/AGENTS.md`, under "Matched by the
Mac scripts").

## Copying the global AI instructions (`agent-rules.sh`)

The owner's instructions for every AI assistant live in one note, `kb/about/preferences.md`.
At the end of every sync, the script copies it (from the first `##` heading down) into
`~/.claude/CLAUDE.md` for Claude Code, and into `~/.codex/AGENTS.md`,
`~/.config/opencode/AGENTS.md`, and `~/.gemini/AGENTS.md` when Codex, OpenCode, or
Antigravity (`has_antigravity` in `config.sh`) is installed. The files get overwritten, so
edit the note, never the files. OpenCode falls back to `~/.claude/CLAUDE.md` only while it
has no `AGENTS.md` of its own, so it gets its own copy. Every Mac also gets a shared copy at
`~/.agents/AGENTS.md`. No agent reads it by itself, so point an agent at it when setting
one up.
The copy is skipped while the note is missing or has merge conflict markers, and always with
`COPY_INSTRUCTIONS=no`, which leaves the agents' files to the owner. The reminder to review a
pull request for the notes rules goes in those same files, so it's off then too, and only the
notification is left.

An edit made on the Mac reaches every file within 2 minutes. An edit made through
Claude (from a phone, say) is held instead, until the owner approves it in Claude Code
(`agent-rules.sh status`, `approve`, or `reject`). While it's held, one notification goes
out and the files keep the approved version plus a section that has every Claude Code
session offer the review, with the steps, until it's done. The held text itself never
goes into the files. Those files steer agents that can run commands on the Mac, so a
web page or document that talks Claude into "saving a preference" mustn't become a
standing instruction without the owner seeing it.

The hold is remembered on the Mac that made it, so each Mac holds and approves by itself.
Any commit author but the server's counts as a Mac edit, so a change made on github.com
takes effect at once.

The server asks Clef, Cloudflare's decision model, whether each change to the note
reads like a prompt injection, and puts the answer in a `Clef-Check` commit trailer. A
flagged change gets stronger notification and reminder wording, and `status` shows each
verdict. The change is held either way. The commit author and the trailer have to match
the server's (`server/AGENTS.md`, under "Matched by the Mac scripts").

## Linking the skills (`link-skills.sh`)

The owner's own skills live in the notes, one folder each under `kb/_skills/` with a `SKILL.md`.
At the end of every sync, the script links each one into `~/.agents/skills/` (which
other agents, like Codex, read), `~/.claude/skills/`, and, on a Mac with Antigravity,
`~/.gemini/config/skills/`, since Antigravity doesn't read `~/.agents/skills/`. So the
folder in the notes is the skill every agent runs. An edit is live on that Mac straight
away and on the others once the notes sync. A new skill only needs its folder, and the
next sync links it. `kb/AGENTS.md` has the rules for writing one.

A name that one of those folders already uses for something else is left alone there and
logged once. A link that already leads to the same skill counts as linked. A link to a skill that was renamed or removed is taken away. Nothing else
in those folders is touched, and skills installed any other way stay where they are.

## The project note hook (`project-context.sh`)

A Claude Code SessionStart hook that shows a session the project note whose `links` field
holds the repo's GitHub URL. It looks in every folder of live notes, whatever they're called, so
it doesn't depend on `work/`. The link lives in the notes, so a public repo never names the knowledge base. Its header says what it
prints and how to test it. `setup.sh` adds it to `~/.claude/settings.json` through
`claude-hooks.sh`. The sync never adds it, since a background job that writes hooks into
Claude Code's settings could make Claude Code run anything.

`hook-watch.sh` runs at the end of every sync and notices when the hook has gone from the
settings, since sessions would otherwise start without the note and nothing would say so. It
sends one notification and logs the time, and never writes the settings itself. `check-mac.sh`
reports it too. `PROJECT_NOTES=no` turns the hook off, and `claude-hooks.sh remove` takes it
out.

## Antigravity and ChatGPT

Both are opt-in. `docs/AGENT-PLUGINS.md` covers their setup scripts, the shared session hook,
and the skill copy that `chatgpt-skill.sh` refreshes in every sync.

## Checking a Mac (`check-mac.sh`)

It prints one line per part, "ok" or "PROBLEM" with what to do, and changes nothing. Run it from
the main folder, not a worktree, since it looks for the main folder's paths. It also compares
`KB_NAME` and `KB_REPO` with `server/wrangler.jsonc`, because the hold on changes made through
Claude depends on the names matching. Parts the owner turned off count as ok, and Antigravity
and ChatGPT are only checked where they're set up.

## What the scripts remember

They keep their state in `kb/.git/`, where the notes sync never commits it:

| File                   | Holds                                                |
| ---------------------- | ---------------------------------------------------- |
| `personal-os-sync-notified` | When the last notification about a stuck sync went out |
| `personal-os-sync-failing`  | When syncing started failing                         |
| `personal-os-sync-too-big`  | The files over 50 MB that were already reported      |
| `personal-os-rules-applied` | The commit whose instructions the agent files hold   |
| `personal-os-rules-held`    | The commit that's held for the owner's review              |
| `personal-os-reviews` | The `review/` branches on GitHub at the last sync |
| `personal-os-update-held` | When this folder fell behind with uncommitted changes, and whether that was reported |
| `personal-os-skills-taken`  | The skill names already taken in `~/.claude/skills/` |
| `personal-os-agents-skills-taken` | The same for `~/.agents/skills/` |
| `personal-os-gemini-skills-taken` | The same for `~/.gemini/config/skills/` |
| `personal-os-hook` | Whether the project note hook was there at the last sync |

## Testing a change

Test before pushing. With `AUTO_UPDATE` on, `main` here runs on every Mac within 2 minutes.

- This Mac's launchd job runs the scripts in this folder as they are on disk. An edit
  made here is live within 2 minutes, committed or not, so work in a git worktree until
  it's tested.
- Check the syntax with `bash -n`.
- Run `scripts/test-sync.sh`. It takes about 15 seconds and runs the whole sync on throwaway
  copies, with its own notes repo, "GitHub", home folder, and stand-in for `osascript`, so it
  touches no real files and shows no notifications. Give it a word to run only the tests with
  that word in their name. Add a test there with every fix, and see it fail without the fix.
- `PERSONAL_OS_CONFIG` points the scripts at a scratch settings file, and `KB_DIR` at a scratch
  copy of the notes. `PERSONAL_OS_NET_LIMIT`, `PERSONAL_OS_RUN_LIMIT` (seconds), and
  `PERSONAL_OS_HELD_MINUTES` set the limits. `PERSONAL_OS_UPDATED=1` skips the pull of this repo.
- The tests don't cover `workspace-update.sh`. To reach it, run from a scratch clone on `main`
  with a `kb/` clone inside it and `AUTO_UPDATE=yes`.
- They don't cover `setup.sh` either. Run it from a scratch copy of this folder with `HOME` at a
  scratch folder, stand-ins for `gh`, `launchctl`, and `claude` first on `PATH`, and a
  `url.<folder>.insteadOf` line in the scratch `.gitconfig` that points GitHub at local bare
  repos.

## Safety reasons worth keeping

- **Skills have no approval hold, and the server can't touch them.** The global
  instructions have a hold because Claude can edit that note from any device. The server
  can't change anything under `kb/_skills/`, and `undo_change` refuses a commit that
  touched a skill. The sync still sends a notification if a change to a skill ever
  arrives through Claude, since that would mean the server's check has broken.
- **The notes are their own repo.** The sync commits everything in `kb/`, and the
  server's GitHub token can be limited to one repo but not to one folder, so notes and
  code can't share a repo. Every Claude plugin install copies this whole repo, which is
  why it must never hold notes.
- **A change to the notes rules waits in a pull request.** Claude Code reads
  `CONVENTIONS.md` straight from the notes folder and every chat gets it from the server, so
  there's no copy to hold back. Keeping the change off `main` keeps the approved rules on
  every device at once, and every Mac sees the same reviews. Don't put the file back on a
  Mac instead: the change would be live in every chat until a Mac woke up.
- **A change through Claude to the instructions waits on the Mac.** Those files steer agents
  that can run commands there. Holding the copies, instead of blocking the edit in the
  server, lets the owner save a preference from a phone and have every chat follow it.
- **The sync finds reviews with git, not `gh`.** `gh` is one more sign-in to break in a
  background job, and the branch names carry what the notification needs.
- **The sync only links the owner's own skills.** Skills someone installed for one agent
  may not be meant for another.
- **The self-update is off by default.** Whatever it pulls runs on the Mac every 2
  minutes, so it's only safe when `origin` is a repo the owner controls.
- **The first copy of the instructions keeps what was there.** `agent-rules.sh` replaces
  the agents' own instruction files, so the first time it finds one it didn't write, it keeps it beside the new one, ending in `.before-personal-os`.
