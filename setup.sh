#!/bin/bash
# Sets up Personal OS on a Mac. The first time, it asks for the owner's name, what to call
# the knowledge base, and the private GitHub repo for the notes, and saves the answers in
# personal-os.config. Then it creates that repo from kb-starter/ if it doesn't exist yet,
# clones it into kb/, runs one sync, and installs the launchd job that syncs the notes every
# 2 minutes. Safe to run again, for example after moving the folder.

set -euo pipefail
WORKSPACE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$WORKSPACE/personal-os.config"

ask() { # <question> <default>
	local answer
	read -r -p "$1${2:+ [$2]}: " answer
	echo "${answer:-$2}"
}

if [ ! -f "$CONFIG" ]; then
	echo "A few questions first. The answers go in personal-os.config, which you can edit later."
	owner="$(ask "Your first name, as Claude should call you" "")"
	[ -n "$owner" ] || { echo "✗ A name is needed." >&2; exit 1; }
	kb_name="$(ask "What Claude should call your knowledge base" "${owner}OS")"
	login="$(gh api user --jq .login 2>/dev/null || true)"
	kb_repo="$(ask "The private GitHub repo for your notes" "${login:+$login/}$(echo "$kb_name" | tr '[:upper:]' '[:lower:]' | tr ' ' '-')-notes")"
	cat > "$CONFIG" <<EOF
# Settings for this copy of Personal OS. scripts/config.sh explains each one.
OWNER_NAME="$owner"
KB_NAME="$kb_name"
KB_REPO="$kb_repo"
AUTO_UPDATE="no"
EOF
	echo "✓ Saved personal-os.config"
fi
. "$WORKSPACE/scripts/config.sh"
[ -n "$KB_REPO" ] || { echo "✗ Set KB_REPO in personal-os.config, like you/your-notes." >&2; exit 1; }
PLIST="$HOME/Library/LaunchAgents/$SYNC_LABEL.plist"

# Git has to sign in to GitHub by itself, because the sync job runs in the background.
# GitHub doesn't take account passwords or passkeys for git, so this goes through the
# GitHub CLI's sign-in. Checked with the same bare environment the job gets.
export GIT_TERMINAL_PROMPT=0
signed_in() {
	env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin GIT_TERMINAL_PROMPT=0 \
		git ls-remote "https://github.com/$1.git" HEAD 2>&1 >/dev/null
}
if ! command -v gh >/dev/null 2>&1 || ! gh auth status >/dev/null 2>&1; then
	echo "✗ Git can't sign in to GitHub on this Mac yet. Run these, then run setup.sh again:" >&2
	command -v gh >/dev/null 2>&1 || echo "    brew install gh" >&2
	echo "    gh auth login --web --git-protocol https" >&2
	echo "    gh auth setup-git" >&2
	exit 1
fi

# The notes repo: created from kb-starter/ the first time, always private.
if ! gh repo view "$KB_REPO" >/dev/null 2>&1; then
	echo "Creating the private repo $KB_REPO from kb-starter/..."
	gh repo create "$KB_REPO" --private --description "$OWNER_NAME's notes for $KB_NAME" >/dev/null
	tmp="$(mktemp -d)"
	cp -R "$WORKSPACE/kb-starter/." "$tmp/"
	# Kept under another name in the workspace, so Claude Code doesn't read it as the
	# workspace's own instructions for that folder.
	mv "$tmp/AGENTS.starter.md" "$tmp/AGENTS.md"
	find "$tmp" -name "*.md" -exec env OWNER="$OWNER_NAME" KB="$KB_NAME" TODAY="$(date +%F)" \
		perl -pi -e 's/\{\{OWNER\}\}/$ENV{OWNER}/g; s/\{\{KB_NAME\}\}/$ENV{KB}/g; s/\{\{TODAY\}\}/$ENV{TODAY}/g' {} +
	git -C "$tmp" init -q -b main
	git -C "$tmp" add -A
	git -C "$tmp" commit -qm "Start from the Personal OS starter"
	git -C "$tmp" push -q "https://github.com/$KB_REPO.git" main
	rm -rf "$tmp"
	echo "✓ Created $KB_REPO"
fi

if ! err="$(signed_in "$KB_REPO")"; then
	echo "✗ Git can't reach $KB_REPO: $err" >&2
	echo "  If it's a sign-in problem, run: gh auth setup-git" >&2
	exit 1
fi
echo "✓ Git can sign in to GitHub"

if [ -d "$WORKSPACE/kb/.git" ]; then
	echo "✓ kb/ is already cloned"
elif [ -e "$WORKSPACE/kb" ]; then
	echo "✗ kb/ exists but isn't a git repo. Move it aside and run this again." >&2
	exit 1
else
	git clone -q "https://github.com/$KB_REPO.git" "$WORKSPACE/kb"
	echo "✓ Cloned $KB_REPO into kb/"
fi

# Older Claude Code versions ignore AGENTS.md, so sessions here would quietly start
# without any instructions.
if command -v claude >/dev/null 2>&1; then
	version="$(claude --version 2>/dev/null | awk '{print $1}')"
	if [ -n "$version" ] && [ "$(printf '%s\n' 2.1.277 "$version" | sort -V | head -1)" != 2.1.277 ]; then
		echo "! Claude Code $version doesn't read AGENTS.md. Update it with: claude update"
	fi
fi

# Shows Claude Code the project note for the repo a session starts in.
/bin/bash "$WORKSPACE/scripts/claude-hooks.sh" || true

# Sets up the Personal OS plugin in Antigravity, on a Mac that has it, and the hook that
# loads the owner's about/ notes and the repo's project note at the start of every Antigravity session.
/bin/bash "$WORKSPACE/scripts/antigravity-setup.sh" || true

# Stop any running job first so the one-off sync below can't overlap with it.
launchctl bootout "gui/$(id -u)/$SYNC_LABEL" 2>/dev/null || true

echo "Syncing the notes once..."
/bin/bash "$WORKSPACE/scripts/kb-sync.sh" || echo "! The sync stopped (see above). The job will keep retrying."

# Written here rather than checked in, so the paths match this Mac's username and
# wherever the workspace folder lives.
mkdir -p "$(dirname "$PLIST")" "$(dirname "$SYNC_LOG")"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$SYNC_LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>$WORKSPACE/scripts/kb-sync.sh</string>
	</array>
	<key>StartInterval</key>
	<integer>120</integer>
	<key>RunAtLoad</key>
	<true/>
	<key>StandardOutPath</key>
	<string>$SYNC_LOG</string>
	<key>StandardErrorPath</key>
	<string>$SYNC_LOG</string>
</dict>
</plist>
EOF
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "✓ Notes now sync every 2 minutes. Log: $SYNC_LOG"
echo "✓ Your AI instructions are copied from kb/about/preferences.md on every sync, once it has ## sections"
echo "  Next: deploy the server. See server/README.md."
