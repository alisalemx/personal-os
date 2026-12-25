#!/bin/bash
# Notices when the project note hook disappears from Claude Code's settings. kb-sync.sh runs
# this at the end of every sync. Without the hook, sessions start with no project note
# and nothing says so.
#
# - It only reports. Claude Code's settings can make it run anything, so a background job
#   never writes them. claude-hooks.sh puts the hook back.
# - It sends one notification when a hook that was there is gone. The log line's time says
#   when that happened, to within one sync, which helps find what removed it.
# - A Mac that never had the hook stays quiet, and so does one with PROJECT_NOTES=no.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
KB_DIR="${KB_DIR:-$(cd "$SCRIPTS_DIR/.." && pwd)/kb}"
# "there" or "gone", from the last sync. No file means the hook has never been seen here.
STATE="$KB_DIR/.git/personal-os-hook"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[ -d "$KB_DIR/.git" ] || exit 0
[ -x /usr/bin/jq ] || exit 0
if [ "$PROJECT_NOTES" = "no" ]; then
	rm -f "$STATE"
	exit 0
fi
last="$(cat "$STATE" 2>/dev/null)"

if /bin/bash "$SCRIPTS_DIR/claude-hooks.sh" check; then
	[ "$last" = gone ] && log "The project note hook is back in Claude Code's settings."
	[ "$last" = there ] || echo there > "$STATE"
	exit 0
fi

[ "$last" = there ] || exit 0
# The settings file may have been caught half-written, so look again before saying anything.
sleep 2
/bin/bash "$SCRIPTS_DIR/claude-hooks.sh" check && exit 0
echo gone > "$STATE"
log "The project note hook is gone from Claude Code's settings. scripts/claude-hooks.sh puts it back."
say "Claude Code no longer shows your project notes when a session starts, because the $KB_NAME hook is gone from its settings. Ask Claude Code to put it back."
exit 0
