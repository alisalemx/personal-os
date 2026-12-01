# Updating an older copy

If you set up Personal OS before changes to the notes rules went into pull requests, merge
this version into your copy and do these three things:

1. On GitHub, edit the `KB_GITHUB_TOKEN` token to add **Pull requests: Read and write** on
   your notes repo. Without it, the server refuses any change to the rules.
2. Run `npm install` and then `npm run deploy` in `server/`.
3. Ask Claude Code to bring `kb/` in line with `kb-starter/`, because the starter only
   reaches new notes repos. Your notes rules (`kb/CONVENTIONS.md`) have to change by hand,
   along with `kb/AGENTS.md`, and the `check-approvals` skill has to be copied in.

If a change to the rules was on hold on your Mac, the sync drops the hold and sends a
notification. The change is still in the history of your notes repo.
