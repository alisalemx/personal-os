#!/bin/bash
# The settings for this copy of Personal OS, read by every script. setup.sh asks for them the
# first time it runs and writes them to personal-os.config at the top of the workspace, which
# git ignores. Each value here is the fallback when the file doesn't set it.

WORKSPACE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$WORKSPACE/personal-os.config"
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
# Commits made through the server carry this author (COMMIT_AUTHOR_NAME in
# server/wrangler.jsonc). The Mac tells changes made through Claude apart by it.
SERVER_AUTHOR="Claude ($KB_NAME)"
# Whether Antigravity is on this Mac. Its app, command line, and IDE each keep their own folder
# (~/.gemini/antigravity, antigravity-cli, antigravity-ide).
has_antigravity() { ls -d "${1:-$HOME/.gemini}"/antigravity* >/dev/null 2>&1; }
# The launchd job's name, and its log.
SYNC_LABEL="${SYNC_LABEL:-com.personal-os.sync}"
SYNC_LOG="$HOME/Library/Logs/personal-os-sync.log"
