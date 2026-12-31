# GitHub

- **Id:** `github`
- **Support Level:** `documented`. No Team Run has been recorded on GitHub yet; the first one that reaches its close-out moves it, citing its Activity Logs.
- **Facts from:** GitHub's documentation on linking a pull request to an issue, read on 2026-12-30 (closing keywords are ignored when a pull request targets a branch other than the default one), the `gh` CLI, version 2.102.0, read on 2026-11-19 (`gh issue view --json`, `gh pr view --json`, `gh repo view --json`, `gh label list --json`, `gh api user`, `gh api` for issue comments), GitHub's REST API for issue labels (`POST repos/{owner}/{repo}/issues/{n}/labels`, `DELETE repos/{owner}/{repo}/issues/{n}/labels/{name}`), read on 2026-11-26, and GitHub's REST API for sub-issues and issue dependencies, as [SPEC.md](../SPEC.md#read-the-spec) reads them, on 2026-11-13.

Every command runs from the repository root, with `gh` signed in as the teammate. `<owner>/<repo>` is `gh repo view --json nameWithOwner --jq .nameWithOwner`.

## Operations

### `viewer`

```bash
gh api user --jq .login
```

The login of the signed-in user. A ticket is this teammate's when its only assignee has this login.

### `spec-tickets`

```bash
gh api --paginate --slurp repos/<owner>/<repo>/issues/<n>/sub_issues
```

