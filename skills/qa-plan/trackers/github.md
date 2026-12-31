# GitHub (qa-plan)

- **Id:** `github`
- **Support Level:** `verified`. These are the commands `qa-plan` has always run on GitHub, moved here, with `post-comment`, which the steps left unsaid, added.
- **Facts from:** the `gh` CLI, as `qa-plan`'s steps used it before this file existed.

Every command runs from the repository root, with `gh` signed in. `<pr>` is the pull request's number, `<n>` the subject issue's number, `<m>` the plan issue's number. A posted note is written to a file in the system's temporary directory and passed by file.

### `find-pull-request`

```bash
gh pr view --json number,url,state,isDraft,baseRefName,headRefName,headRefOid,closingIssuesReferences
```

For the pull request the person named: `gh pr view <pr> --json …` with the same fields. `headRefOid` is the head commit; `closingIssuesReferences` the issues it closes. Without `gh`, ask the person for the pull request's URL and the issue it closes.

### `open-pull-request`

```bash
gh pr create --draft
```

### `child-issues`

```bash
gh api repos/{owner}/{repo}/issues/<n>/sub_issues
```

With none, the branch's commits are the breakdown.

### `pull-checks`

```bash
gh pr checks <pr>
```

### `viewer`

```bash
gh api user --jq .login
```

### `read-comments`

```bash
gh api --paginate "repos/{owner}/{repo}/issues/<pr>/comments" --jq '.[] | {id, body, user: .user.login}'
```

### `find-plan-issue`

In this order, each printing the issue's number and body:

```bash
gh issue list --state all --label <label> --limit 200 --json number,body
gh issue list --state all --search "qa-plan subject=#<n> in:body" --json number,body
```

The search can lag behind an issue created minutes ago.

### `write-plan-issue`

Edit the issue found:

```bash
gh api -X PATCH repos/{owner}/{repo}/issues/<m> -F body=@<plan>
```

Create one only when none is found, with `--label <label>` when the rule names one:

```bash
gh issue create --title "QA Plan: #<n> <title>" --body-file <plan>
```

### `post-comment`

```bash
gh pr comment <pr> --body-file <file>
```

### `read-comment`

```bash
gh api "repos/{owner}/{repo}/issues/comments/<id>" --jq .body
```

### `edit-comment`

```bash
gh api -X PATCH "repos/{owner}/{repo}/issues/comments/<id>" -F body=@<file>
```

### `comment-url`

```bash
gh api "repos/{owner}/{repo}/issues/comments/<id>" --jq .html_url
```

## Check before use

`post-comment`: the steps said only to post a link comment, so its command is the standard one, not one `qa-plan` ran before.
