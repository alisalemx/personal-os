# Personal OS server

An MCP server that gives Claude (web, desktop, phone, Claude Code) read and write access to
your knowledge base: the Markdown files in your private notes repo on GitHub. It runs as a
Cloudflare Worker on your own Cloudflare account, and only your GitHub account can sign in.

## How it fits together

```
Claude (any device) ──MCP──▶ Worker ──GitHub API──▶ notes repo ◀──git── kb/ on your Mac
                               │                                  (synced every 2 min)
                               └─ search index (D1 keyword + Vectorize meaning)
                                  refreshed after every write (in the background)
                                  and every minute
```

- Every change from any side is a commit in the notes repo, so `undo_change` can
  reverse one.
- Search matches by keyword and by meaning, and keeps work and life apart unless
  `SEPARATE_WORK_AND_LIFE` is `no`.
- Folders come from `_templates/` in the notes repo, and the rules from its
  `CONVENTIONS.md`, so changing either needs no deploy.
- The server only writes notes, the files beside them, guides, and templates. A change to
  the rules made through Claude opens a pull request on the notes repo, and takes effect
  when you merge it.

## Tools

| Tool               | What it does                                                    |
| ------------------ | --------------------------------------------------------------- |
| `get_started`      | The owner's profile, the rules, the folder list, and today's date      |
| `get_context`      | Load a guide or a personal `life/` note                         |
| `search`           | Search by keyword and meaning                                   |
| `list_notes`       | List notes by folder, status, or tag, including the archive      |
| `list_waiting`     | Who owes you something, what you owe them, and when to follow up |
| `read_note`        | Read a note, a guide, a template, or the rules                   |
| `create_note`      | Create a note from its folder's template                        |
| `save_notes`       | Create and add to many notes as one change                      |
| `define_note_type` | Add a new folder, and propose its row in the rules              |
| `add_field`        | Add a field to a folder's template                              |
| `edit_note`        | Make one edit or several to a note or guide, or propose one to the rules |
| `move_note`        | Rename, refile, or restore a note, fixing its header and links   |
| `archive_note`     | Retire a note to `archive/`, fixing links, and replace an older copy if you agree |
| `save_file`        | Save images or documents beside a note and link them            |
| `read_file`        | Open a file: images as images, documents as text                |
| `recent_changes`   | Show the latest changes and who made them                       |
| `undo_change`      | Reverse one change to something the server manages              |

## First deploy

You need a Cloudflare account (the free Workers plan works) and the notes repo
`../setup.sh` created. Claude Code can do every step except the sign-ins.

1. In `server/`, run `npm install` and `npx wrangler login`.
2. Check the `vars` in `wrangler.jsonc`. `../setup.sh` filled in yours, and the comments
   say what each one is. `OWNER_NAME` and `KB_NAME` must stay the same as in
   `../personal-os.config`.
3. Run `npm run first-deploy`. It creates the database, the search index, and the
   sign-in store, deploys, and writes the new ids into `wrangler.jsonc`. Put the address
   it prints in `PUBLIC_URL` and commit `wrangler.jsonc`.
4. Make a GitHub OAuth app (GitHub → Settings → Developer settings → OAuth Apps) with the
   callback `<PUBLIC_URL>/callback`, and a fine-grained token with access to the notes
   repo only, Contents and Pull requests both read and write.
5. Set the four secrets with `npx wrangler secret put <NAME>`: `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY` (any random string, like
   `openssl rand -hex 32`), and `KB_GITHUB_TOKEN`. Then run `npm run deploy`.
6. In claude.ai, add the connector under Customize → Connectors with the URL
   `<PUBLIC_URL>/mcp`, and sign in with GitHub.

## Claude plugin

`plugin/` is a Claude plugin with one small skill, `personal-os`, which makes Claude reach
for your knowledge base and load its rules. Install it in claude.ai under Customize →
Plugins → Add marketplace, with your copy of this repo (like `you/personal-os`). The
connector is added separately, as above.

## Renewing the token

The server reaches the notes repo with a GitHub token, `KB_GITHUB_TOKEN`, which expires.
`get_started` tells Claude to warn you when it has less than 30 days left. To renew it,
make a new one with the same access, as in step 4, and run
`npx wrangler secret put KB_GITHUB_TOKEN`.

## Development

```
npm run type-check      # type check, and check the Tools table against the code
npm test                # unit tests (test/)
npm run search report   # where search likely missed
npm run deploy          # every check, then deploy
npx wrangler tail       # live logs
```

## Where the detail is

[`AGENTS.md`](AGENTS.md) has the rules for working here, and [`src/AGENTS.md`](src/AGENTS.md) says how the code behaves and why.
