# GitLab (qa-plan)

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help alone: no `qa-plan` run has been recorded on GitLab, and no command below has been run against a GitLab instance.
- **Facts from:** docs.gitlab.com (REST API for merge requests, issues and notes), and the `glab api` help; the same sources as the orchestrate skill's GitLab tracker file, read again for this file.

Every command runs from the repository root, with `glab` signed in: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab. Inside a clone `glab api` sends each request to the remote's own host and fills `:id` with the project's id. `glab api` has no `--jq`: pipe its output to `jq`, and with `--paginate --output ndjson` each item of every page is one JSON line.

GitLab numbers issues and merge requests apart, each from 1 per project: the number is the `iid`. Where this skill says pull request, it is a merge request: `<pr>` below is its `iid`, `<n>` the subject issue's `iid`, `<m>` the plan issue's. Everything here works on GitLab Free.

No posted note has a line that starts with `/`: GitLab runs such a line as a quick action. Indent or reword such a line before it goes in a file.

### `find-pull-request`

```bash
glab api "projects/:id/merge_requests?source_branch=<branch>&state=opened"
glab api "projects/:id/merge_requests/<pr>"
glab api "projects/:id/merge_requests/<pr>/closes_issues"
```

The first finds the merge request for the current branch; the second reads one the person named. Read `iid`, `web_url`, `state`, `draft`, `target_branch` (the base), `source_branch` and `sha` (the head commit). The third lists the issues it closes: each one's `iid`.

### `open-pull-request`

```bash
glab mr create --draft --fill
```

### `child-issues`

Left to #1230: how to read an issue's children on GitLab Free. Until then, report none, so the branch's commits are the breakdown.

### `pull-checks`

```bash
glab api "projects/:id/merge_requests/<pr>/pipelines"
```

Then the latest pipeline's jobs: `glab api "projects/:id/pipelines/<pipeline id>/jobs"`. Left to #1230: how a job maps to a check.

### `viewer`

```bash
glab api user | jq -r .username
```

### `read-comments`

```bash
glab api --paginate --output ndjson "projects/:id/merge_requests/<pr>/notes" | jq -c 'select(.system | not) | {id, body, user: .author.username}'
```

### `find-plan-issue`

In this order, each printing the issue's number and body:

```bash
glab api --paginate --output ndjson "projects/:id/issues?state=all&labels=<label>&per_page=100" | jq -c '{number: .iid, body: .description}'
glab api --paginate --output ndjson "projects/:id/issues?state=all&in=description&search=qa-plan+subject" | jq -c '{number: .iid, body: .description}'
```

### `write-plan-issue`

Edit the issue found:

```bash
glab api -X PUT "projects/:id/issues/<m>" -F description=@<plan>
```

Create one only when none is found:

```bash
glab api -X POST "projects/:id/issues" -F "title=QA Plan: #<n> <title>" -F description=@<plan> -F "labels=<label>"
```

### `post-comment`

```bash
glab api -X POST "projects/:id/merge_requests/<pr>/notes" -F body=@<file>
```

### `read-comment`

```bash
glab api "projects/:id/merge_requests/<pr>/notes/<id>" | jq -r .body
```

### `edit-comment`

```bash
glab api -X PUT "projects/:id/merge_requests/<pr>/notes/<id>" -F body=@<file>
```

### `comment-url`

The merge request's `web_url`, then `#note_<id>`.

## Check before use

- Whether `-F body=@<file>` reads a file on every `glab` version in use.
- Whether `closes_issues` lists the issues a description closes before the merge request merges.
- Child issues, and how a pipeline job stands in for a check: #1230.
