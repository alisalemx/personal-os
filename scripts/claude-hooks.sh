#!/bin/bash
# Registers project-context.sh as a SessionStart hook in Claude Code's user settings on
# this Mac, so every session that starts in a repo linked from a Personal OS project note sees
# that note. The owner runs it once on each Mac, and setup.sh runs it on a new one. The sync
# doesn't, because a background job that adds hooks to Claude Code's settings could be
# used to make Claude Code run anything.
#
# - It only writes the settings file when the hook is missing or points at another path
#   (the workspace folder moved). Every other setting is kept as it is.
# - It recognizes its own entry by the command ending in /scripts/project-context.sh, and
#   never touches another hook.
# - A settings file that isn't valid JSON is left alone.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
SETTINGS="${CLAUDE_SETTINGS:-$HOME/.claude/settings.json}"
HOOK="$SCRIPTS_DIR/project-context.sh"
MATCHER="startup|clear|compact"
JQ=/usr/bin/jq

[ -x "$JQ" ] || { echo "! Needs $JQ, which comes with macOS 15 and later."; exit 1; }
mkdir -p "$(dirname "$SETTINGS")"
[ -s "$SETTINGS" ] || echo '{}' > "$SETTINGS"

if ! "$JQ" -e 'type == "object"' "$SETTINGS" >/dev/null 2>&1; then
	echo "! $SETTINGS isn't valid JSON, so the hook wasn't added. Fix the file and run this again."
	exit 1
fi

if "$JQ" -e --arg cmd "$HOOK" --arg m "$MATCHER" \
	'[.hooks.SessionStart[]? | select(.matcher == $m) | .hooks[]? | select(.type == "command" and .command == $cmd)] | length == 1' \
	"$SETTINGS" >/dev/null 2>&1; then
	echo "The project note hook is already set up in $SETTINGS."
	exit 0
fi

# Take out any older copy of this hook (another path or matcher), drop groups that leaves
# empty, and add the current one. It's written to a temporary file and copied back, so a
# settings file that's a link to somewhere else stays a link.
tmp="$SETTINGS.personal-os.tmp"
if "$JQ" --arg cmd "$HOOK" --arg m "$MATCHER" '
	def ours: .type == "command" and ((.command // "") | endswith("/scripts/project-context.sh"));
	.hooks = (.hooks // {})
	| .hooks.SessionStart = (
		[(.hooks.SessionStart // [])[] | .hooks = [(.hooks // [])[] | select(ours | not)] | select(.hooks | length > 0)]
		+ [{matcher: $m, hooks: [{type: "command", command: $cmd, args: [], timeout: 15}]}]
	)' "$SETTINGS" > "$tmp" && "$JQ" -e 'type == "object"' "$tmp" >/dev/null 2>&1 && cat "$tmp" > "$SETTINGS"; then
	rm -f "$tmp"
	echo "Added the project note hook to $SETTINGS. New Claude Code sessions will pick it up."
else
	rm -f "$tmp"
	echo "! Couldn't add the hook to $SETTINGS."
	exit 1
fi
