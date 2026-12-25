#!/bin/bash
# Keeps the personal-os skill in ChatGPT's Personal OS plugin current. kb-sync.sh runs it after every
# sync. ChatGPT drops links when it installs a plugin, so the plugin carries a copy of
# server/plugin/skills/personal-os instead of a link, and the app reads the installed copy in
# its cache. When either copy differs from the skill in server/, this replaces it.
#
# - Does nothing on a Mac where chatgpt-setup.sh hasn't built the plugin.
# - Touches only the skills/personal-os folders of the Personal OS plugin and its installed copies.
#   The plugin's connector and hook only change when chatgpt-setup.sh runs.

set -u
WORKSPACE="$(cd "$(dirname "$0")/.." && pwd)"
CODEX="${CODEX_HOME:-$HOME/.codex}"
SKILL_SRC="$WORKSPACE/server/plugin/skills/personal-os"
PLUGIN_DIR="$CODEX/plugins/personal-os"

[ -d "$PLUGIN_DIR/skills" ] && [ -f "$SKILL_SRC/SKILL.md" ] || exit 0

for dest in "$PLUGIN_DIR/skills/personal-os" "$CODEX"/plugins/cache/*/personal-os/*/skills/personal-os; do
	[ -d "$(dirname "$dest")" ] || continue
	diff -rq "$SKILL_SRC" "$dest" >/dev/null 2>&1 && continue
	rm -rf "$dest" && cp -R "$SKILL_SRC" "$dest" && echo "Updated the personal-os skill in $dest."
done
exit 0
