# When a notification shows up

The sync job runs every 2 minutes and stays quiet unless it needs you.

| It says                                                     | What to do                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| A note was changed both on this Mac and through Claude      | Nothing is lost. Ask Claude Code to sync `kb`.                |
| Sync is paused by an unfinished merge or undo               | Ask Claude Code to finish it in `kb`.                         |
| Sync can't sign in to GitHub                                | Run `gh auth login` in Terminal.                              |
| The notes haven't synced with GitHub for some minutes       | Ask Claude Code to check the sync.                            |
| A sync ran for 30 minutes and was stopped                   | Nothing. If it comes back, ask Claude Code to check the sync. |
| A file in the knowledge base is over 50 MB                  | Make it smaller, or move it out of `kb`.                      |
| Your AI instructions were changed through Claude            | Open Claude Code, which offers to review the change.          |
| A change to the notes rules is waiting in a pull request    | Open Claude Code, which offers to review it.                  |
| Files Claude follows were changed through Claude            | Read the guide it names. If you didn't ask for the change, ask Claude to undo it. |
| The notes rules were changed without your approval          | This should never happen. Ask Claude Code to check the sync log. |
| Claude Code no longer shows your project notes              | Ask Claude Code to put the hook back.                         |
| The workspace folder has been behind GitHub for an hour     | Ask Claude Code to check its uncommitted changes.             |

With `COPY_INSTRUCTIONS` set to `no`, Claude Code doesn't bring a review up by itself, so ask it to check for approvals.

Being offline sends nothing, and the sync picks up again by itself. Its log is at `~/Library/Logs/personal-os-sync.log`.
