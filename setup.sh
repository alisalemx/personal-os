#!/bin/bash
# Sets up Personal OS on a Mac. The first time, it asks for the owner's name, what to call
# the knowledge base, the private GitHub repo for the notes, and whether to copy the AI
# instructions note, and saves the answers in personal-os.config. It fills them into
# server/wrangler.jsonc too. Then it creates that repo from kb-starter/ if it doesn't exist
# yet, clones it into kb/, runs one sync, and installs the launchd job that syncs the notes
# every 2 minutes. Safe to run again, for example after moving the folder.

set -euo pipefail
WORKSPACE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$WORKSPACE/personal-os.config"

ask() { # <question> <default>
	local answer
	read -r -p "$1${2:+ [$2]}: " answer
	echo "${answer:-$2}"
}

# Checked before any question, since the answers build on the GitHub account.
if ! command -v gh >/dev/null 2>&1 || ! gh auth status >/dev/null 2>&1; then
	echo "✗ Git can't sign in to GitHub on this Mac yet. Run these, then run setup.sh again:" >&2
	command -v gh >/dev/null 2>&1 || echo "    brew install gh" >&2
	echo "    gh auth login --web --git-protocol https" >&2
	echo "    gh auth setup-git" >&2
	exit 1
fi

# macOS can keep background jobs out of these folders, and the sync is one.
case "$WORKSPACE/" in
"$HOME/Desktop/"* | "$HOME/Documents/"* | "$HOME/Downloads/"* | "$HOME/Library/Mobile Documents/"*)
	echo "! macOS can block the sync job in $(dirname "$WORKSPACE"). If the notes don't sync, move this folder somewhere like ~/Developer and run setup.sh again."
	;;
esac

# A value for personal-os.config, quoted so a name like O'Neil or one with a $ stays as typed.
quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

if [ ! -f "$CONFIG" ]; then
	echo "A few questions first. The answers go in personal-os.config, which you can edit later."
	owner="$(ask "Your first name, as Claude should call you" "")"
	[ -n "$owner" ] || { echo "✗ A name is needed." >&2; exit 1; }
	kb_name="$(ask "What Claude should call your knowledge base" "${owner}OS")"
	login="$(gh api user --jq .login)"
	kb_repo="$(ask "The private GitHub repo for your notes" "$login/$(echo "$kb_name" | tr '[:upper:]' '[:lower:]' | tr ' ' '-')-notes")"
	case "$kb_repo" in */*) ;; *) kb_repo="$login/$kb_repo" ;; esac
	echo "Your AI instructions can live in one note, about/preferences.md, which this Mac copies to"
	echo "Claude Code, Codex, OpenCode, and Antigravity. Once you've written the note, the copy replaces"
	echo "files like ~/.claude/CLAUDE.md, and an earlier file is kept beside it."
	case "$(ask "Copy it? yes or no" "yes")" in [nN]*) copy=no ;; *) copy=yes ;; esac
	cat > "$CONFIG" <<EOF
# Settings for this copy of Personal OS. scripts/config.sh explains each one.
OWNER_NAME=$(quoted "$owner")
KB_NAME=$(quoted "$kb_name")
KB_REPO=$(quoted "$kb_repo")
AUTO_UPDATE="no"
COPY_INSTRUCTIONS="$copy"
PROJECT_NOTES="yes"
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
# The server's settings, filled in from the same answers while wrangler.jsonc still has its
# examples, so the two can't start out different. The account number is what sign-in checks.
WRANGLER_FILE="$WORKSPACE/server/wrangler.jsonc"
if grep -q '"KB_REPO": "your-github-login/your-notes-repo"' "$WRANGLER_FILE"; then
	login="$(gh api user --jq .login)"
	id="$(gh api user --jq .id)"
	zone="$(readlink /etc/localtime | sed 's|.*/zoneinfo/||')"
	OWNER_NAME="$OWNER_NAME" KB_NAME="$KB_NAME" KB_REPO="$KB_REPO" ALLOWED_GITHUB_IDS="$id" ALLOWED_GITHUB_LOGINS="$login" \
		COMMIT_AUTHOR_EMAIL="$id+$login@users.noreply.github.com" TIMEZONE="${zone:-UTC}" perl -pi -e '
		if (/^\s*"([A-Z_]+)":\s*"/ && $1 =~ /^(OWNER_NAME|KB_NAME|KB_REPO|ALLOWED_GITHUB_IDS|ALLOWED_GITHUB_LOGINS|COMMIT_AUTHOR_EMAIL|TIMEZONE)$/) {
			my ($key, $value) = ($1, $ENV{$1});
			$value =~ s/(["\\])/\\$1/g;
			s/^(\s*"$key":\s*)"(?:[^"\\]|\\.)*"/$1"$value"/;
		}' "$WRANGLER_FILE"
	echo "✓ Filled your settings into server/wrangler.jsonc"
	origin="$(git -C "$WORKSPACE" remote get-url origin 2>/dev/null | sed -E 's#^.*github\.com[:/]+##; s#\.git$##' || true)"
	if [ -n "$origin" ] && [ "$(gh repo view "$origin" --json visibility -q .visibility 2>/dev/null || true)" = PUBLIC ]; then
		echo "! $origin is public, so anyone could read those settings once they're pushed. Move this copy to a private repo first (README.md, step 2)."
	fi
fi

# A Mac new to git has no name to put on commits, and the sync job makes them. The notes repo
# gets one of its own then, and git's global settings stay as they are.
git_name="$(git config --global user.name || true)"
git_email="$(git config --global user.email || true)"
if [ -z "$git_name" ] || [ -z "$git_email" ]; then
	git_name="$OWNER_NAME"
	git_email="$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')"
	own_identity=1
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
	git -C "$tmp" -c user.name="$git_name" -c user.email="$git_email" commit -qm "Start from the Personal OS starter"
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
if [ -n "${own_identity:-}" ]; then
	git -C "$WORKSPACE/kb" config user.name "$git_name"
	git -C "$WORKSPACE/kb" config user.email "$git_email"
fi

# Older Claude Code versions ignore AGENTS.md, so sessions here would quietly start
# without any instructions.
if command -v claude >/dev/null 2>&1; then
	version="$(claude --version 2>/dev/null | awk '{print $1}')"
	if [ -n "$version" ] && [ "$(printf '%s\n' 2.1.277 "$version" | sort -V | head -1)" != 2.1.277 ]; then
		echo "! Claude Code $version doesn't read AGENTS.md. Update it with: claude update"
	fi
fi

# Shows Claude Code the project note for the repo a session starts in, unless PROJECT_NOTES=no.
/bin/bash "$WORKSPACE/scripts/claude-hooks.sh" || true

# Antigravity and the ChatGPT app are opt-in, since either one lets another company's models read
# the notes. On a Mac that already has one set up, this fixes its paths after the folder moved.
[ -d "$HOME/.gemini/config/plugins/personal-os" ] && { /bin/bash "$WORKSPACE/scripts/antigravity-setup.sh" || true; }
[ -d "$HOME/.codex/plugins/personal-os" ] && { /bin/bash "$WORKSPACE/scripts/chatgpt-setup.sh" || true; }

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
[ "$COPY_INSTRUCTIONS" = "no" ] || echo "✓ Your AI instructions are copied from kb/about/preferences.md on every sync, once it has ## sections"
echo "  Next: deploy the server. See server/README.md."
