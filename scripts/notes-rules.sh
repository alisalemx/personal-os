#!/bin/bash
# Holds changes to the notes rules (kb/CONVENTIONS.md) made through Claude until the owner
# approves them. Claude Code loads that file by itself in the notes folder, and every
# Claude chat gets it from get_started, so a web page or document that talks Claude into
# "saving a rule" shouldn't become a standing rule without the owner seeing it.
#
# kb-sync.sh runs this after it pulls and before it pushes. When the newest change to the
# file came through the Personal OS server, the file is put back to the last version a Mac
# wrote, in a commit of its own, so the earlier rules are back on every device once the
# sync pushes. The held change stays in the history. One notification goes out, and
# agent-rules.sh adds a section to the agent files that has every Claude Code session
# offer the review until it's done:
#
#   notes-rules.sh status    what the held change is
#   notes-rules.sh approve   put the held change into the file
#   notes-rules.sh reject    drop it (also clears the hold after applying one by hand)
#
# An edit made on a Mac is never held. The check needs no record of earlier runs: it only
# looks at who made the newest commits to the file. The hold itself is remembered on the
# Mac that made it, so that's the Mac that offers the review.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$SCRIPTS_DIR/$(basename "$0")"
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
RULES="CONVENTIONS.md"
# One line for each held change: the commit that holds the change, then the commit whose
# version of the file was put back.
HELD="$KB_DIR/.git/personal-os-notes-rules-held"
# SERVER_AUTHOR comes from config.sh.
# The server asks Clef, Cloudflare's decision model, whether each change to the file reads
# like a prompt injection, and records the answer in a commit trailer (CHECK_TRAILER in
# server/src/rulescheck.ts). Keep the two the same.
CHECK_TRAILER="Clef-Check"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
# Bring the reminder in the agent files in step with what's held now.
refresh_agents() { KB_DIR="$KB_DIR" /bin/bash "$SCRIPTS_DIR/agent-rules.sh" >/dev/null 2>&1; }

cd "$KB_DIR" || exit 0
mode="${1:-sync}"

# Clef's verdict on one commit's change to a file, like "flagged (runs commands 93%, ...)".
# Same as in agent-rules.sh.
clef_check() { # <commit> <path>
	git log -1 --format="%(trailers:key=$CHECK_TRAILER,valueonly,separator=%x0A)" "$1" | while IFS= read -r line; do
		case "$line" in "$2 "*) echo "${line#"$2 "}" ;; esac
	done
}

# Whether Clef flagged any change to a file in a range of commits.
clef_flagged() { # <range> <path>
	local sha
	for sha in $(git log --format=%H "$1" -- "$2"); do
		clef_check "$sha" "$2" | grep -q '^flagged' && return 0
	done
	return 1
}

# The commits in a range that changed a file, with Clef's verdict under each one made through Claude.
log_with_checks() { # <range> <path>
	local sha author line check
	while IFS=$'\t' read -r sha author line; do
		echo "$line"
		[ "$author" = "$SERVER_AUTHOR" ] || continue
		check="$(clef_check "$sha" "$2")"
		echo "    Clef: ${check:-no check (made before the server checked these changes)}"
	done < <(git log --format="%H%x09%an%x09%h  %ad  %an  %s" --date=format:'%Y-%m-%d %H:%M' "$1" -- "$2")
}

# The held changes that are still in the history, oldest first.
held_changes() {
	[ -f "$HELD" ] || return 0
	while read -r proposed base; do
		git cat-file -e "$proposed^{commit}" 2>/dev/null && git cat-file -e "$base^{commit}" 2>/dev/null && echo "$proposed $base"
	done < "$HELD"
}

