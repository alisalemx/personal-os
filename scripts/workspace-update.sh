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
# The fetch runs under a time limit (limit.sh), since a connection that dropped without
# either side noticing would otherwise wait forever and hold up every sync after it.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
BRANCH="main"
export GIT_TERMINAL_PROMPT=0
# How long one call to GitHub may take, in seconds. kb-sync.sh passes its own limit down.
NET_LIMIT="${PERSONAL_OS_NET_LIMIT:-300}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ "$AUTO_UPDATE" = "yes" ] || exit 0

# The update can replace this file. Bash reads a group in braces whole before running it,
# so the rest still runs as it was written.
{
	dir="$WORKSPACE"
	[ "$(git -C "$dir" symbolic-ref -q --short HEAD)" = "$BRANCH" ] || exit 0
	/bin/bash "$WORKSPACE/scripts/limit.sh" "$NET_LIMIT" git -C "$dir" fetch -q origin "$BRANCH" 2>/dev/null
	status=$?
	if [ "$status" -eq 124 ]; then
		log "Workspace update skipped: the fetch from GitHub was still going after $NET_LIMIT seconds, so it was stopped."
	fi
	[ "$status" -eq 0 ] || exit 0
	git -C "$dir" merge-base --is-ancestor HEAD "origin/$BRANCH" || exit 0
	[ -n "$(git -C "$dir" rev-list "HEAD..origin/$BRANCH")" ] || exit 0

	if ! git -C "$dir" diff --quiet HEAD --; then
		log "Workspace update skipped: uncommitted changes in $dir."
		exit 0
	fi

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
