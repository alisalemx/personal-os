#!/bin/bash
# Brings this workspace repo (the sync scripts, the server, AGENTS.md, setup.sh) up to date
# with GitHub. kb-sync.sh runs it first on every sync, so a fix pushed from one Mac reaches
# every other Mac within 2 minutes instead of waiting for someone to pull by hand. The
# server folder is part of this repo, so a deploy from it is never behind GitHub either.
#
# Off unless AUTO_UPDATE=yes in personal-os.config. The sync job runs whatever this pulls,
# every 2 minutes, so it should only pull from a repo the owner controls (their own copy
# of Personal OS), never from someone else's.
#
# Only a clean fast-forward of main. It leaves the repo alone while it's on another branch,
# has uncommitted changes to tracked files (someone is working here), or has local commits
# GitHub doesn't have. Offline runs skip quietly. setup.sh isn't re-run, so a change to the
# launchd job itself still needs setup.sh run once on each Mac.
#
# A hold by uncommitted changes that lasts over an hour sends one notification. The log says
# so on every run, but nobody reads it, and a workspace left behind runs older scripts, and a
# deploy from it drops newer work.
#
# The fetch runs under a time limit (limit.sh), since a connection that dropped without
# either side noticing would otherwise wait forever and hold up every sync after it.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
BRANCH="main"
export GIT_TERMINAL_PROMPT=0
# How long one call to GitHub may take, in seconds. kb-sync.sh passes its own limit down.
NET_LIMIT="${PERSONAL_OS_NET_LIMIT:-300}"

# The notes sync keeps its state in kb/.git, where it's never committed.
STATE_DIR="$WORKSPACE/kb/.git"
# How long a repo can stay held back before the notification, in minutes.
HELD_MINUTES="${PERSONAL_OS_HELD_MINUTES:-60}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ "$AUTO_UPDATE" = "yes" ] || exit 0

# A notification, under a time limit so it can't hold up the sync.
say() {
	/bin/bash "$WORKSPACE/scripts/limit.sh" 30 osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "$KB_NAME sync"' -e 'end run' "$1" >/dev/null 2>&1
}

# The marker's first line is when the hold started, and "notified" is added once the
# notification has gone out, so there's one until the workspace catches up.
MARKER="$STATE_DIR/personal-os-update-held"
held_back() {
	local since
	[ -d "$STATE_DIR" ] || return 0
	[ -f "$MARKER" ] || date +%s > "$MARKER"
	grep -qx notified "$MARKER" && return 0
	since="$(head -n 1 "$MARKER")"
	[ $(( $(date +%s) - since )) -ge $(( HELD_MINUTES * 60 )) ] || return 0
	echo notified >> "$MARKER"
	log "Sent a notification: $1"
	say "$1"
}

# The update can replace this file. Bash reads a group in braces whole before running it,
# so the rest still runs as it was written.
{
	dir="$WORKSPACE"
	# Any other reason to leave the workspace alone ends a hold. Being offline doesn't, so a
	# hold still counts from when it started after a dropped connection.
	[ "$(git -C "$dir" symbolic-ref -q --short HEAD)" = "$BRANCH" ] || { rm -f "$MARKER"; exit 0; }
	/bin/bash "$WORKSPACE/scripts/limit.sh" "$NET_LIMIT" git -C "$dir" fetch -q origin "$BRANCH" 2>/dev/null
	status=$?
	if [ "$status" -eq 124 ]; then
		log "Workspace update skipped: the fetch from GitHub was still going after $NET_LIMIT seconds, so it was stopped."
	fi
	[ "$status" -eq 0 ] || exit 0
	git -C "$dir" merge-base --is-ancestor HEAD "origin/$BRANCH" || { rm -f "$MARKER"; exit 0; }
	[ -n "$(git -C "$dir" rev-list "HEAD..origin/$BRANCH")" ] || { rm -f "$MARKER"; exit 0; }

	if ! git -C "$dir" diff --quiet HEAD --; then
		log "Workspace update skipped: uncommitted changes in $dir."
		held_back "The $KB_NAME workspace folder has been behind GitHub for over an hour because of uncommitted changes. This Mac runs older sync scripts, and a deploy from it would drop newer work. Ask Claude Code to check the folder."
		exit 0
	fi
	rm -f "$MARKER"

	before="$(git -C "$dir" rev-parse HEAD)"
	if err="$(git -C "$dir" merge -q --ff-only "origin/$BRANCH" 2>&1)"; then
		log "Updated the workspace from GitHub:"$'\n'"$(git -C "$dir" log --format='  %h %s' "$before..HEAD")"
		# The sync job can't run npm, so say when the server's packages changed. A change to
		# package.json alone, like a new script, needs no install.
		if ! git -C "$dir" diff --quiet "$before" HEAD -- server/package-lock.json; then
			log "Server packages changed. Run npm install in $dir/server before the next deploy."
		fi
	else
		log "Workspace update failed. Git said: $err"
	fi
	exit 0
}
