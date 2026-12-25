#!/bin/bash
# Tests the sync job on throwaway copies, in about 20 seconds:
#
#   scripts/test-sync.sh            every test
#   scripts/test-sync.sh hook       only the tests whose name holds "hook"
#
# Each test gets its own notes repo, "GitHub", home folder, and a stand-in for osascript that
# writes notifications to a file. So nothing here touches the real notes, GitHub, or the
# files in ~/.claude, and no notification is shown. The tests run at the same time. Add one
# with every fix to a script the sync runs: a function named test_..., using the helpers below.

set -u
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
ONLY="${1:-}"
ROOT="$(mktemp -d "${TMPDIR:-/tmp}/personal-os-test.XXXXXX")"
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$ROOT"' EXIT

# --- Helpers. Each test runs in its own folder ($W) ---

new_world() {
	mkdir -p "$W/home/.claude" "$W/bin"
	: > "$W/notifications"
	printf '#!/bin/bash\nprintf "%%s\\n" "${@: -2}" | paste -sd "|" - >> "%s"\n' "$W/notifications" > "$W/bin/osascript"
	chmod +x "$W/bin/osascript"
	printf '[user]\n\tname = Sam Example\n\temail = mac@example.com\n[init]\n\tdefaultBranch = main\n' > "$W/home/.gitconfig"
	export HOME="$W/home" PATH="$W/bin:/usr/bin:/bin:/usr/sbin:/sbin" KB_DIR="$W/kb" PERSONAL_OS_UPDATED=1
	unset PERSONAL_OS_GUARDED CLAUDE_SETTINGS CODEX_HOME WRANGLER
	export PERSONAL_OS_CONFIG="$W/config"
	printf 'OWNER_NAME="Sam"\nKB_NAME="SamOS"\nKB_REPO="sam-example/samos-notes"\n' > "$PERSONAL_OS_CONFIG"
	git init -q --bare "$W/github.git"
	git clone -q "$W/github.git" "$KB_DIR" 2>/dev/null
	mkdir -p "$KB_DIR"/{about,people,_guides,_skills/demo,work}
	printf -- '---\ntitle: Preferences\n---\n\nAn intro.\n\n## Rules\n\n- Rule one\n' > "$KB_DIR/about/preferences.md"
	printf 'one\ntwo\nthree\n' > "$KB_DIR/people/sam.md"
	echo '# Rules for notes' > "$KB_DIR/CONVENTIONS.md"
	echo '# A guide' > "$KB_DIR/_guides/writing.md"
	printf -- '---\nname: demo\ndescription: A skill.\n---\n' > "$KB_DIR/_skills/demo/SKILL.md"
	git -C "$KB_DIR" add -A && git -C "$KB_DIR" commit -qm start && git -C "$KB_DIR" push -q origin HEAD:main
	git -C "$KB_DIR" branch -q --set-upstream-to=origin/main 2>/dev/null
	git clone -q "$W/github.git" "$W/claude"
	sync
}
sync() { /bin/bash "$SCRIPTS_DIR/kb-sync.sh" >> "$W/log" 2>&1; status=$?; }
# Commits what changed in the second copy the way the server does, and pushes it.
through_claude() {
	git -C "$W/claude" add -A
	git -C "$W/claude" -c user.name="Claude (SamOS)" commit -qm "Edit through Claude"
	git -C "$W/claude" push -q origin "HEAD:${1:-main}"
}
on_github() { git -C "$W/github.git" show "main:$1" 2>/dev/null; }
notifications() { wc -l < "$W/notifications" | tr -d ' '; }
expect() { # <what should be true> <command...>
	local what="$1"
	shift
	if "$@" >/dev/null 2>&1; then echo "  ok    $what"; else echo "  FAIL  $what"; fi
}
expect_not() {
	local what="$1"
	shift
	if "$@" >/dev/null 2>&1; then echo "  FAIL  $what"; else echo "  ok    $what"; fi
}
same() { [ "$1" = "$2" ]; }
has() { printf '%s' "$1" | grep -qF -- "$2"; }

# --- Tests ---

test_first_sync() {
	expect "it finishes" same "$status" 0
	expect "the AI instructions reach Claude Code" grep -q "Rule one" "$HOME/.claude/CLAUDE.md"
	expect_not "the note's intro stays out of them" grep -q "An intro" "$HOME/.claude/CLAUDE.md"
	expect "the skill is linked into Claude Code" test -f "$HOME/.claude/skills/demo/SKILL.md"
	expect "no notification" same "$(notifications)" 0
}

