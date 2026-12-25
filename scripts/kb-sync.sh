#!/bin/bash
# Keeps the local knowledge base folder in sync with GitHub. launchd runs it every
# 2 minutes (setup.sh installs the job). When AUTO_UPDATE is on, it starts by pulling the
# workspace repo's own changes (workspace-update.sh), so these scripts and the server
# folder stay current on every Mac.
#
# Local edits are committed as "Sync from Mac", then rebased onto whatever changed
# elsewhere (Claude through the MCP server, another Mac), then pushed. If the same lines
# were changed in both places, the rebase is aborted (nothing is lost, the local commit
# stays) and a macOS notification asks for a hand. Offline runs exit quietly and retry
# next time. Any other failure that lasts 10 minutes (a push GitHub keeps refusing, say)
# sends a notification, since it means edits on this Mac aren't reaching Claude.
#
# Nothing here may wait forever, because launchd starts no new run while one is still going.
# Every call to GitHub is stopped after NET_LIMIT, and the run as a whole after RUN_LIMIT
# (limit.sh does both).

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
# kb/ sits next to this script's folder, wherever the workspace was cloned.
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
BRANCH="${KB_BRANCH:-main}"
NOTIFY_MARKER="$KB_DIR/.git/personal-os-sync-notified"
# When syncing started failing for a reason other than being offline.
FAIL_MARKER="$KB_DIR/.git/personal-os-sync-failing"
# The files over 50 MB left out last time, so the same file doesn't send a notification
# every 2 minutes.
TOO_BIG_MARKER="$KB_DIR/.git/personal-os-sync-too-big"
# Nobody is there to answer a sign-in prompt, so fail instead of waiting for one.
export GIT_TERMINAL_PROMPT=0
SIGN_IN_ERRORS="could not read Username|Authentication failed|Repository not found"
OFFLINE_ERRORS="Could not resolve host|Failed to connect|Couldn't connect to server|timed out|Network is unreachable"
# Claude Code, Codex, and Antigravity read a file with one of these names, in any capitals,
# as instructions for the folder it's in. The server refuses to write one (INSTRUCTION_NAMES
# in server/src/notes.ts). Keep the two lists the same.
INSTRUCTION_FILES="agents.md claude.md claude.local.md agents.override.md gemini.md"
# How long one call to GitHub may take, in seconds. A connection that dropped without either
# side noticing would otherwise wait forever. workspace-update.sh uses the same limit.
export PERSONAL_OS_NET_LIMIT="${PERSONAL_OS_NET_LIMIT:-300}"
NET_LIMIT="$PERSONAL_OS_NET_LIMIT"
# How long a whole run may take, in seconds. Longer than the four calls to GitHub a run can
# make, so a run that's only slow to reach GitHub ends by itself first.
RUN_LIMIT="${PERSONAL_OS_RUN_LIMIT:-1800}"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

# Runs a command and stops it after NET_LIMIT, with exit status 124.
with_limit() { /bin/bash "$SCRIPTS_DIR/limit.sh" "$NET_LIMIT" "$@"; }

# At most one notification every 30 minutes, so a stuck sync doesn't nag every 2 minutes.
# Only for a sync that stops right after. One that reaches the end clears the marker, so
# the next run would send the notification again.
notify() {
	if [ -f "$NOTIFY_MARKER" ] && [ -z "$(find "$NOTIFY_MARKER" -mmin +30 2>/dev/null)" ]; then return; fi
	touch "$NOTIFY_MARKER"
	say "$1" "$KB_NAME sync"
}

# say, from config.sh, sends a notification that isn't held back, for things that happen rarely.

# The sync itself runs as a copy of this script under RUN_LIMIT. If it's still going by then,
# it's stopped along with everything it started, and a notification goes out. The log gets
# the list of what was running. The next run starts fresh.
if [ -z "${PERSONAL_OS_GUARDED:-}" ]; then
	PERSONAL_OS_GUARDED=1 KB_DIR="$KB_DIR" /bin/bash "$SCRIPTS_DIR/limit.sh" "$RUN_LIMIT" /bin/bash "$SCRIPTS_DIR/kb-sync.sh"
	status=$?
	if [ "$status" -eq 124 ]; then
		log "The sync was still running after $RUN_LIMIT seconds, so it was stopped. The next one starts by itself."
		notify "A sync ran for $((RUN_LIMIT / 60)) minutes without finishing and was stopped. The next one starts by itself. If this comes back, ask Claude Code to check the $KB_NAME sync."
	fi
	exit "$status"
fi