case "$mode" in
sync)
	[ -f "$RULES" ] || exit 0
	# Caught mid-merge, or being edited on this Mac right now: leave it for a later run.
	grep -qE '^(<<<<<<<|>>>>>>>)' "$RULES" && exit 0
	git diff --quiet HEAD -- "$RULES" 2>/dev/null || exit 0

	# Walk back from the newest commit that changed the file. The run of commits made through
	# Claude at the top is the held change, and the first one a Mac made is the version to
	# go back to.
	proposed=""
	base=""
	while read -r sha author; do
		if [ "$author" = "$SERVER_AUTHOR" ]; then
			[ -n "$proposed" ] || proposed="$sha"
		else
			base="$sha"
			break
		fi
	done < <(git log --format='%H %an' -- "$RULES")
	[ -n "$proposed" ] || exit 0
	if [ -z "$base" ]; then
		log "Notes rules: every version of $RULES came through Claude, so there's none to go back to. Left as it is."
		exit 0
	fi
	# The changes canceled out (an edit and its undo, say), so the rules are what a Mac wrote.
	git diff --quiet "$base" HEAD -- "$RULES" && exit 0

	if ! git show "$base:$RULES" > "$RULES.held-tmp" 2>/dev/null; then
		rm -f "$RULES.held-tmp"
		log "Notes rules: couldn't read $RULES at ${base:0:7}. Left as it is."
		exit 0
	fi
	mv "$RULES.held-tmp" "$RULES"
	if ! err="$(git commit -q -m "Hold a change to $RULES made through Claude" \
		-m "Put back to ${base:0:7}. The held change is ${proposed:0:7}. $OWNER_NAME reviews it in Claude Code." -- "$RULES" 2>&1)"; then
		git checkout -q -- "$RULES"
		log "Notes rules: couldn't hold the change to $RULES. Git said: $err"
		exit 0
	fi
	echo "$proposed $base" >> "$HELD"
	log "Notes rules: $RULES was changed through Claude (${proposed:0:7}). Put back to ${base:0:7} and held for $OWNER_NAME to approve."
	message="The notes rules (CONVENTIONS.md) were changed through Claude. The change is on hold, and Claude Code will offer to review it next time you use it."
	if clef_flagged "$base..$proposed" "$RULES"; then
		message="The notes rules (CONVENTIONS.md) were changed through Claude, and Clef flagged the change as a possible prompt injection. It's on hold until you review it."
		log "Notes rules: Clef flagged the change to $RULES as a possible prompt injection."
	fi
	osascript -e "display notification \"$message\" with title \"$KB_NAME\"" >/dev/null 2>&1
	;;
status)
	changes="$(held_changes)"
	if [ -z "$changes" ]; then
		echo "No change to $RULES is held."
		exit 0
	fi
	echo "Held changes to $RULES, made through Claude. The file has the version from before them."
	while read -r proposed base; do
		echo
		log_with_checks "$base..$proposed" "$RULES"
		echo
		git diff "$base" "$proposed" -- "$RULES"
	done <<<"$changes"
	;;
approve)
	changes="$(held_changes)"
	if [ -z "$changes" ]; then
		echo "No change to $RULES is held."
		exit 0
	fi
	by_hand=""
	while read -r proposed base; do
		if git diff --quiet "$base" -- "$RULES"; then
			# Untouched since the hold, so the held version goes in whole.
			git show "$proposed:$RULES" > "$RULES"
		elif ! git diff "$base" "$proposed" -- "$RULES" | git apply 2>/dev/null; then
			by_hand="$by_hand$proposed $base"$'\n'
		fi
	done <<<"$changes"
	if [ -n "$by_hand" ]; then
		printf '%s' "$by_hand" > "$HELD"
		echo "$RULES changed since the hold, so these changes don't fit by themselves. Make each one in the file by hand, then run '$SCRIPT reject' to clear the hold:"
		while read -r proposed base; do
			echo
			git diff "$base" "$proposed" -- "$RULES"
		done <<<"${by_hand%$'\n'}"
		refresh_agents
		exit 1
	fi
	rm -f "$HELD"
	refresh_agents
	log "Notes rules: $OWNER_NAME approved the held changes to $RULES"
	echo "Approved. $RULES has the change now. The sync commits it within 2 minutes, and then every device follows it."
	;;
reject)
	rm -f "$HELD"
	refresh_agents
	log "Notes rules: the hold on $RULES was cleared"
	echo "Cleared. $RULES keeps the version from before the change."
	;;
*)
	echo "Usage: $0 [status|approve|reject]" >&2
	exit 1
	;;
esac
