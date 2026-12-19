# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh api -X POST repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below), or `gh issue create --parent <parent> ...` at creation time (`gh` 2.94+). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api -X POST repos/{owner}/{repo}/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>` (where `<blocker-db-id>` is the blocker's numeric **database id**: `gh api repos/{owner}/{repo}/issues/<n> --jq .id`, _not_ the `#number` or `node_id`), or `gh issue create --blocked-by <n>,<n> ...` at creation time (`gh` 2.94+). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh api -X POST repos/{owner}/{repo}/issues/<number>/labels -f "labels[]=<name>"` to add (only name labels that already exist on the repo, because REST `POST` creates missing ones); `encoded="$(node -p 'encodeURIComponent(process.argv[1])' "<name>")"` then `[ -n "$encoded" ] && gh api -X DELETE "repos/{owner}/{repo}/issues/<number>/labels/$encoded"` to remove (guarding non-empty `encoded` so an empty path never hits `DELETE .../labels/`; an HTTP `404` counts as already removed, not as a failure).
- **Close**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>`. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. In a fork, `gh` can default to the upstream parent, so before the first `gh issue create` of a session, check the target with `gh repo view --json nameWithOwner` and confirm it with the user if it is not their repo.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number>`, then `gh pr view <number> --comments` (off a TTY, `--comments` prints only the comments, not the body), and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, the same `gh api` label endpoints as issues (`POST repos/{owner}/{repo}/issues/<number>/labels` / `DELETE repos/{owner}/{repo}/issues/<number>/labels/<url-encoded-name>`, treating `404` on remove as success), `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## CI incident notices

`cli/src/ci-recovery/notify.mjs` plans one comment per notice on the incident's issue (`ci-incident` label, opened by `incident.mjs`), each carrying a `<!-- ci-recovery:notice ... -->` marker, and an optional webhook payload. The caller supplies `github.comment(issue, body)`; the module writes nothing itself. Nothing calls it yet. See [CI recovery notifications](../security-model.md#ci-recovery-notifications).

## CI corrective drafts

`cli/src/ci-recovery/corrective.mjs` decides, and runs through injected steps, the one corrective draft pull request for a branch incident. It opens a draft only for a branch in explicit `draft-pr` mode with recovery enabled, and only with a reproduction on the branch's current commit and allowed paths from trusted policy or a plan a person approved for that incident; without them it offers a suggestion. It records its intent with a conditional write before any branch or pull request exists, so a repeated or interrupted run reaches the same draft, and a push or open whose result is unknown stays as it was until a person checks. It allows one repair round on that pull request, then escalates, and it never starts from a failure on its own branch, writes to the affected branch, approves, marks ready or merges. A maintainer's push to the corrective branch ends its ownership and keeps their commits. Once a branch was pushed it is never forgotten: if the base moves before the draft opens, it stays `pushed` and a person decides (`base-moved-after-push`), and the maintainer check stays on. The repair looks at live state again just before it publishes, and a missing branch listing, a passed check or a merged draft stops it. A reopened incident starts a new cycle on a new branch only when its draft was merged, was never pushed or the check passed; an open draft or push, a draft a person closed unmerged, an escalation or a maintainer's takeover stays with a person: the result starts nothing, keeps the state and says `stays-with-a-person`. A caller reports a closed draft as `live.closed`, and neither the plan nor the repair's second look repairs or replaces it. A publication that names no commit is held for a person (`publication-unknown`), because a commit landing later cannot be told from a maintainer's. A `reopened` count that is not a non-negative integer is refused. A run that finds an intent left behind claims it with a conditional write before the agent runs; it cannot tell a crashed run from a live one, so two overlapping runs may both spend the agent, but only the run holding the stored claim can push. A revert whose intent has no draft behind it reads as `revert-unconfirmed` and goes to a person.

The draft names the incident issue as `Related to #<issue>`, never with a closing keyword: the incident stays open, whether the draft is open or merged, until the affected check passes on the branch's current commit. A revert is prepared only with a recorded human approval for that incident and commit, and never for a migration, a published release or an irreversible external effect. Nothing calls this module yet, so existing installations are unchanged.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (see **Count open blockers**, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim a ticket**: `gh api -X POST repos/{owner}/{repo}/issues/<n>/assignees -f "assignees[]=$(gh api user --jq .login)"`, the session's first write. (Not the Factory's **Claim**, which is a Dispatcher's lock comment.)
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