# First bring the scripts themselves up to date, with the server folder. If that pulled new
# scripts, start over with the new copy of this script, once, so this run already uses the
# new version.
if [ -z "${PERSONAL_OS_UPDATED:-}" ] && [ "$AUTO_UPDATE" = "yes" ]; then
	before="$(git -C "$SCRIPTS_DIR" rev-parse -q HEAD)"
	/bin/bash "$SCRIPTS_DIR/workspace-update.sh"
	if [ "$(git -C "$SCRIPTS_DIR" rev-parse -q HEAD)" != "$before" ]; then
		PERSONAL_OS_UPDATED=1 KB_DIR="$KB_DIR" exec /bin/bash "$SCRIPTS_DIR/kb-sync.sh"
	fi
fi

# Whatever happens below, finish by copying the AI instructions note into the agent
# files, so an edit reaches them even while offline or stuck on a conflict. Then link the
# skills kept in the knowledge base into ~/.agents/skills/, Claude Code, and Antigravity, and
# refresh the copy of the Personal OS skill in ChatGPT's plugin. Last, notice when the project
# note hook has gone from Claude Code's settings.
trap 'KB_DIR="$KB_DIR" /bin/bash "'"$SCRIPTS_DIR"'/agent-rules.sh"; KB_DIR="$KB_DIR" /bin/bash "'"$SCRIPTS_DIR"'/link-skills.sh"; /bin/bash "'"$SCRIPTS_DIR"'/chatgpt-skill.sh"; KB_DIR="$KB_DIR" /bin/bash "'"$SCRIPTS_DIR"'/hook-watch.sh"' EXIT

# Log a failure, and notify once it has lasted 10 minutes (5 runs).
failing() {
	log "$1"
	[ -f "$FAIL_MARKER" ] || date +%s > "$FAIL_MARKER"
	local minutes=$(( ($(date +%s) - $(cat "$FAIL_MARKER")) / 60 ))
	if [ "$minutes" -ge 10 ]; then
		notify "The notes haven't synced with GitHub for $minutes minutes, so edits on this Mac aren't reaching Claude. Ask Claude Code to check the $KB_NAME sync."
	fi
}

cd "$KB_DIR" || { log "No folder at $KB_DIR"; exit 1; }

# A revert or cherry-pick that stopped on a conflict counts too. It leaves conflict markers in
# the notes, and a sync would commit and push them.
if [ -d .git/rebase-merge ] || [ -d .git/rebase-apply ] || [ -f .git/MERGE_HEAD ] \
	|| [ -f .git/REVERT_HEAD ] || [ -f .git/CHERRY_PICK_HEAD ] || [ -d .git/sequencer ]; then
	log "A rebase, merge, revert or cherry-pick is in progress. Waiting for it to be finished by hand."
	notify "Sync is paused: the knowledge base has an unfinished merge or undo. Ask Claude Code to finish it in $(basename "$WORKSPACE")/kb."
	exit 1
fi

# An edit saved while a sync runs is set aside for the rebase below and put back after it. If it
# clashes with a change that just arrived, git puts it back with conflict markers in the note and
# leaves nothing open, so the check above misses it and the next sync would push the markers.
# Git still lists the file as unmerged, and keeps the edit itself in its stash.
unmerged="$(git ls-files -u | cut -f2 | sort -u)"
if [ -n "$unmerged" ]; then
	log "A conflict was left unresolved. Waiting for it to be finished by hand:"$'\n'"$unmerged"
	notify "Sync is paused: the knowledge base has an unfinished merge or undo. Ask Claude Code to finish it in $(basename "$WORKSPACE")/kb."
	exit 1
fi

# Notes archived or restored by hand get the "Archived" banner added or taken off.
KB_DIR="$KB_DIR" /bin/bash "$(cd "$(dirname "$0")" && pwd)/archive-banners.sh"

git add -A
add_status=$?
# GitHub refuses files over 100 MB, which would stop every push after it. Personal OS keeps files
# up to 20 MB, so anything over 50 MB stays out of the commit until it's made smaller or moved.
# The sync carries on and finds the file again on every run, so it only gets a notification
# the first time.
# Each staged file is checked by itself. Passing the names through xargs -I gave up on any path
# over 255 bytes, skipping that file and every one after it, and a name starting with a dash was
# read as an option.
too_big=""
while IFS= read -r -d '' f; do
	[ -n "$(find "./$f" -maxdepth 0 -type f -size +50M 2>/dev/null)" ] && too_big="$too_big$f"$'\n'
