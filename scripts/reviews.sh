#!/bin/bash
# Watches the pull requests that hold changes to the notes rules (kb/CONVENTIONS.md).
#
# A change to that file made through Claude (the Personal OS server) never goes to the main
# branch. The server puts it on a branch named review/..., with a pull request, and it
# takes effect when the owner merges it. kb-sync.sh runs this after every fetch. It does two
# things:
#
# 1. It lists the review branches on GitHub and keeps the list in kb/.git/. Each new branch
#    sends one notification, and while the list isn't empty agent-rules.sh adds a section to
#    the agent files that has every Claude Code session offer the review. Both stop once
#    the branch is gone, which is what merging or closing the pull request does.
# 2. It checks that no commit the server made itself changed the file on main. The server's
#    token can still write there, so the server's code is the only thing stopping it. If
#    that ever breaks, the owner hears about it here.
#
# It asks git for the branch list, not gh for the pull requests, so the sync needs no
# second sign-in on each Mac. The branch names carry what the notification needs.
#
#   reviews.sh [<main before the fetch>]

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
KB_DIR="${KB_DIR:-$(cd "$(dirname "$0")/.." && pwd)/kb}"
BRANCH="${KB_BRANCH:-main}"
RULES="CONVENTIONS.md"
# The server names every review branch review/..., and review/flagged-... when Clef, its
# automatic check, flagged the change (REVIEW_PREFIX and FLAGGED in server/src/review.ts).
# Keep them the same.
REVIEW_PREFIX="review/"
FLAGGED="flagged-"
# The review branches GitHub had on the last run, one per line. agent-rules.sh reads it.
REVIEWS="$KB_DIR/.git/personal-os-reviews"
# Where the hold lived before pull requests: the changes notes-rules.sh had put back.
OLD_HELD="$KB_DIR/.git/personal-os-notes-rules-held"
# SERVER_AUTHOR comes from config.sh.
NET_LIMIT="${PERSONAL_OS_NET_LIMIT:-300}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
say() {
	/bin/bash "$SCRIPTS_DIR/limit.sh" 30 osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "$KB_NAME"' -e 'end run' "$1" >/dev/null 2>&1
}

cd "$KB_DIR" || exit 0

# A Mac that was holding a change the old way drops the record, since the file it was
# keeping the earlier version of now only changes through a pull request.
if [ -f "$OLD_HELD" ]; then
	if [ -s "$OLD_HELD" ]; then
		log "Reviews: dropped the old hold on $RULES ($(tr '\n' ' ' < "$OLD_HELD")). The held change is still in the history."
		say "A change to the notes rules was on hold on this Mac when holds moved to GitHub. It was dropped. Ask Claude Code to check the sync log if you still want it."
	fi
	rm -f "$OLD_HELD"
fi

# The check on main. Only main's own line of commits counts (--first-parent): a pull request the
# owner merges arrives as GitHub's merge or squash commit, even when the branch's commit inside it
# is the server's, and an edit made on a Mac is the owner's. So a commit to the file on that line
# that the server committed got there some other way.
before="${1:-}"
if [ -n "$before" ]; then
	direct="$(git log --first-parent --format='%h%x09%cn' "$before..origin/$BRANCH" -- "$RULES" 2>/dev/null | awk -F'\t' -v who="$SERVER_AUTHOR" '$2 == who { print $1 }' | tr '\n' ' ')"
	if [ -n "$direct" ]; then
		log "Reviews: $RULES was changed on $BRANCH through Claude without a pull request (${direct% }). That should never happen."
		say "The notes rules (CONVENTIONS.md) were changed through Claude without your approval. Ask Claude Code to check the sync log."
	fi
fi

# The branch list. When GitHub can't be reached, the last list stands.
out="$(/bin/bash "$SCRIPTS_DIR/limit.sh" "$NET_LIMIT" git ls-remote --heads origin "refs/heads/${REVIEW_PREFIX}*" 2>/dev/null)" || exit 0
now="$(printf '%s\n' "$out" | sed -n 's|^.*refs/heads/||p' | sort)"
known="$(cat "$REVIEWS" 2>/dev/null)"
[ "$now" = "$known" ] && exit 0

while IFS= read -r branch; do
	[ -n "$branch" ] || continue
	printf '%s\n' "$known" | grep -qxF -- "$branch" && continue
	case "$branch" in
	"$REVIEW_PREFIX$FLAGGED"*)
		log "Reviews: a change to the notes rules is waiting in a pull request ($branch). Clef flagged it as a possible prompt injection."
		say "A change to the notes rules (CONVENTIONS.md) is waiting in a pull request, and Clef flagged it as a possible prompt injection. Nothing changes until you merge it. Review it in Claude Code first."
		;;
	*)
		log "Reviews: a change to the notes rules is waiting in a pull request ($branch)."
		say "A change to the notes rules (CONVENTIONS.md) is waiting for you in a pull request on GitHub. Nothing changes until you merge it. Claude Code will offer to review it."
		;;
	esac
done <<<"$now"

if [ -n "$now" ]; then
	printf '%s\n' "$now" > "$REVIEWS"
else
	rm -f "$REVIEWS"
	log "Reviews: no pull request for the notes rules is open any more."
fi