One array of pages: read every page. Each item is a ticket, with `number`, `title`, `state` (`open` or `closed`), `assignees[].login` and `labels[].name`. Why `--paginate --slurp`: [SPEC.md](../SPEC.md#read-the-spec).

### `blockers`

```bash
gh api --paginate --slurp repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by
```

Each item is an issue that blocks ticket `<n>`, with its `number` and `state`. A "Blocked by" section in the ticket's body, listing issues by number, is a blocker too, read the same way ([SPEC.md](../SPEC.md#read-the-spec)).

### `merged`

```bash
gh issue view <n> --json closedByPullRequestsReferences --jq '.closedByPullRequestsReferences[].number'
gh pr view <pr> --json state,mergedAt
```

The first lists the pull requests that close ticket `<n>`. The ticket's pull request is merged when one of them has `state` `MERGED`. A closed ticket with no merged pull request is not merged: it was closed by hand, so it is a question for the human, not a cleared blocker.

Those two hold only when the Base branch is the default branch. In a pull request to any other branch GitHub ignores `Closes #<n>`: it makes no link, and the first command lists nothing. Then read the pull requests into the Base branch, and keep each whose body closes ticket `<n>`:

```bash
gh pr list --base "<base>" --state all --limit 1000 --json number,state,mergedAt,body \
  --jq '.[] | select(.body | test("(?i)\\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s+#<n>\\b")) | {number, state, mergedAt}'
```

The ticket's pull request is merged when one of them has `state` `MERGED`, and one still `OPEN` is read for the check against a teammate's branch. One merged into another branch is not listed, and does not count.

### `public`

```bash
gh repo view --json visibility --jq .visibility
```

`PUBLIC` means anyone can read the repository's issues, so a Shared Board row is on the open web. `PRIVATE` and `INTERNAL` do not.

### `labels`

```bash
gh label list --limit 1000 --json name --jq '.[].name'
```

Every label name in the repository. `gh label list` returns 30 labels unless `--limit` says more.

### `create-label`

```bash
gh label create "<name>" --description "orchestrate Team Run state"
```

Creates one label. It is a write as the human: made only on the yes to the Dispatch Plan's one ask for the missing state labels ([TEAM.md](../TEAM.md#missing-state-labels)), never as a routine write. It needs write access to the repository; a refusal is shown to the human as `gh` printed it.

### `row`

```bash
gh api --paginate repos/<owner>/<repo>/issues/<n>/comments \
  --jq '.[] | select(.body | contains("<!-- orchestrate:shared-board-row ")) | {id, author: .user.login, updated_at, body}'
```

One JSON object per line, for the row comments on ticket `<n>`, oldest first: each comment whose body carries the hidden marker `<!-- orchestrate:shared-board-row `, with its comment `id`, its `author`, its `updated_at` and its `body`. The marker's own `ticket`, `run` and `author` fields are read from the body ([TEAM.md](../TEAM.md#the-row)). No output means the ticket has no row yet. `--jq` runs on each page, so `--slurp`, which `gh` refuses with `--jq`, is not needed.

### `write-row`

```bash
gh api repos/<owner>/<repo>/issues/<n>/comments -F body=@<file> --jq .id
gh api -X PATCH repos/<owner>/<repo>/issues/comments/<id> -F body=@<file> --jq .id
```

The first creates ticket `<n>`'s row comment from `<file>`, the row as written in the run folder, and prints the new comment's id: record it on the board. The second edits the row comment `<id>` in place. `-F body=@<file>` reads the value from the file, so the body is never quoted on the command line. Commenting needs only read access and the right to comment on the issue; editing a comment needs its author, or write access. A refusal is logged as `gh` printed it, and the run goes on.

An edit of a comment that was deleted fails with `HTTP 404`: the row is re-created with the first command ([TEAM.md](../TEAM.md#a-persons-edits)).

### `set-state`

```bash
gh api -X POST repos/<owner>/<repo>/issues/<n>/labels -f "labels[]=<new>"
encoded="$(node -p 'encodeURIComponent(process.argv[1])' "<old>")"
[ -n "$encoded" ] && { err="$(gh api -X DELETE "repos/<owner>/<repo>/issues/<n>/labels/$encoded" 2>&1)" || case "$err" in *"HTTP 404"*) ;; *) printf '%s\n' "$err" >&2; false ;; esac; }
gh issue view <n> --json labels --jq '.labels[].name'
```

First adds the label for the ticket's coarse state with `POST`, then encodes each other state label it carries with Node (`encodeURIComponent`, so no standalone `jq` is needed) and removes it with `DELETE` only when `encoded` is non-empty (an empty path would hit `DELETE .../labels/`, which strips every label); a label the ticket does not carry is not named, and an `HTTP 404` on `DELETE` counts as already removed, not as a failure. Last, reads the labels back. GitHub drops a label change silently, with no error, when the teammate has no Triage or Write access to the repository: when the read-back does not show exactly the new state label among the six, each name compared ignoring case and spaces at either end, as GitHub compares label names, the label write did not hold, and the row comment stays the record ([TEAM.md](../TEAM.md#states-and-labels)). REST `POST .../labels` creates any named label the repository does not have, so `set-state` must still only ever name labels the repository already has.

### `close-ticket`

```bash
gh issue view <n> --json state,comments --jq '{state, notes: [.comments[].body | select(startswith("Merged into `"))]}'
gh issue comment <n> --body-file <file>
gh issue close <n> --reason completed
```

Only for a Base branch that is not the default branch ([TEAM.md](../TEAM.md#closing-a-merged-ticket)). The first reads whether ticket `<n>` is still open, and whether the note is there from an interrupted close: post it only when it is not. Closing needs Triage or Write access, or being the ticket's author. A refusal is logged as `gh` printed it, and the run goes on.

### `pull-head`

```bash
gh pr view <pr> --json state,headRefName,headRefOid
git fetch <remote> "pull/<pr>/head"
```

The first gives the pull request's `state`, its head branch and its head commit. The second fetches that commit from `<remote>`, the remote `check` reports in its `remote` field ([TEAM.md](../TEAM.md#find-the-tracker)), from a fork as well, so `git merge-tree` can test-merge it against this teammate's branch. Read it only for a pull request whose `state` is `OPEN`.

### `pull-state`

```bash
gh pr view <pr> --json state,baseRefName,headRefOid
```

The pull request's `state` (`OPEN`, `CLOSED` or `MERGED`), its target branch, `baseRefName`, and its head commit, `headRefOid`. A head other than the one a row was verified at is a push. A pull request whose `baseRefName` is not the Base branch is not verified ([SKILL.md](../SKILL.md#7-verify-each-report)).

### `pull-closes`

```bash
gh pr view <pr> --json body --jq '.body | test("(?i)\\b(close[sd]?|fix(e[sd])?|resolve[sd]?):?\\s+#<n>\\b")'
```

`true` when the pull request's body closes ticket `<n>`, by the closing words `merged` uses. It reads the body, so it holds for a Base branch that is not the default branch too, where GitHub itself makes no link.

### `pull-merge-state`

```bash
gh pr view <pr> --json mergeStateStatus --jq .mergeStateStatus
```

`mergeStateStatus` is GitHub's own reading of the repository's rules, from a ruleset or branch protection, so nothing is guessed. Its values give one of three results:

| Value       | Result      | Meaning                                                                        |
| ----------- | ----------- | ------------------------------------------------------------------------------ |
| `BEHIND`    | `behind`    | The repository requires branches to be up to date, and this one is not.        |
| `UNKNOWN`   | `not-known` | GitHub has not worked it out yet: read it again a minute later.                |
| `BLOCKED`   | `no-change` | Changes nothing here: the checks and reviews are read by their own operations. |
| `CLEAN`     | `no-change` | Changes nothing.                                                               |
| `DIRTY`     | `no-change` | Changes nothing: the check's own merge test finds a conflict.                  |
| `DRAFT`     | `no-change` | Changes nothing.                                                               |
| `HAS_HOOKS` | `no-change` | Changes nothing.                                                               |
| `UNSTABLE`  | `no-change` | Changes nothing.                                                               |

No other value changes anything, so `unrecognised` is never the result on GitHub.

### `pull-threads`

```bash
gh api graphql --paginate -f query='query($endCursor: String) { repository(owner: "<owner>", name: "<repo>") { pullRequest(number: <pr>) { reviewThreads(first: 100, after: $endCursor) { nodes { isResolved comments(first: 1) { nodes { author { login } body url } } } pageInfo { hasNextPage endCursor } } } } }' \
  --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | {author: .comments.nodes[0].author.login, url: .comments.nodes[0].url, body: .comments.nodes[0].body}'
```

One JSON line for each review thread not yet resolved, with its first comment's author, link and text. A thread an automatic reviewer opened counts like any other.

### `pull-description`

```bash
gh pr view <pr> --json body --jq .body
```

The pull request's body, as written: step 7 reads the Ruling lines in it. A command that fails is no description: the claim is unchecked.

### `pull-closed-issues`

```bash
gh pr view <pr> --json closingIssuesReferences --jq '[.closingIssuesReferences[] | {number}]'
```

The issues the pull request closes, as `[{"number": <n>}]`: the issues GitHub linked to it. In a pull request to a branch other than the default one GitHub makes no link, and this lists nothing: then read the body with `pull-description` and take each issue its closing words name, as `pull-closes` does. A command that fails is no list.

### `pull-approvals`

```bash
gh pr view <pr> --json reviews --jq '[.reviews[] | select(.state == "APPROVED" or .state == "CHANGES_REQUESTED" or .state == "DISMISSED")] | group_by(.author.login) | map(last) | map(select(.state == "APPROVED") | .author.login)'
```

The logins whose latest approving or requesting review is an approval. An approving review exists when the list is not empty. A command that fails is no list: the claim is unchecked.

### `pull-comments`

```bash
gh api --paginate "repos/<owner>/<repo>/issues/<pr>/comments" --jq '.[] | {id, body, user: .user.login}'
```

One JSON line for each comment of the pull request, oldest first. Step 9 takes the one whose first line is `<!-- qa-report -->`, saves its `body` to a file and runs `report.mjs summary` on it. A command that fails is no list: say so, and count the claim as unchecked.

### `commit-checks`

```bash
gh api "repos/<owner>/<repo>/commits/<sha>/check-runs?per_page=100" --paginate > "<file>"
```

The check runs of commit `<sha>`, saved as they come: `gh api --paginate` prints one JSON document per page, and `relay.mjs` reads them all. A check is one check run (`name`, `status`, `html_url`, a lowercase `conclusion`); a run that has not finished is still running, and when a name has several runs on a commit the newest decides. Commit statuses are not check runs, so this file does not hold them and `relay.mjs` does not read them: [`pull-checks`](#pull-checks) counts them. A commit with no check run gives a file with no runs, which `relay.mjs` refuses: no result is never green.

### `pull-checks`

```bash
gh pr checks <pr>
```

Every check of the pull request's head as GitHub lists them, a commit status included, so a red status from an outside CI counts as a red check: a head is green only when none is red, and any pending one is still running. `gh pr checks` exits `0` when every check passed, `1` when one failed and `8` when one is pending. A pull request whose head has no check at all prints `no checks reported`: no CI, never green. This is the command the steps used before the tracker operations, unchanged.

## Check before use

- `closedByPullRequestsReferences` lists the pull requests whose body closes the issue; a pull request that only mentions it is not listed. A merged pull request is still listed: on 2026-11-19, with `gh` 2.102.0, an issue closed by a merged pull request listed it, both in `gh issue view --json closedByPullRequestsReferences` and in the GraphQL field, with and without `includeClosedPrs: true`, which gave its `state` as `MERGED`. GitHub describes the field as listing open pull requests, and `includeClosedPrs` defaults to false, so one closed without being merged may be left out: it is not merged either way. The first Team Run that relies on `merged` records in its Activity Log what it returned.
- `merged` for a Base branch that is not the default branch reads the newest 1,000 pull requests into it. The query was run on 2026-12-30 against a default branch, not yet in a Team Run on a feature branch: the first one records in its Activity Log what it returned.
- The sub-issues and dependencies endpoints, as [SPEC.md](../SPEC.md#read-the-spec) says.
- Whether `gh api -X POST .../labels` exits non-zero when GitHub drops a label change ([#303](https://github.com/mnaimfaizy/agent-kit/issues/303)) is not confirmed, which is why `set-state` reads the labels back. The first Team Run that writes a state label records the read-back in its Activity Log.
- That `PATCH` on a deleted comment fails with `HTTP 404`. The first Team Run that re-creates a deleted row records in its Activity Log what the edit printed.
- The `row` filter reads the `body` of every comment on the ticket, page by page; not confirmed past a few hundred comments.
