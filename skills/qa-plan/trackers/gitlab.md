# GitLab (qa-plan)

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help alone: no `qa-plan` run has been recorded on GitLab, and no command below has been run against a GitLab instance.
- **Facts from:** docs.gitlab.com (REST API for merge requests, issues and notes), and the `glab api` help.

Every command runs from the repository root, with `glab` signed in: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab. Inside a clone `glab api` sends each request to the remote's own host and fills `:id` with the project's id. `glab api` has no `--jq`: pipe its output to `jq`, and with `--paginate --output ndjson` each item of every page is one JSON line.

GitLab numbers issues and merge requests apart, each from 1 per project: the number is the `iid`. Where this skill says pull request, it is a merge request: `<pr>` below is its `iid`, `<n>` the subject issue's `iid`, `<m>` the plan issue's. Everything here works on GitLab Free. Commands run in `bash`, with `jq`.

Run each command below with `set -o pipefail` (the ones that read for a write or a claim carry it), so that a `glab` read that fails fails the whole pipe: its empty output is never a complete list, an absent merge request or a passing check. Each read that decides a write or a claim says below what its failure means; none is read as an empty list.

No posted note or issue description has a line that starts with `/`, after any spaces: GitLab runs such a line as a quick action, on create and on edit, and removes it from the text. Indenting does not help; reword the line. Before any file is sent, run `node "<skill>/note.mjs" check <file>`: exit 0 sends, exit 1 prints the lines to reword.

### `find-pull-request`

The current branch's open merge request, from `git branch --show-current`:

```bash
set -o pipefail
glab api "projects/:id/merge_requests?source_branch=<branch>&state=opened" | jq -c '.[] | {number: .iid, url: .web_url, state, isDraft: .draft, baseRefName: .target_branch, headRefName: .source_branch, headRefOid: .sha}'
```

A merge request the person named:

```bash
set -o pipefail
glab api "projects/:id/merge_requests/<pr>" | jq -c '{number: .iid, url: .web_url, state, isDraft: .draft, baseRefName: .target_branch, headRefName: .source_branch, headRefOid: .sha}'
```

`headRefOid` is the head commit, `baseRefName` the target branch. A read that exits non-zero is no answer: stop, say so, and never take it for a branch with no merge request, and never open one on it. Only a read that exits 0 and prints nothing, from the first command, means the branch has no open merge request. The issues it closes:

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests/<pr>/closes_issues?per_page=100" | jq -sc '[.[] | {number: .iid}]'
```

GitLab lists 20 at a time, so every page is read. A read that fails exits non-zero, and whatever it printed is no list: stop, and ask the person for the issue; it is never read as a merge request that closes nothing. GitLab closes an issue only on a merge into the default branch, so for another target branch this list can be empty whatever the description says. Then read the description for a closing word; a description that cannot be read is the same stop.

```bash
set -o pipefail
glab api "projects/:id/merge_requests/<pr>" | jq -c '[(.description // "") | match("\\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):? +(?:issues? +)?#[0-9]+(?:(?: *,? +and +| *,? *)#[0-9]+)*"; "gi") | .string | match("#([0-9]+)"; "g") | .captures[0].string | tonumber] | unique | map({number: .})'
```

The pattern is GitLab's closing pattern: a closing word, then a list of `#<n>` separated by a comma, spaces, `and` or `, and`, as in `Closes #12, #13 and #14`, `Closes #12, and #13` or `Closes #12 #13`: the separators of GitLab's default `issue_closing_pattern`. Both print the issues as `[{"number": <n>}]`. Several: the person says which is the subject. None: the person names it. With no `glab`, ask the person for the merge request's URL and its issue.

### `open-pull-request`

Write the description to a file, from the branch's commits and the issue it closes, and run `node "<skill>/note.mjs" check <file>` on it: GitLab runs a line that starts with `/` as a quick action, and a description built from the commit messages is never checked. Exit 1 sends nothing. Then create the merge request as a draft, from the current branch, into the base branch step 1 chose:

```bash
glab api -X POST "projects/:id/merge_requests" -F "source_branch=<branch>" -F "target_branch=<base>" -F "title=Draft: <title>" -F description=@<file>
```

It prints the merge request. A command that fails opens nothing: say so, and open no second one before reading whether the first exists (`find-pull-request`).

### `child-issues`

GitLab Free has no sub-issues: report none, so the branch's commits are the breakdown. A related link (`projects/:id/issues/<n>/links`) is not a child, and is not read here.

### `pull-checks`

The merge request's newest pipeline, then its jobs and, through each bridge, the jobs of its child pipelines, one check each:

