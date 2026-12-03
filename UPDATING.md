# Updating an older copy

If you set up Personal OS before changes to the notes rules went into pull requests, do these
steps in order. Until the server is deployed, nothing holds a change to the rules made
through Claude, so do steps 3 and 4 together.

1. If a change to the rules is on hold on your Mac, run `scripts/notes-rules.sh status` and
   approve or reject it first. The new version drops a hold it finds, and the change is then
   only in the history of your notes repo.
2. On GitHub, edit the `KB_GITHUB_TOKEN` token to add **Pull requests: Read and write** on
   your notes repo. Without it, the server refuses any change to the rules.
3. Merge this version into your copy.
4. Straight away, run `npm install` and then `npm run deploy` in `server/`. The deploy also
   gives search another try at notes it gave up on.
5. Ask Claude Code to bring `kb/` in line with `kb-starter/`, because the starter only
   reaches new notes repos. Your notes rules (`kb/CONVENTIONS.md`) have to change by hand,
   along with `kb/AGENTS.md`, and the `check-approvals` skill has to be copied in.
6. To use Antigravity, see "Optional" in the README.