test_edit_on_mac() {
	echo four >> "$KB_DIR/people/sam.md"
	sync
	expect "it reaches GitHub" has "$(on_github people/sam.md)" four
	expect "the commit is a Mac sync" has "$(git -C "$W/github.git" log -1 --format=%s main)" "Sync from Mac"
	expect "no notification" same "$(notifications)" 0
}

test_edit_through_claude() {
	echo four >> "$W/claude/people/sam.md"
	through_claude
	echo note > "$KB_DIR/people/kim.md"
	sync
	expect "it reaches the Mac" grep -q four "$KB_DIR/people/sam.md"
	expect "the Mac's own edit still goes up" has "$(on_github people/kim.md)" note
}

test_same_line_in_both_places() {
	sed -i '' 's/two/two from Claude/' "$W/claude/people/sam.md"
	through_claude
	sed -i '' 's/two/two from the Mac/' "$KB_DIR/people/sam.md"
	sync
	expect "it stops" same "$status" 1
	expect "the Mac's edit is kept" grep -q "two from the Mac" "$KB_DIR/people/sam.md"
	expect_not "no conflict markers in the note" grep -q "<<<<" "$KB_DIR/people/sam.md"
	expect_not "no rebase left open" test -d "$KB_DIR/.git/rebase-merge"
	sync
	expect "one notification, not one per run" same "$(notifications)" 1
}

test_unfinished_merge() {
	git -C "$KB_DIR" rev-parse HEAD > "$KB_DIR/.git/MERGE_HEAD"
	echo four >> "$KB_DIR/people/sam.md"
	sync
	expect "it waits" same "$status" 1
	expect_not "nothing is pushed" has "$(on_github people/sam.md)" four
	expect "one notification" same "$(notifications)" 1
}

test_file_over_50_mb() {
	dd if=/dev/zero of="$KB_DIR/work/big.pdf" bs=1048576 count=51 2>/dev/null
	echo four >> "$KB_DIR/people/sam.md"
	sync
	sync
	expect_not "the big file stays off GitHub" git -C "$W/github.git" cat-file -e main:work/big.pdf
	expect "everything else syncs" has "$(on_github people/sam.md)" four
	expect "one notification for the file" same "$(notifications)" 1
}

test_archived_by_hand() {
	mkdir -p "$KB_DIR/archive/people"
	printf -- '---\ntitle: Sam\n---\n\nOld.\n' > "$KB_DIR/archive/people/old.md"
	sync
	expect "the note gets the Archived banner" has "$(on_github archive/people/old.md)" "[!warning] Archived"
}

test_offline() {
	git -C "$KB_DIR" remote set-url origin http://127.0.0.1:1/x.git
	sync
	expect "it ends quietly" same "$status" 0
	expect "no notification" same "$(notifications)" 0
}

test_dead_connection() {
	# Accepts the connection and never answers, like a Mac that slept through one.
	local port=$((20000 + RANDOM % 20000))
	# nc hangs up once its input ends, so it gets a pipe that stays open and holds nothing.
	mkfifo "$W/open"
	exec 9<>"$W/open"
	nc -lk 127.0.0.1 "$port" <&9 >/dev/null 2>&1 &
	local server=$!
	git -C "$KB_DIR" remote set-url origin "http://127.0.0.1:$port/x.git"
	export PERSONAL_OS_NET_LIMIT=2
	sync
	expect "the fetch is stopped at its limit" grep -q "still going after 2 seconds" "$W/log"
	expect "the first failure sends nothing" same "$(notifications)" 0
	echo $(($(date +%s) - 700)) > "$KB_DIR/.git/personal-os-sync-failing"
	sync
	expect "after 10 minutes it sends a notification" same "$(notifications)" 1
	export PERSONAL_OS_NET_LIMIT=60 PERSONAL_OS_RUN_LIMIT=2
	rm -f "$KB_DIR/.git/personal-os-sync-notified"
	sync
	expect "a stuck run is stopped" same "$status" 124
	expect "and sends a notification" same "$(notifications)" 2
	kill "$server" 2>/dev/null
}

