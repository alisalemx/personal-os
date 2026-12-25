# Security

What Personal OS protects, who from, and what it leaves to you. Read it before a change to access, data, or keys. When you accept another risk, or decide against one of these, write it at the end, so an agent doesn't have to guess.

## What needs protecting

| What | Who can reach it | What happens if it gets out or breaks |
|---|---|---|
| The notes in `kb/` | You, and every assistant you connect | Private details about you and people you know are out for good |
| Your Mac | Whoever can push to a repo that `AUTO_UPDATE` pulls, and any text a coding agent there treats as an instruction | Commands run as you |
| Your AI instructions and the notes rules | You. A change made through Claude waits. | Every assistant follows a rule you never wrote |
| The server's keys, kept as Cloudflare secrets | The server | Someone can read or change the notes. The GitHub token reaches only the notes repo. |
| Your GitHub and Cloudflare accounts | You | Everything above |

## Who it needs protecting from

- Text planted in a web page, email, or document that talks an assistant into saving an instruction or sending your notes somewhere. This is the likeliest one.
- An assistant that makes an honest mistake, like overwriting a newer note.
- A stranger who finds the server's address.
- Someone who gets into your GitHub account, or finds your Mac unlocked. Turn on two-factor sign-in.
- A package the server uses that turns out to be vulnerable.

## How it's protected

- **Sign-in:** only your GitHub account gets in, checked by its account number. A sign-in only returns to an app on your list, or one on the same computer.
- **What the server can write:** notes, their files, guides, and templates. It can't write a skill, an `AGENTS.md`, or any other file that a coding agent reads as instructions.
- **Approval:** a change to your instructions or the notes rules made through Claude waits for you. Clef, an automatic check that runs on Cloudflare, adds a warning when the change reads like an attack.
- **History:** every change is a commit. Notes are archived, never deleted, and `undo_change` reverses a change.
- **Separate repos:** the server's token can't reach the server's own code or the scripts on your Mac.
- **Agent settings:** the background sync never adds hooks or plugins to an agent. You run the scripts that do.
- **Packages:** a deploy stops when the installed packages don't match the lock file.

## What the defaults accept

Each of these is a tradeoff between safety and convenience. The last column says how to change it.

| Accepted by default | Why | To change it |
|---|---|---|
| Every assistant you connect can read and change all the notes, `life/` included. Keeping work and life apart in search is for relevance. It isn't a lock. | One set of notes works everywhere | Connect fewer assistants, and keep what none should see out of the notes |
| A preference changed through Claude is live in every chat at once. Only the copies on your Mac wait. | You can save one from your phone and use it straight away | Edit preferences only on the Mac |
| A guide changed through Claude is live at once, with a notification on the Mac | Guides change often | Read the ones a notification names |
| Only changes signed by the server wait. A push from anywhere else, like a cloud coding session, counts as your own edit. | A push needs your GitHub sign-in | Don't give cloud sessions push access to the notes repo |
| Clef can miss an attack | It only adds a warning, and the change waits either way | Read the change before you approve it |
| Passwords and keys aren't blocked from being saved in a note | Nothing scans for them | Keep them in a password manager |

## Your own decisions

Nothing yet.
