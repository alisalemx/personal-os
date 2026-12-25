#!/bin/bash
# The settings for this copy of Personal OS, read by every script. setup.sh asks for them the
# first time it runs and writes them to personal-os.config at the top of the workspace, which
# git ignores. Each value here is the fallback when the file doesn't set it.

WORKSPACE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# PERSONAL_OS_CONFIG points the tests at a scratch copy.
CONFIG="${PERSONAL_OS_CONFIG:-$WORKSPACE/personal-os.config}"
# shellcheck source=/dev/null
[ -f "$CONFIG" ] && . "$CONFIG"

# Who the notes belong to, and what Claude calls them (OWNER_NAME and KB_NAME in
# server/wrangler.jsonc).
OWNER_NAME="${OWNER_NAME:-the owner}"
KB_NAME="${KB_NAME:-Personal OS}"
# The private GitHub repo that holds the notes, like sam/sam-notes.
KB_REPO="${KB_REPO:-}"
# Whether the sync job also pulls this workspace repo from GitHub. Off unless it's set to yes:
# the job runs these scripts every 2 minutes, so only turn it on when origin is a repo you own.
AUTO_UPDATE="${AUTO_UPDATE:-no}"
# Whether the sync copies the owner's instructions note (about/preferences.md) into the files
# Claude Code and the other agents read, replacing what's there. Set it to no to keep writing
# those files by hand.
COPY_INSTRUCTIONS="${COPY_INSTRUCTIONS:-yes}"
# Whether Claude Code is shown the project note for the repo a session starts in. setup.sh adds
# the hook for it to Claude Code's settings unless this is no.
PROJECT_NOTES="${PROJECT_NOTES:-yes}"
# Commits made through the server carry this author (COMMIT_AUTHOR_NAME in
# server/wrangler.jsonc). The Mac tells changes made through Claude apart by it.
SERVER_AUTHOR="Claude ($KB_NAME)"
# Whether Antigravity is on this Mac. Its app, command line, and IDE each keep their own folder
# (~/.gemini/antigravity, antigravity-cli, antigravity-ide).
has_antigravity() { ls -d "${1:-$HOME/.gemini}"/antigravity* >/dev/null 2>&1; }
# The launchd job's name, and its log.
SYNC_LABEL="${SYNC_LABEL:-com.personal-os.sync}"
SYNC_LOG="$HOME/Library/Logs/personal-os-sync.log"

# A macOS notification: say <message> [<title>]. It runs under a time limit, so it can't hold up
# the sync. The text goes in as arguments, so a quote in a name can't break the command.
say() {
	/bin/bash "$WORKSPACE/scripts/limit.sh" 30 osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title (item 2 of argv)' -e 'end run' "$1" "${2:-$KB_NAME}" >/dev/null 2>&1
}

# The server's address, from the settings it's deployed with. Empty until it's deployed. WRANGLER
# points it at a scratch copy.
public_url() {
	sed -nE 's/^[[:space:]]*"PUBLIC_URL":[[:space:]]*"([^"]+)".*/\1/p' "${WRANGLER:-$WORKSPACE/server/wrangler.jsonc}" | grep -v your-subdomain | head -n 1
}
