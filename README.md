# Personal OS

A personal knowledge base that Claude can read and write from any device. Your notes are plain Markdown in a private GitHub repo. A server on your own Cloudflare account gives Claude on the web, desktop, and phone access to them, and a sync job keeps a copy on your Mac for Obsidian and Claude Code.

It comes with working defaults, and the folders, rules, and optional parts are yours to change. [`docs/CUSTOMIZING.md`](docs/CUSTOMIZING.md) says how, and which few names the code depends on.

## What you get

- **A notes repo with rules built in.** Folders for work, life, people, and an inbox, each with a template, and a `CONVENTIONS.md` that tells Claude where a note goes.
- **Search by meaning and keyword.** A work question leaves your personal notes out, unless you turn that off.
- **One set of instructions for every assistant.** You write your preferences in one note, and your Mac can copy it to Claude Code, Codex, OpenCode, and Antigravity.
- **Guides for the work you repeat.** Claude loads one when that kind of work comes up. You write your own, and two short ones show how.
- **Follow-ups.** Note who owes you a reply on a person's note, and ask Claude what's due.
- **Full history.** Every change is a commit, and Claude can undo one.
- **Protection against planted instructions.** If a web page talks Claude into changing your instructions or your notes rules, the change waits for your approval. [`docs/SECURITY.md`](docs/SECURITY.md) says what is and isn't covered.

## Set up

You need a Mac, a GitHub account, and a Cloudflare account. The free Cloudflare plan works. Claude Code 2.1.277 or later can do every step except the sign-ins, so you can open the folder in it and ask it to set things up.

1. Sign in to GitHub, and answer yes when it asks to authenticate Git:

   ```
   brew install gh
   gh auth login --web --git-protocol https
   gh auth setup-git
   ```

2. Make your own private copy. Don't fork it, because a fork of a public repo is public too, and your copy will hold your settings and your server's address.

   ```
   git clone -o upstream https://github.com/alisalemx/personal-os.git ~/Developer/personal-os
   cd ~/Developer/personal-os
   gh repo create personal-os --private --source . --remote origin --push
   ```

3. Run `./setup.sh`. It asks for your name, a name for your knowledge base, and whether to copy your instructions to your coding agents. Then it creates your private notes repo, clones it into `kb/`, and starts the sync.
4. Deploy the server and add the connector in Claude. [`server/README.md`](server/README.md) has the steps.
5. Fill in `kb/about/me.md` and `kb/about/preferences.md`, by hand or with Claude.

To check a Mac later, run `scripts/check-mac.sh`, or ask Claude Code to.

## Optional parts

These are off until you ask Claude Code for one.

- **ChatGPT and Antigravity** can use the same notes. That lets OpenAI's or Google's models read and change all of them. [`docs/AGENT-PLUGINS.md`](docs/AGENT-PLUGINS.md) has the steps.
- **A daily memory sync** copies what Claude's own memory learned from your chats into your notes. It needs a paid Claude plan. [`extras/memory-sync.md`](extras/memory-sync.md) explains the choices.

## What's in this repo

| Folder        | What it is                                                 |
| ------------- | ---------------------------------------------------------- |
| `server/`     | The MCP server, a Cloudflare Worker, and the Claude plugin |
| `scripts/`    | The Mac sync job, and the hooks for coding agents          |
| `kb-starter/` | What your notes repo starts from                           |
| `extras/`     | The daily memory sync                                      |
| `docs/`       | Customizing, security, notifications, and other agents     |
| `setup.sh`    | Sets up a Mac                                              |

Your notes live in their own private repo, cloned into `kb/` here and ignored by this one.

## More

- [`docs/NOTIFICATIONS.md`](docs/NOTIFICATIONS.md): what to do when your Mac shows one.
- [`UPDATING.md`](UPDATING.md): getting newer versions, and removing Personal OS.
- [`AGENTS.md`](AGENTS.md): the rules for AI agents that work in this folder.

## License

MIT. See [LICENSE](LICENSE).