```bash
set -o pipefail
state='{name: ($p + .name), state: (if .status == "success" then "pass" elif .status == "failed" and .allow_failure then "pass" elif .status == "failed" then "fail" elif .status == "canceled" then "cancel" elif .status == "skipped" or (.status == "manual" and .allow_failure) then "skipping" else "pending" end)}'
checks() { # <pipeline id> <name prefix>
  local bridges bridge child name
  glab api --paginate --output ndjson "projects/:id/pipelines/$1/jobs?per_page=100" | jq -c --arg p "$2" "$state" || return 1
  bridges="$(glab api --paginate --output ndjson "projects/:id/pipelines/$1/bridges?per_page=100")" || return 1
  while read -r bridge; do
    [ -n "$bridge" ] || continue
    printf '%s\n' "$bridge" | jq -c --arg p "$2" "$state" || return 1
    child="$(printf '%s\n' "$bridge" | jq -r '.downstream_pipeline.id // empty')" || return 1
    name="$(printf '%s\n' "$bridge" | jq -r .name)" || return 1
    [ -z "$child" ] || checks "$child" "$2$name / " || return 1
  done <<< "$bridges"
}
newest="$(glab api "projects/:id/merge_requests/<pr>/pipelines?per_page=1" | jq -r '.[0] // empty | [.id, .sha, (.ref // "")] | @tsv')" || exit 1
pipeline=
if [ -n "$newest" ]; then
  IFS=$'\t' read -r id psha pref <<< "$newest"
  if [ "$psha" = "<head>" ]; then pipeline="$id"
  elif [[ "$pref" == */merge ]]; then
    parents="$(glab api "projects/:id/repository/commits/$psha" | jq -r '.parent_ids[]')" || exit 1
    ! grep -qx "<head>" <<< "$parents" || pipeline="$id"
  fi
fi
[ -z "$pipeline" ] || { checked="$(checks "$pipeline" "")" || exit 1; [ -z "$checked" ] || printf '%s\n' "$checked"; }
```

A job is a check: its `name` is the check's, a child pipeline's job is named `<bridge name> / <job name>`, and its `status` maps to `pass` (`success`, or `failed` with `allow_failure`), `fail` (`failed`), `cancel` (`canceled`: it says nothing about the code, and is never a failure or a red herring), `skipping` (`skipped`, or `manual` with `allow_failure`) or `pending` (`created`, `pending`, `running`, a `manual` job that is not allowed to fail, which holds the pipeline until a person starts it, and the rest). No output and exit 0: the merge request has no pipeline for `<head>`, the plan's head commit. The newest pipeline counts only when it is the head's: its `sha` is the head, or its `ref` ends in `/merge` (a merged results pipeline, on a temporary merge commit) and that commit's `parent_ids` hold the head. Right after a push the newest pipeline can still be an older head's: it is left out, and the plan says CI has no result for the head, claiming nothing from it. A command that fails, a later page and a child pipeline's read included, exits non-zero and prints no check at all: the list is unread, never empty. Say so in the plan, and make no claim from CI. Only the merge request's newest pipeline is read: another pipeline of the same head, such as a branch pipeline beside a merge request pipeline, is not, and the plan says the list may be partial when the project runs both.

### `viewer`

```bash
set -o pipefail
glab api user | jq -r .username
```

A read that fails is no login: stop, and treat no note as the person's own.

### `read-comments`

The merge request's notes, oldest first, system notes left out: GitLab lists notes newest first unless asked, and `report.mjs find` takes the first note of its own as the oldest.

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests/<pr>/notes?sort=asc&order_by=created_at&per_page=100" | jq -c 'select(.system | not) | {id, body, user: .author.username}'
```

A read that fails is no list of notes, and its empty output is not a merge request with no plan note: post nothing, say so, and stop this step.

### `find-plan-issue`

In this order, each printing the issue's number and body:

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/issues?state=all&labels=<label>&per_page=100" | jq -c '{number: .iid, body: .description}'
glab api --paginate --output ndjson "projects/:id/issues?state=all&in=description&search=qa-plan+subject" | jq -c '{number: .iid, body: .description}'
```

A read that fails is no list: it is never "none found". Create nothing then, say so, and stop this step, so that a failed read never makes a second plan issue.

### `write-plan-issue`

Edit the issue found:

```bash
glab api -X PUT "projects/:id/issues/<m>" -F description=@<plan>
```

Create one only when none is found, with each read above having succeeded:

```bash
glab api -X POST "projects/:id/issues" -F "title=QA Plan: #<n> <title>" -F description=@<plan> -F "labels=<label>"
```

### `post-comment`

```bash
glab api -X POST "projects/:id/merge_requests/<pr>/notes" -F body=@<file>
```

### `read-comment`

```bash
set -o pipefail
glab api "projects/:id/merge_requests/<pr>/notes/<id>" | jq -r .body
```

A read that fails is no body: edit nothing from it.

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
- Whether the temporary merge commit of a merged results pipeline lists the head among its `parent_ids` at `repository/commits/<sha>`.
- Whether `merge_requests/<pr>/pipelines` lists the newest pipeline first, and that a bridge's `downstream_pipeline` carries the child pipeline's `id`. Only the merge request's newest pipeline is read, with its child pipelines; a branch pipeline of the same head is not.
- Whether a GitLab that has dropped the deprecated `bridges` route (documented as replaced by `trigger_jobs` from 19.2) answers `404`: the read then fails, and the plan says CI is unread.
- Whether `title=Draft: …` makes a draft on every GitLab version in use, and whether `glab api` sends `-F description=@<file>` as the file's text.
- Child items: GitLab Free's work-item tasks are not read as children.
- Whether a note's line that starts with `/` after other markup, such as `> /`, runs as a quick action: the check refuses only a line that starts with `/` after spaces.
- Whether the instance keeps GitLab's default closing pattern: a self-managed administrator can change it, and the `jq` pattern here is the default one.