test_preferences_edited_on_mac() {
	echo '- Rule two' >> "$KB_DIR/about/preferences.md"
	sync
	expect "the change is copied at once" grep -q "Rule two" "$HOME/.claude/CLAUDE.md"
}

test_preferences_changed_through_claude() {
	echo '- Rule from a web page' >> "$W/claude/about/preferences.md"
	through_claude
	sync
	sync
	expect_not "the change is held" grep -q "Rule from a web page" "$HOME/.claude/CLAUDE.md"
	expect "the approved rules stay" grep -q "Rule one" "$HOME/.claude/CLAUDE.md"
	expect "each session is told a review is waiting" grep -q "waiting for review" "$HOME/.claude/CLAUDE.md"
	expect "one notification" same "$(notifications)" 1
	/bin/bash "$SCRIPTS_DIR/agent-rules.sh" approve >> "$W/log" 2>&1
	expect "approving copies it" grep -q "Rule from a web page" "$HOME/.claude/CLAUDE.md"
	expect_not "and ends the reminder" grep -q "waiting for review" "$HOME/.claude/CLAUDE.md"
}

test_preferences_rejected() {
	echo '- Rule from a web page' >> "$W/claude/about/preferences.md"
	through_claude
	sync
	/bin/bash "$SCRIPTS_DIR/agent-rules.sh" reject >> "$W/log" 2>&1
	sync
	expect_not "the note goes back on GitHub" has "$(on_github about/preferences.md)" "Rule from a web page"
	expect_not "the reminder is gone" grep -q "waiting for review" "$HOME/.claude/CLAUDE.md"
}

test_guide_changed_through_claude() {
	echo more >> "$W/claude/_guides/writing.md"
	through_claude
	sync
	expect "a notification names the guide" grep -q "_guides/writing.md" "$W/notifications"
}

test_notes_rules_pull_request() {
	git -C "$W/claude" checkout -qb work
	echo '- A new rule' >> "$W/claude/CONVENTIONS.md"
	through_claude review/flagged-conventions-ab12
	sync
	sync
	expect "one notification, saying it was flagged" same "$(grep -c "flagged it" "$W/notifications")" 1
	expect "each session is told" grep -q "check-approvals" "$HOME/.claude/CLAUDE.md"
	expect_not "the rules on the Mac are unchanged" grep -q "A new rule" "$KB_DIR/CONVENTIONS.md"
	git -C "$W/github.git" branch -qD review/flagged-conventions-ab12
	sync
	expect_not "closing it ends the reminder" grep -q "check-approvals" "$HOME/.claude/CLAUDE.md"
}

test_notes_rules_written_straight_to_main() {
	echo '- A new rule' >> "$W/claude/CONVENTIONS.md"
	git -C "$W/claude" config user.name "Claude (SamOS)"
	through_claude
	sync
	expect "a notification says it skipped approval" grep -q "without your approval" "$W/notifications"
}

test_skill_removed() {
	rm -rf "$KB_DIR/_skills/demo"
	sync
	expect_not "its link goes too" test -L "$HOME/.claude/skills/demo"
}

test_hook_removed() {
	expect "a Mac that never had the hook stays quiet" same "$(notifications)" 0
	/bin/bash "$SCRIPTS_DIR/claude-hooks.sh" >> "$W/log" 2>&1
	sync
	expect "nothing to say while it's there" same "$(notifications)" 0
	echo '{"permissions": {}}' > "$HOME/.claude/settings.json"
	sync
	sync
	expect "one notification once it's gone" same "$(notifications)" 1
	expect "the log says when" grep -q "hook is gone" "$W/log"
	expect "the settings are left alone" same "$(cat "$HOME/.claude/settings.json")" '{"permissions": {}}'
	/bin/bash "$SCRIPTS_DIR/claude-hooks.sh" >> "$W/log" 2>&1
	sync
	expect "putting it back is noticed" grep -q "hook is back" "$W/log"
	echo '{}' > "$HOME/.claude/settings.json"
	sync
	expect "losing it again sends another" same "$(notifications)" 2
}

test_notification_titles() {
	git -C "$W/claude" checkout -qb work
	echo '- A new rule' >> "$W/claude/CONVENTIONS.md"
	through_claude review/conventions-ab12
	sync
	expect "the title is the knowledge base's name" grep -q "|SamOS$" "$W/notifications"
}

