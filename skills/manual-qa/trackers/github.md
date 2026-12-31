# GitHub (manual-qa)

- **Id:** `github`
- **Support Level:** `verified`. These are the commands `manual-qa` has always run on GitHub, moved here without change.
- **Facts from:** the `gh` CLI, as `manual-qa`'s steps used it before this file existed.

Every command runs from the repository root, with `gh` signed in. `<pr>` is the pull request's number, `<subject>` the subject issue's, `<planIssue>` the plan's tracker issue. A posted note is written to a file in the system's temporary directory and passed by file. Without `gh` access, say so: the report file is the result.

### `find-pull-request`

```bash
gh pr view <pr> --json headRefOid,state
gh pr view <pr> --json baseRefName
```

The first gives the head commit and state (step 3); the second the base branch (the Before pass).

### `subject-labels`

```bash
gh issue view <subject> --json labels --jq '.labels[].name'
```

### `viewer`

```bash
gh api user --jq .login
```

### `read-comments`

```bash
gh api --paginate "repos/{owner}/{repo}/issues/<pr>/comments" --jq '.[] | {id, body, user: .user.login}'
```

### `post-comment`

```bash
gh pr comment <pr> --body-file "<tmp>/comment.md"
```

### `edit-comment`

```bash
gh api -X PATCH "repos/{owner}/{repo}/issues/comments/<id>" -F body=@<tmp>/comment.md
```

### `read-plan-issue`

```bash
gh issue view <planIssue> --json body --jq .body
```

### `write-plan-issue`

```bash
gh api -X PATCH "repos/{owner}/{repo}/issues/<planIssue>" -F "body=@<tmp>/issue-new.md"
```

### `upload-evidence`

`run.evidence.upload: gh-release:<tag>`: the repository's visibility (`gh repo view --json visibility,nameWithOwner`), the release's state (`gh release view <tag> --json isPrerelease --jq .isPrerelease`), its creation (`gh release create <tag> --prerelease --title "QA Artifacts" --notes "QA Artifacts uploaded by manual-qa. Not a release of the software."`) and each file's upload (`gh release upload <tag> "<tmp>/<asset>" --clobber`). Step 10 gives the rules.

## Check before use

None: each command is the one `manual-qa` ran before.
