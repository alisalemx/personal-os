# Updating and removing

## Getting a newer version

Ask Claude Code to "update Personal OS from upstream", and it can follow these steps. Your notes aren't part of this repo, so an update never touches them.

1. Get the new version:

   ```
   git remote add upstream https://github.com/alisalemx/personal-os.git
   git fetch upstream
   ```

   Skip the first line if `git remote` already lists `upstream`.

2. If your copy came from GitHub's "Use this template" button, it shares no history with this repo, so tell git once where it started. Find the last `upstream/main` commit from before your copy's first commit, and run `git merge -s ours --allow-unrelated-histories <commit>`. It changes no files.
3. Read the sections below that are newer than your copy.
4. Run `git merge upstream/main`. Where it conflicts with something you changed, keep what you meant by your change. In `server/wrangler.jsonc`, keep your own values and ids.
5. In `server/`, run `npm install`, then `npm run deploy`.
6. Run `./setup.sh` again, then `scripts/check-mac.sh`.
7. Compare `kb-starter/` with your `kb/`, because the starter only reaches new notes repos. Take the changes you want. Edit `kb/CONVENTIONS.md`, `kb/AGENTS.md`, and `kb/_skills/` on the Mac.

## December 2026: follow-ups, ChatGPT, and settings

- **Your settings file is missing two new lines.** Without them, `COPY_INSTRUCTIONS` and `PROJECT_NOTES` count as `yes`, which is how it worked before. `SEPARATE_WORK_AND_LIFE` in `server/wrangler.jsonc` also counts as `yes` when it's missing. [`docs/CUSTOMIZING.md`](docs/CUSTOMIZING.md) says what each does.
- **For the list of follow-ups,** add the `waiting` line from `kb-starter/_templates/people.md` to `kb/_templates/people.md`.
- **`setup.sh` no longer connects Antigravity by itself.** One that's already connected stays connected. [`docs/AGENT-PLUGINS.md`](docs/AGENT-PLUGINS.md) covers it, and ChatGPT.
- **If your copy is a fork, it's public.** It holds your settings and your server's address, but no notes or keys. To make it private, ask Claude Code to push your copy to a new private repo, set that as `origin`, and point claude.ai's plugin at it. Then delete the fork on GitHub.

## December 2026: pull requests for the notes rules

Skip this if your notes rules already change through pull requests. Until the server is deployed, nothing holds a change to the rules made through Claude, so do the merge and the deploy together.

- If a change to the rules is on hold on your Mac, run `scripts/notes-rules.sh status` and approve or reject it before you merge. The new version drops a hold it finds, and the change is then only in the history of your notes repo.
- On GitHub, edit the `KB_GITHUB_TOKEN` token to add **Pull requests: Read and write** on your notes repo. Without it, the server refuses any change to the rules.
- Copy `kb-starter/_skills/check-approvals/` into `kb/_skills/`, with your name and your knowledge base's name for `{{OWNER}}` and `{{KB_NAME}}`.

## Removing Personal OS

Your notes are plain Markdown in your own repo, so they stay readable without any of this. To take the rest off a Mac, ask Claude Code to do these steps:

1. Stop the sync with `launchctl bootout gui/$(id -u)/com.personal-os.sync`, and delete `~/Library/LaunchAgents/com.personal-os.sync.plist`.
2. Run `scripts/claude-hooks.sh remove`.
3. Put back your earlier instruction files. Each is beside the current one, ending in `.before-personal-os`, like `~/.claude/CLAUDE.md.before-personal-os`. Where there isn't one, delete the file or keep it as your own.
4. Remove the links to `kb/_skills/` from `~/.claude/skills/`, `~/.agents/skills/`, and `~/.gemini/config/skills/`, and the plugin from Antigravity or ChatGPT if you connected them.
5. Remove the connector and the plugin in claude.ai, delete the Worker in Cloudflare with its database, search index, and sign-in store, and delete the GitHub token and OAuth app.
