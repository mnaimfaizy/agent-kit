# GitLab (qa-plan)

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help alone: no `qa-plan` run has been recorded on GitLab, and no command below has been run against a GitLab instance.
- **Facts from:** docs.gitlab.com (REST API for merge requests, issues and notes), and the `glab api` help.

Every command runs from the repository root, with `glab` signed in: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab. Inside a clone `glab api` sends each request to the remote's own host and fills `:id` with the project's id. `glab api` has no `--jq`: pipe its output to `jq`, and with `--paginate --output ndjson` each item of every page is one JSON line.

GitLab numbers issues and merge requests apart, each from 1 per project: the number is the `iid`. Where this skill says pull request, it is a merge request: `<pr>` below is its `iid`, `<n>` the subject issue's `iid`, `<m>` the plan issue's. Everything here works on GitLab Free.

No posted note or issue description has a line that starts with `/`, after any spaces: GitLab runs such a line as a quick action, on create and on edit, and removes it from the text. Indenting does not help; reword the line. Before any file is sent, run `node "<skill>/note.mjs" check <file>`: exit 0 sends, exit 1 prints the lines to reword.

### `find-pull-request`

The current branch's open merge request, from `git branch --show-current`:

```bash
glab api "projects/:id/merge_requests?source_branch=<branch>&state=opened" | jq -c '.[] | {number: .iid, url: .web_url, state, isDraft: .draft, baseRefName: .target_branch, headRefName: .source_branch, headRefOid: .sha}'
```

A merge request the person named:

```bash
glab api "projects/:id/merge_requests/<pr>" | jq -c '{number: .iid, url: .web_url, state, isDraft: .draft, baseRefName: .target_branch, headRefName: .source_branch, headRefOid: .sha}'
```

`headRefOid` is the head commit, `baseRefName` the target branch. No output from the first: the branch has no open merge request. The issues it closes:

```bash
glab api "projects/:id/merge_requests/<pr>/closes_issues" | jq -c '[.[] | {number: .iid}]'
```

GitLab closes an issue only on a merge into the default branch, so for another target branch this list can be empty whatever the description says. Then read the description for a closing word.

```bash
glab api "projects/:id/merge_requests/<pr>" | jq -c '[(.description // "") | match("\\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):? +(?:issues? +)?#[0-9]+(?:(?: *,? +and +| *,? *)#[0-9]+)*"; "gi") | .string | match("#([0-9]+)"; "g") | .captures[0].string | tonumber] | unique | map({number: .})'
```

The pattern is GitLab's closing pattern: a closing word, then a list of `#<n>` separated by a comma, spaces, `and` or `, and`, as in `Closes #12, #13 and #14`, `Closes #12, and #13` or `Closes #12 #13`: the separators of GitLab's default `issue_closing_pattern`. Both print the issues as `[{"number": <n>}]`. Several: the person says which is the subject. None: the person names it. With no `glab`, ask the person for the merge request's URL and its issue.

### `open-pull-request`

```bash
glab mr create --draft --fill
```

### `child-issues`

GitLab Free has no sub-issues: report none, so the branch's commits are the breakdown. A related link (`projects/:id/issues/<n>/links`) is not a child, and is not read here.

### `pull-checks`

The merge request's newest pipeline, then its jobs, one per check:

```bash
glab api "projects/:id/merge_requests/<pr>/pipelines" | jq -r '.[0].id // empty'
```

```bash
glab api --paginate --output ndjson "projects/:id/pipelines/<pipeline id>/jobs?per_page=100" | jq -c '{name, state: (if .status == "success" then "pass" elif .status == "failed" and .allow_failure then "pass" elif .status == "failed" then "fail" elif .status == "canceled" then "cancel" elif .status == "skipped" or .status == "manual" then "skipping" else "pending" end)}'
```

A job is a check: its `name` is the check's, and its `status` maps to `pass` (`success`, or `failed` with `allow_failure`), `fail` (`failed`), `cancel` (`canceled`: it says nothing about the code, and is never a failure or a red herring), `skipping` (`skipped`, `manual`) or `pending` (`created`, `pending`, `running` and the rest). No output from the first: the merge request has no pipeline.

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

- Whether `-F body=@<file>` and `-F description=@<file>` read a file on every `glab` version in use.
- Whether `closes_issues` lists the issues a description closes before the merge request merges.
- Whether `sha` in the list of merge requests is the head commit on every GitLab version in use.
- Whether a pipeline for a merge request is the one listed first, and how a child pipeline's jobs stand in for checks: only the jobs of the newest listed pipeline are read.
- Child items: GitLab Free's work-item tasks are not read as children.
- Whether a note's line that starts with `/` after other markup, such as `> /`, runs as a quick action: the check refuses only a line that starts with `/` after spaces.
- Whether the instance keeps GitLab's default closing pattern: a self-managed administrator can change it, and the `jq` pattern here is the default one.
