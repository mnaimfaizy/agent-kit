# GitLab (manual-qa)

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help alone: no `manual-qa` run has been recorded on GitLab, and no command below has been run against a GitLab instance.
- **Facts from:** docs.gitlab.com (REST API for merge requests, issues and notes), and the `glab api` help; the same sources as the orchestrate skill's GitLab tracker file, read again for this file.

Every command runs from the repository root, with `glab` signed in: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab. Inside a clone `glab api` sends each request to the remote's own host and fills `:id` with the project's id. `glab api` has no `--jq`: pipe its output to `jq`, and with `--paginate --output ndjson` each item of every page is one JSON line.

GitLab numbers issues and merge requests apart: the number is the `iid`. Where this skill says pull request, it is a merge request: `<pr>` below is its `iid`, `<subject>` the subject issue's, `<planIssue>` the plan's tracker issue. Everything here works on GitLab Free. Without `glab` access (`glab auth status` fails), say so: the report file is the result.

No posted note has a line that starts with `/`: GitLab runs such a line as a quick action. Indent or reword such a line before it goes in a file.

### `find-pull-request`

```bash
glab api "projects/:id/merge_requests/<pr>" | jq '{headRefOid: .sha, state, baseRefName: .target_branch}'
```

`state` is `opened`, `merged` or `closed`, not GitHub's words.

### `subject-labels`

```bash
glab api "projects/:id/issues/<subject>" | jq -r '.labels[]'
```

### `viewer`

```bash
glab api user | jq -r .username
```

### `read-comments`

```bash
glab api --paginate --output ndjson "projects/:id/merge_requests/<pr>/notes" | jq -c 'select(.system | not) | {id, body, user: .author.username}'
```

### `post-comment`

```bash
glab api -X POST "projects/:id/merge_requests/<pr>/notes" -F body=@"<tmp>/comment.md"
```

### `edit-comment`

```bash
glab api -X PUT "projects/:id/merge_requests/<pr>/notes/<id>" -F body=@"<tmp>/comment.md"
```

### `read-plan-issue`

```bash
glab api "projects/:id/issues/<planIssue>" | jq -r .description
```

### `write-plan-issue`

```bash
glab api -X PUT "projects/:id/issues/<planIssue>" -F description=@"<tmp>/issue-new.md"
```

### `upload-evidence`

Not done on GitLab: `run.evidence.upload` stays `none`, and `gh-release:<tag>` with `plan.tracker: gitlab` is a problem `adapter.mjs` names with its line. The evidence stays in `working_dir`.

## Check before use

- Whether `-F body=@<file>` reads a file on every `glab` version in use.
- Everything in #1231: running these against GitLab, and the report's wording on GitLab (`verified by gh` has no GitLab form yet).