test_instructions_not_copied() {
	echo 'COPY_INSTRUCTIONS="no"' >> "$PERSONAL_OS_CONFIG"
	echo "My own rules" > "$HOME/.claude/CLAUDE.md"
	echo '- Rule two' >> "$KB_DIR/about/preferences.md"
	sync
	expect "the owner's own file is left alone" same "$(cat "$HOME/.claude/CLAUDE.md")" "My own rules"
	expect "the note still syncs" has "$(on_github about/preferences.md)" "Rule two"
	expect "status says it's off" has "$(/bin/bash "$SCRIPTS_DIR/agent-rules.sh" status)" "COPY_INSTRUCTIONS is no"
}

test_first_copy_keeps_the_earlier_file() {
	rm -f "$KB_DIR/.git/personal-os-rules-applied"
	echo "My own rules" > "$HOME/.claude/CLAUDE.md"
	sync
	expect "the note takes over" grep -q "Rule one" "$HOME/.claude/CLAUDE.md"
	expect "the earlier file is kept beside it" same "$(cat "$HOME/.claude/CLAUDE.md.before-personal-os")" "My own rules"
}

test_project_notes_off() {
	/bin/bash "$SCRIPTS_DIR/claude-hooks.sh" >> "$W/log" 2>&1
	sync
	echo 'PROJECT_NOTES="no"' >> "$PERSONAL_OS_CONFIG"
	/bin/bash "$SCRIPTS_DIR/claude-hooks.sh" >> "$W/log" 2>&1
	expect_not "the hook is taken out" grep -q "project-context.sh" "$HOME/.claude/settings.json"
	sync
	expect "and no notification says it's gone" same "$(notifications)" 0
}

test_project_note_in_any_folder() {
	local repo="$W/recipes" out
	git init -q "$repo"
	git -C "$repo" remote add origin https://github.com/sam-example/recipes.git
	mkdir -p "$KB_DIR/school" "$KB_DIR/archive/work"
	printf -- '---\ntitle: Recipes\nlinks: [https://github.com/sam-example/recipes]\n---\n\nThe live note.\n' > "$KB_DIR/school/recipes.md"
	printf -- '---\ntitle: Old\nlinks: [https://github.com/sam-example/recipes]\n---\n\nThe old note.\n' > "$KB_DIR/archive/work/recipes.md"
	export PERSONAL_OS_VISIBILITY_CACHE="$W/visibility"
	echo "sam-example/recipes private $(date +%s)" > "$PERSONAL_OS_VISIBILITY_CACHE"
	out="$(echo "{\"cwd\": \"$repo\"}" | /bin/bash "$SCRIPTS_DIR/project-context.sh")"
	expect "a note outside work/ and life/ is found" has "$out" "The live note."
	expect_not "an archived one isn't" has "$out" "The old note."
	out="$(echo "{\"cwd\": \"$repo\"}" | /bin/bash "$SCRIPTS_DIR/session-context.sh" chatgpt)"
	expect "ChatGPT gets it as JSON" has "$(echo "$out" | /usr/bin/jq -r .hookSpecificOutput.additionalContext)" "The live note."
}

# --- Run them ---

for t in $(declare -F | awk '{print $3}' | grep '^test_' | grep -F -- "$ONLY"); do
	(
		W="$ROOT/$t"
		mkdir -p "$W"
		{ new_world && "$t"; } > "$W/result" 2>&1
	) &
done
wait

failed=0 passed=0
for r in "$ROOT"/*/result; do
	[ -f "$r" ] || { echo "No test has \"$ONLY\" in its name."; exit 1; }
	name="$(basename "$(dirname "$r")")"
	bad="$(grep -vc '^  ok ' "$r")"
	passed=$((passed + $(grep -c '^  ok ' "$r")))
	echo "$(echo "${name#test_}" | tr _ ' ')"
	cat "$r"
	if [ "$bad" -gt 0 ] || ! grep -q '^  ok ' "$r"; then
		failed=$((failed + 1))
		echo "  Its sync log:"
		tail -15 "$(dirname "$r")/log" 2>/dev/null | sed 's/^/    /'
	fi
done
echo
if [ "$failed" -gt 0 ]; then echo "$failed tests failed."; exit 1; fi
echo "All $passed checks passed."
