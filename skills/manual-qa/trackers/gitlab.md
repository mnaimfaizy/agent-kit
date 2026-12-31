# GitLab (manual-qa)

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help alone: no `manual-qa` run has been recorded on GitLab, and no command below has been run against a GitLab instance.
- **Facts from:** docs.gitlab.com (REST API for merge requests, issues and notes), and the `glab api` help; read again for this file.

Every command runs from the repository root, with `glab` signed in: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab. Inside a clone `glab api` sends each request to the remote's own host and fills `:id` with the project's id. `glab api` has no `--jq`: pipe its output to `jq`, and with `--paginate --output ndjson` each item of every page is one JSON line.

GitLab numbers issues and merge requests apart: the number is the `iid`. Where this skill says pull request, it is a merge request: `<pr>` below is its `iid`, `<subject>` the subject issue's, `<planIssue>` the plan's tracker issue. Everything here works on GitLab Free. Without `glab` access (`glab auth status` fails), say so: the report file is the result.

Run each command below with `set -o pipefail`, so that a `glab` read that fails fails the whole pipe: its empty output is never a complete list, a passing check or a head that matches. A failed read of the merge request is no check of the build, and a failed read of the notes posts nothing.

No posted note or issue description has a line that starts with `/`, after any spaces: GitLab runs such a line as a quick action, on create and on edit, and removes it from the text. Indenting does not help; reword the line. Before any file is sent, run `node "<skill>/note.mjs" check <file>`: exit 0 sends, exit 1 prints the lines to reword. The plan issue's new body is checked too.

### `find-pull-request`

```bash
set -o pipefail
glab api "projects/:id/merge_requests/<pr>" | jq '{headRefOid: .sha, state, baseRefName: .target_branch}'
```

A read that exits non-zero is no answer: the build is unchecked, never matched, and nothing is read as a head that agrees. `state` is `opened`, `merged` or `closed`, not GitHub's words, and `baseRefName` is the merge request's target branch, which is not always the default branch: the Before pass's merge-base is taken against it.

### `subject-labels`

```bash
set -o pipefail
glab api "projects/:id/issues/<subject>" | jq -r '.labels[]'
```

### `viewer`

```bash
set -o pipefail
glab api user | jq -r .username
```

### `read-comments`

The merge request's notes, oldest first, system notes left out (GitLab lists them in the same list), each as `{id, body, user}`, the shape `report.mjs find` reads. Only the person's own note is edited, whatever the role of whoever runs this: a Maintainer can edit another's note, and `find` never offers one.

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests/<pr>/notes?sort=asc&order_by=created_at&per_page=100" | jq -c 'select(.system | not) | {id, body, user: .author.username}'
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

A failed read, or an issue with no description, exits non-zero (`jq -e`), and prints nothing: no body is written on it.

```bash
set -o pipefail
glab api "projects/:id/issues/<planIssue>" | jq -re '.description // empty'
```

### `write-plan-issue`

```bash
glab api -X PUT "projects/:id/issues/<planIssue>" -F description=@"<tmp>/issue-new.md"
```

### `upload-evidence`

Not done on GitLab: `run.evidence.upload` stays `none`, and `gh-release:<tag>` with `plan.tracker: gitlab` is a problem `adapter.mjs` names with its line. The evidence stays in `working_dir`, and the run says so: _uploads are not supported on GitLab_.

## Check before use

- Whether `-F body=@<file>` reads a file on every `glab` version in use.
- Everything in this file has been run against a saved output and a stub `glab` only, never against a GitLab instance: the report's **Build check:** says `verified by glab` there.
- Whether `glab api --paginate --output ndjson` stops with a non-zero exit when a later page fails, since `pipefail` only sees that.
- Whether a system note always has `system: true`, and a user's note never has it.
- Whether a note's line that starts with `/` after other markup, such as `> /`, runs as a quick action: the check refuses only a line that starts with `/` after spaces.