done < <(git diff --cached --name-only --diff-filter=AM -z)
too_big="${too_big%$'\n'}"
if [ -n "$too_big" ]; then
	while IFS= read -r f; do
		git reset -q -- "$f"
		grep -qxF -- "$f" "$TOO_BIG_MARKER" 2>/dev/null && continue
		log "Left out a file over 50 MB: $f"
		say "A file in the knowledge base is over 50 MB, so it isn't synced: $f" "$KB_NAME sync"
	done <<<"$too_big"
	printf '%s\n' "$too_big" > "$TOO_BIG_MARKER"
elif [ "$add_status" -eq 0 ]; then
	# The list is kept when git add failed, since that run couldn't tell whether the files
	# are gone.
	rm -f "$TOO_BIG_MARKER"
fi
if ! git diff --cached --quiet; then
	changed="$(git diff --cached --name-status | head -30)"
	git commit -q -m "Sync from Mac" -m "$changed" && log "Committed local changes:"$'\n'"$changed"
fi

before_fetch="$(git rev-parse -q --verify "origin/$BRANCH")"
err="$(with_limit git fetch -q origin "$BRANCH" 2>&1)"
status=$?
if [ "$status" -eq 124 ]; then
	failing "The fetch from GitHub was still going after $NET_LIMIT seconds, so it was stopped. Will retry."
	exit 1
fi
if [ "$status" -ne 0 ]; then
	if echo "$err" | grep -qE "$SIGN_IN_ERRORS"; then
		log "GitHub refused the sign-in: $err"
		notify "Sync can't sign in to GitHub. Run gh auth login in Terminal."
		exit 1
	fi
	if echo "$err" | grep -qE "$OFFLINE_ERRORS"; then
		log "Couldn't reach GitHub (offline?). Will retry."
		exit 0
	fi
	failing "Fetching from GitHub failed. Will retry. Git said: $err"
	exit 1
fi

# The guides Claude follows here can be edited through Claude from any device. Say so when
# that happens, so a change the owner didn't ask for doesn't go unnoticed. A change to
# CONVENTIONS.md made that way waits in a pull request instead (reviews.sh, below).
# The server refuses to change a skill (_skills/) or a file named like an instructions file
# (AGENTS.md here, or a note called claude.md in any folder), even by undoing a Mac change.
# They're watched anyway, since Claude Code on the Mac follows them with no approval step: if
# that check ever breaks, the owner hears about it here.
if [ -n "$before_fetch" ]; then
	watched=(_guides _skills)
	for name in $INSTRUCTION_FILES; do watched+=(":(glob,icase)**/$name"); done
	rules_changed="$(git log --format='@@%an' --name-only "$before_fetch..origin/$BRANCH" -- "${watched[@]}" \
		| awk -v who="$SERVER_AUTHOR" '/^@@/ { mine = (substr($0, 3) == who); next } NF && mine' | sort -u)"
	if [ -n "$rules_changed" ]; then
		log "Files Claude follows were changed through Claude:"$'\n'"$rules_changed"
		say "Claude follows these files, and they were changed through Claude: $(echo "$rules_changed" | tr '\n' ',' | sed 's/,$//; s/,/, /g'). If you didn't ask for that, ask Claude to undo it." "$KB_NAME sync"
	fi
fi

# A change to the notes rules made through Claude waits in a pull request on GitHub. This
# notices new ones, and checks that none reached main without one.
KB_DIR="$KB_DIR" KB_BRANCH="$BRANCH" /bin/bash "$SCRIPTS_DIR/reviews.sh" "$before_fetch"

# Only rebase when something new arrived. Edits saved while this runs (Obsidian autosaves)
# leave the folder changed, and --autostash sets them aside so they don't stop the rebase;
# they're committed on the next run.
if ! git merge-base --is-ancestor "origin/$BRANCH" HEAD && ! err="$(git rebase -q --autostash "origin/$BRANCH" 2>&1)"; then
	git rebase --abort >/dev/null 2>&1
	log "Conflict between local edits and changes from Claude. Left for a human. Git said: $err"
	notify "A note was changed both on this Mac and through Claude. Ask Claude Code to sync $(basename "$WORKSPACE")/kb."
	exit 1
fi

if [ -n "$(git rev-list "origin/$BRANCH..HEAD" 2>/dev/null)" ]; then
	err="$(with_limit git push -q origin "$BRANCH" 2>&1)"
	status=$?
	if [ "$status" -eq 0 ]; then
		log "Pushed."
	elif [ "$status" -eq 124 ]; then
		failing "The push to GitHub was still going after $NET_LIMIT seconds, so it was stopped. Will retry."
		exit 1
	else
		failing "Push failed. Will retry. Git said: $err"
		exit 1
	fi
fi
rm -f "$NOTIFY_MARKER" "$FAIL_MARKER"
