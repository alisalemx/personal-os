# Making it yours

Personal OS starts with one way of organizing notes. Keep what suits you and change the rest. This page says where each choice lives, and which names the code looks for.

## Settings

`setup.sh` saves the first group in `personal-os.config`, which git ignores. A change takes effect at the next sync, unless the table says otherwise.

| Setting             | Starts as | What it does                                                                                     |
| ------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `OWNER_NAME`        | your name | What Claude calls you                                                                            |
| `KB_NAME`           | your pick | What Claude calls your knowledge base, like SamOS                                                |
| `KB_REPO`           | your pick | Your private notes repo, like `sam/samos-notes`                                                  |
| `COPY_INSTRUCTIONS` | your pick | `yes` copies `about/preferences.md` over the files your coding agents read, like `~/.claude/CLAUDE.md`. `no` leaves those files to you. |
| `PROJECT_NOTES`     | `yes`     | Shows Claude Code your note about a project when a session starts in its repo. After a change, run `scripts/claude-hooks.sh`. |
| `AUTO_UPDATE`       | `no`      | `yes` makes the sync pull this folder from GitHub too, for people with more than one Mac         |

Leave `AUTO_UPDATE` off unless `origin` is your own copy. The sync runs these scripts every 2 minutes, so with it on, whatever is pushed to `origin` runs on your Mac.

The server's settings are the `vars` in `server/wrangler.jsonc`, and a change to one needs a deploy. `OWNER_NAME`, `KB_NAME`, and `KB_REPO` are there too and must match. If `KB_NAME` differs, your Mac can't tell which changes came through Claude, so it stops holding them for you.

| Setting                  | Starts as        | What it does                                                             |
| ------------------------ | ---------------- | ------------------------------------------------------------------------ |
| `SEPARATE_WORK_AND_LIFE` | `yes`            | Leaves personal notes out of a search about work, and the other way around. `no` always searches everything. |
| `TIMEZONE`               | your Mac's       | Decides what today's date is                                             |
| `ALLOWED_REDIRECT_HOSTS` | Claude's sites   | Which apps can sign in. Add one only when you want that app's AI in your notes. |

## Folders and fields

The server has no list of folders. It reads `kb/_templates/`, where each template is a folder and its header is that folder's fields.

- **Add a folder or a field:** ask Claude on any device. It proposes one, and creates it when you say yes.
- **Rename or remove one:** ask Claude Code on your Mac, because the server only adds. The template, the notes in the folder, the links to them, and the table in `kb/CONVENTIONS.md` have to change together.

A folder can go anywhere, like `school/courses/`. You don't have to use `work/` and `life/`. If your notes don't split that way, set `SEPARATE_WORK_AND_LIFE` to `no`, or search will sort them into work and life by what they say.

A few names do something in the code. You can do without any of the first six, and you only lose what the table says.

| Name                               | What depends on it                                                          |
| ---------------------------------- | --------------------------------------------------------------------------- |
| `about/`                           | Loads at the start of every conversation. `preferences.md` is the note that's copied to your agents and held for approval. |
| `life/`                            | Its notes are listed by title and only read when needed                     |
| `work/`, `life/`                   | The two sides that search keeps apart                                       |
| `people/`, with the type `person`  | Subfolders are listed at the start, and the `waiting` field feeds the list of follow-ups |
| `inbox/`                           | File names start with the date, and Claude mentions what's waiting there    |
| The type `project`                 | Every project gets a folder of its own                                      |
| `archive/`                         | Where retired notes go. Search leaves it out.                               |
| A template with the type `note`    | Shapes the extra notes inside a subfolder. Keep at least one.               |

## Rules, guides, and skills

- **`kb/CONVENTIONS.md`** holds the rules Claude follows for your notes. Edit any of them. An edit on your Mac works at once, and one made through Claude waits for your approval.
- **`kb/_guides/`** holds how you like a kind of work done, like emails or meeting notes. Start one when you catch yourself correcting Claude twice for the same reason.
- **`kb/_skills/`** holds steps for coding agents on your Mac. Every folder there is linked into each agent.
- **`kb/about/preferences.md`** is where your taste goes, like how long answers should be, or whether Claude saves new facts without asking.

## Changing the code

The rest is code you own. The `AGENTS.md` in each folder tells an agent how that part works and why. Keep your changes small and in their own commits, because an update has to merge with them ([`UPDATING.md`](../UPDATING.md)). The limits on what the server can write are there for safety, so read [`SECURITY.md`](SECURITY.md) before you loosen one.
