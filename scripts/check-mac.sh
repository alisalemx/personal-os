#!/bin/bash
# Checks that Personal OS's setup on this Mac is intact, and changes nothing:
#
#   scripts/check-mac.sh
#
# One line per part, "ok" or "PROBLEM" with what to do. It exits 1 when anything is wrong.
# Run it from the main folder, not a worktree, since the paths it looks for are this Mac's.

set -u
. "$(cd "$(dirname "$0")" && pwd)/config.sh"
SCRIPTS="$WORKSPACE/scripts"
KB="$WORKSPACE/kb"
problems=0
ok() { echo "ok       $1"; }
problem() { echo "PROBLEM  $1"; problems=$((problems + 1)); }

[ -d "$KB/.git" ] || { problem "There's no kb/ folder here. Run this from the main folder."; exit 1; }

if launchctl print "gui/$(id -u)/$SYNC_LABEL" >/dev/null 2>&1; then
	ok "The sync job is installed"
else
	problem "The sync job isn't running. Run setup.sh."
fi

# git writes FETCH_HEAD on every fetch, and the job fetches every 2 minutes.
if [ -n "$(find "$KB/.git/FETCH_HEAD" -mmin -10 2>/dev/null)" ]; then
	ok "The notes were fetched in the last 10 minutes"
else
	problem "The notes haven't been fetched for 10 minutes. Read the end of ~/Library/Logs/personal-os-sync.log."
fi
if [ -f "$KB/.git/personal-os-sync-failing" ] || [ -f "$KB/.git/personal-os-sync-notified" ]; then
	problem "The sync is stuck. Read the end of ~/Library/Logs/personal-os-sync.log."
else
	ok "The sync isn't stuck"
fi

# Whether this folder is current only matters when the sync is the one keeping it current.
if [ "$AUTO_UPDATE" = "yes" ]; then
	behind="$(git -C "$WORKSPACE" rev-list --count HEAD..origin/main 2>/dev/null)"
	if [ "$(git -C "$WORKSPACE" branch --show-current)" != main ]; then
		problem "This folder isn't on main, so the sync leaves it alone"
	elif [ "${behind:-0}" -gt 0 ]; then
		problem "This folder is $behind commits behind GitHub"
	else
		ok "This folder is on main and up to date"
	fi
fi

# The two have to match, or a change made through Claude isn't recognized and isn't held.
setting() { perl -ne 'if (/^\s*"'"$1"'":\s*"((?:[^"\\]|\\.)*)"/) { $v = $1; $v =~ s/\\(.)/$1/g; print $v; exit }' "$WORKSPACE/server/wrangler.jsonc"; }
if [ "$(setting KB_NAME)" = "$KB_NAME" ] && [ "$(setting KB_REPO)" = "$KB_REPO" ]; then
	ok "The server's settings match this Mac's"
else
	problem "KB_NAME or KB_REPO differs between personal-os.config and server/wrangler.jsonc. Make them the same, then deploy if the server's changed."
fi

if [ "$PROJECT_NOTES" = "no" ]; then
	ok "Project notes in Claude Code are off"
elif /bin/bash "$SCRIPTS/claude-hooks.sh" check; then
	ok "Claude Code has the project note hook"
else
	problem "Claude Code's settings have no project note hook. Run scripts/claude-hooks.sh."
fi

if [ "$COPY_INSTRUCTIONS" = "no" ]; then
	ok "Copying the instructions note is off"
else
	case "$(/bin/bash "$SCRIPTS/agent-rules.sh" status)" in
	*"already match"*) ok "The agent files match the Preferences note" ;;
	*"has no ## sections"*) ok "The Preferences note isn't written yet, so nothing is copied" ;;
	*) problem "The agent files differ from the Preferences note. Use the check-approvals skill." ;;
	esac
fi

missing=""
for skill in "$KB"/_skills/*/; do
	[ -f "$skill/SKILL.md" ] || continue
	link="$HOME/.claude/skills/$(basename "$skill")"
	[ "$(cd "$link" 2>/dev/null && pwd -P)" = "$(cd "$skill" && pwd -P)" ] || missing="$missing $(basename "$skill")"
done
if [ -z "$missing" ]; then ok "Every skill is linked into Claude Code"; else problem "Not linked into Claude Code:$missing"; fi

# Antigravity and ChatGPT are optional, so they're only checked where they've been set up.
if [ -d "$HOME/.gemini/config/plugins/personal-os" ]; then
	if grep -qF "$SCRIPTS/antigravity-context.sh" "$HOME/.gemini/config/hooks.json" 2>/dev/null; then
		ok "Antigravity has the session hook"
	else
		problem "Antigravity has no session hook. Run scripts/antigravity-setup.sh."
	fi
fi
if [ -d "$HOME/.codex/plugins/personal-os" ]; then
	if grep -qF "$SCRIPTS/session-context.sh" "$HOME/.codex/plugins/personal-os/hooks/hooks.json" 2>/dev/null; then
		ok "The ChatGPT app's plugin has the session hook"
	else
		problem "The ChatGPT app's plugin has no session hook. Run scripts/chatgpt-setup.sh."
	fi
fi

if command -v node >/dev/null 2>&1; then
	if node "$WORKSPACE/server/scripts/check-packages.mjs" >/dev/null 2>&1; then
		ok "The server's packages match its lock file"
	else
		problem "The server's packages are behind its lock file. Run npm install in server/."
	fi
fi

[ "$problems" -eq 0 ] && echo "Everything's in place." || echo "$problems to fix."
[ "$problems" -eq 0 ]
