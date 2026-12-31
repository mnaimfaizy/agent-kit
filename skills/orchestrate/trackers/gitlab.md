# GitLab

- **Id:** `gitlab`
- **Support Level:** `documented`. Written from GitLab's documentation and `glab`'s help, with the read-only checks of 2026-12-31 below: no Team Run has been recorded on GitLab yet, and the merge request operations have not been run against a GitLab instance. The first Team Run that reaches its close-out on GitLab moves it, citing its Activity Logs.
- **Facts from:** docs.gitlab.com (REST API for issues, notes, issue links, labels, merge requests and projects; user docs for linked issues, labels, quick actions and permissions; GitLab.com and self-managed rate limits), read on 2026-11-19 for Agent-kit's research in [#304](https://github.com/mnaimfaizy/agent-kit/issues/304); and the `glab` CLI, version 1.116.0, its `glab api` help read on 2026-11-19. GitLab's REST API for merge requests (its `detailed_merge_status` values, `sha`, `target_branch`), for discussions (`resolvable`, `resolved`) and for projects (`merge_method`), and its merge methods, read on 2026-12-31. Read-only checks with `glab`, on 2026-12-31, against a private gitlab.com project: `spec-tickets` (`iids[]` returns tickets of type Task too), `blockers` (the native `is_blocked_by` link type), `labels`, `public`, and `merged`, where `closed_by` still lists a merge request after its merge, with `state` `merged`. GitLab's REST API for pipelines (listing a commit's pipelines with `sha`, leaving child pipelines out unless `source` is `parent_pipeline`) and for jobs (the jobs of a pipeline, retried ones only with `include_retried`, the `bridges` route and its `downstream_pipeline`, the job status values), read on 2026-12-31. GitLab's documentation of merged results pipelines (they run on a temporary merged commit, in Premium and Ultimate), read on 2026-12-31.

Every command runs from the repository root, with `glab` signed in as the teammate: `glab auth login`, or `glab auth login --hostname <host>` for a self-hosted GitLab, which the config's `tracker: gitlab` pin names ([CONFIG.md](../CONFIG.md#tracker)). Inside a clone, `glab api` sends each request to the remote's own host and fills `:id` with the project's id, so no command names the host or the project. `glab api` has no `--jq`: its output is piped to `jq`, and with `--paginate --output ndjson` each item of every page comes out as one JSON line, so no page is lost.

GitLab numbers issues and merge requests apart, each from 1 per project: in the API both are the `iid`. `<n>` below is an issue's `iid` and `<mr>` a merge request's.

Run each read below with `set -o pipefail` (each block carries it): a `glab` read that fails fails the whole pipe, and its empty output is never an empty list, an absent row, a ticket with no blocker or a merge request with no thread. Say so, and count the claim as unchecked, or the write that depended on it as not made.

Everything here works on GitLab Free. Where a Premium feature would add something, the operation says what Free does instead; a Team Run never needs one.

## Writing the row on GitLab

The row ([TEAM.md](../TEAM.md#the-row)) is written as TEAM.md gives it, with two differences that GitLab's references need:

- **A merge request is `!<mr>`.** On GitLab `#<n>` links an issue, so where the row writes a pull request, `#<pr>`, write `!<mr>`: in the **Pull request** and **Conflicts with** lines, the headline and the milestones. A blocker in **Parked on** is an issue, and stays `#<n>`.
- **No line starts with `/`, after any spaces.** GitLab runs such a line of a note as a quick action, on create and on edit, and removes it from the note ([below](#write-row)). TEAM.md's form never starts a line with a value, and `write-row` checks the file before it sends it.

GitLab renders `<sub>` and hides the `<!-- … -->` marker, as GitHub does; **check before use**.

## Operations

### `viewer`

```bash
set -o pipefail
glab api user | jq -r .username
```

The signed-in user's username. A ticket is this teammate's when its only assignee has this username. On GitLab Free an issue has at most one assignee, so "needs one assignee" arises only on Premium.

### `spec-tickets`

```bash
set -o pipefail
glab api projects/:id/issues/<spec> | jq -r .description
glab api "projects/:id/issues?iids[]=<n>&iids[]=<n>&per_page=100" | jq -c '.[] | {iid, title, state, assignees: [.assignees[].username], labels}'
```

GitLab Free has no sub-issues: an issue's child items there are tasks, and an epic, which holds issues, is Premium. So a spec on GitLab lists its tickets as a task list in its description, one item per ticket, each starting with the ticket's reference: `- [ ] #<n>` (or `- [x] #<n>` once done). The first command reads the description; take the `#<n>` that opens each task-list item, in order, and nothing else in it. The second reads those tickets, up to 100 per call: one JSON line each, with its `iid`, `title`, `state` (`opened` or `closed`), its assignees' usernames, and `labels`, a list of names. A reference to another project (`group/project#<n>`) is outside the spec. A task-list item whose ticket the second command does not return cannot be read: SPEC.md's Decision Request for an edge to an issue that cannot be read. To re-read one ticket's assignees just before a row or label write ([TEAM.md](../TEAM.md#who-writes)), run the second command with that ticket's `iid` alone. Agent-kit chose this convention while building the Team Run ([#314](https://github.com/mnaimfaizy/agent-kit/issues/314)); it follows the task-list fallback that Agent-kit's [`docs/agents/issue-tracker.md`](https://github.com/mnaimfaizy/agent-kit/blob/main/docs/agents/issue-tracker.md) gives for a parent without sub-issues. A Team Run on GitLab reads the spec's tickets here, and plans the Tickets shape when this lists any ([TEAM.md](../TEAM.md#whose-tickets)). **Check before use** ([below](#check-before-use)).

### `blockers`

```bash
set -o pipefail
glab api --paginate --output ndjson projects/:id/issues/<n>/links | jq -c 'select(.link_type == "is_blocked_by") | {iid, state, project_id}'
glab api projects/:id/issues/<n> | jq -r .description
```

The first lists ticket `<n>`'s native blocking links: each issue that blocks it, from the ticket's side, has `link_type` `is_blocked_by`. Blocking links ("blocks", "is blocked by") are Premium; on GitLab Free there are none, and the first command prints nothing. A blocker with another `project_id` than the ticket's is outside the spec.

The second reads the ticket's description. On Free, and beside native links on Premium, its blockers are listed in a line at the top of it, `Blocked by: #<n>, #<n>`: its first line, blank lines skipped, when it starts with `Blocked by:`, each `#<n>` in it an issue of this project. A blocker named both ways counts once. Neither form gives a blocker's merged state: that is the `merged` operation's.

### `merged`

```bash
set -o pipefail
glab api --paginate --output ndjson projects/:id/issues/<n>/closed_by | jq -c '{iid, state, merged_at}'
```

The merge requests that close issue `<n>`, each with its `iid`, its `state` (`opened`, `closed`, `locked` or `merged`) and `merged_at`. The ticket's merge request is merged when one of them has `state` `merged`. Read it here, not from the issue closing: GitLab clears a blocking link when the blocker issue closes, and an issue can be closed by hand, or by a merge into a branch other than the default. A closed ticket with no merged merge request is not merged: it is a question for the human, not a cleared blocker. This also lists each ticket's open merge requests, `state` `opened`, for the check against a teammate's branch ([TEAM.md](../TEAM.md#conflicts-with-a-teammates-branch)).

`closed_by` is for a Base branch that is the default branch: GitLab closes an issue only on a merge there. For any other, read the merge requests into the Base branch, its name URL-encoded, and keep each whose description closes ticket `<n>`:

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests?target_branch=<base>&state=all&per_page=100" \
  | jq -c 'select((.description // "") | [match("\\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):? +(?:issues? +)?#[0-9]+(?:(?: *,? +and +| *,? *)#[0-9]+)*"; "gi") | .string | match("#([0-9]+)"; "g") | .captures[0].string | tonumber] | any(. == <n>)) | {iid, state, merged_at}'
```

One merged into another branch is not listed, and does not count. A command that fails is no list: say so, and never read its empty output as a ticket with no merge request. The closing words are GitLab's own `issue_closing_pattern`, the same as `qa-plan` reads: a closing word (`close`, `closes`, `closed`, `closing`, `fix`, `fixes`, `fixed`, `fixing`, `resolve`, `resolves`, `resolved`, `resolving`, `implement`, `implements`, `implemented`, `implementing`), an optional colon, an optional `issue` or `issues`, then `#<n>` and more of them, separated by a comma, spaces, `and` or `, and`: `Closes #12, #13`, `Closes #12 and #13`, `Fixes #12, and #13`. Ticket `<n>` counts when its number is one of the numbers in such a list, as a whole number: `#130` is not `#13`. **Check before use** ([below](#check-before-use)).

### `public`

```bash
set -o pipefail
glab api projects/:id | jq -r .visibility
```

`public` means anyone can read the project's issues, so a Shared Board row is on the open web. `internal` means every signed-in user of that GitLab instance can read them, which is not the open web; the Dispatch Plan's public line is for `public` only. `private` is readable only by the project's members.

### `labels`

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/labels?include_ancestor_groups=true&per_page=100" | jq -r .name
```

Every label the project's issues can carry: its own and its groups'. A group label with a state label's name counts as present.

### `create-label`

```bash
glab api projects/:id/labels -f name="<name>" -f color="#6699cc" -f description="orchestrate Team Run state"
```

Creates one plain project label; GitLab requires a `color`. It is a write as the human: made only on the yes to the Dispatch Plan's one ask for the missing state labels ([TEAM.md](../TEAM.md#missing-state-labels)), never as a routine write. It needs the Planner role or higher in the project (Reporter before GitLab 17.7); a refusal is shown to the human as `glab` printed it. A name with `::` is a scoped label on Premium and a plain one on Free; the default `team.labels` have none.

### `row`

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/issues/<n>/notes?sort=asc&order_by=created_at&per_page=100" | jq -c 'select((.system | not) and (.body | contains("<!-- orchestrate:shared-board-row "))) | {id, author: .author.username, updated_at, body}'
```

One JSON object per line, for the row notes on ticket `<n>`, oldest first: each note that is not a system note (GitLab's own "added label" and "mentioned in" lines) and whose body carries the hidden marker `<!-- orchestrate:shared-board-row `, with its note `id`, its `author`'s username, its `updated_at` and its `body`. The marker's own `ticket`, `run` and `author` fields are read from the body ([TEAM.md](../TEAM.md#the-row)). No output means the ticket has no row yet.

### `write-row`

```bash
set -o pipefail
grep -nE '^[[:space:]]*/' <file>
glab api projects/:id/issues/<n>/notes -F body=@<file> | jq .id
glab api -X PUT projects/:id/issues/<n>/notes/<id> -F body=@<file> | jq .id
```

The first checks the row in `<file>`, as written in the run folder: it must print nothing. A line it prints starts with `/`, which GitLab would run as a quick action on the ticket (`/close`, `/assign`, `/label`) and remove from the note: that row is not sent, and the failure is logged as a failed write ([TEAM.md](../TEAM.md#when-a-row-is-written)), with the line. The second creates ticket `<n>`'s row note from `<file>` and prints the new note's id: record it on the board. The third edits the row note `<id>` in place. `-F body=@<file>` reads the value from the file, so the body is never quoted on the command line.

Each row is one note, written only by its author's Chief of Staff: TEAM.md's check of the assignee and of the marker's `run` and `author`, made before every write, is what keeps it so. GitLab does not: commenting needs the Guest role, and a teammate with Maintainer can edit anyone's note. GitLab strips carriage returns and trailing spaces from a note, so a `row` read back can differ from `<file>` in white space only; compare with the run folder's own copy, as TEAM.md says, never with the read-back. A refusal is logged as `glab` printed it, and the run goes on.

An edit of a note that was deleted fails with `404 Not found`: the row is re-created with the second command ([TEAM.md](../TEAM.md#a-persons-edits)).

### `set-state`

```bash
set -o pipefail
glab api -X PUT projects/:id/issues/<n> -f add_labels="<new>" -f remove_labels="<old>,<old>"
glab api projects/:id/issues/<n> | jq -r '.labels[]'
```

The first adds the label for the ticket's coarse state and removes each other state label it carries, in one edit; a label the ticket does not carry is not named, and with none to remove, `remove_labels` is left out. Each is a plain label: on Free labels are not exclusive, so the remove is what keeps the ticket at one state label. `add_labels` and `remove_labels` take names separated by commas, so a state label whose name has a comma cannot be set here: its write does not hold, as below. `config.mjs check` does not refuse such a name, and the default `team.labels` have none. The second reads the labels back. Setting a label on an existing issue needs the Planner role or higher (Reporter before 17.7), or the ticket's own author; whether GitLab refuses the change or drops it silently for a Guest is not known, which is why the labels are read back: when the read-back does not show exactly the new state label among the six, each name compared ignoring case and spaces at either end, as `config.mjs` assumes GitLab compares label names (**check before use**), the label write did not hold, and the row note stays the record ([TEAM.md](../TEAM.md#states-and-labels)).

`add_labels` with a label the project does not have creates it, as a project label: a missing state label is never named here, so a label is never made without the human's yes.

### `close-ticket`

```bash
set -o pipefail
glab api projects/:id/issues/<n> | jq -r .state
glab api --paginate --output ndjson projects/:id/issues/<n>/notes | jq -r '.body | select(startswith("Merged into `"))'
glab api projects/:id/issues/<n>/notes -F body=@<file>
glab api -X PUT projects/:id/issues/<n> -f state_event=close
```

Only for a Base branch that is not the default branch ([TEAM.md](../TEAM.md#closing-a-merged-ticket)). The first two read whether ticket `<n>` is still open, and whether the note is there from an interrupted close: post it only when it is not. The note names the merge request as `!<mr>`, as the row does. A refusal is logged as `glab` printed it, and the run goes on.

### `pull-head`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq -c '{state, source_branch, sha}'
git fetch <remote> "refs/merge-requests/<mr>/head"
```

The first gives the merge request's `state`, its source branch and its head commit, `sha`. The second fetches that commit, from `<remote>`, the remote `check` reports in its `remote` field ([TEAM.md](../TEAM.md#find-the-tracker)), from a fork as well, since GitLab keeps every merge request's head under `refs/merge-requests/<mr>/head` in the target project, so `git merge-tree` can test-merge it against this teammate's branch. Read it only for a merge request whose `state` is `opened`.

### `pull-state`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq -c '{state, target_branch, sha, draft}'
```

The merge request's `state` (`opened`, `closed`, `locked` or `merged`), its target branch, `target_branch`, its head commit, `sha`, and whether it is a draft. A head other than the one a row was verified at is a push. A merge request whose `target_branch` is not the Base branch is not verified ([SKILL.md](../SKILL.md#7-verify-each-report)).

### `pull-closes`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq '(.description // "") | [match("\\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):? +(?:issues? +)?#[0-9]+(?:(?: *,? +and +| *,? *)#[0-9]+)*"; "gi") | .string | match("#([0-9]+)"; "g") | .captures[0].string | tonumber] | any(. == <n>)'
```

`true` when the merge request's description closes ticket `<n>`, by the closing words `merged` uses, in each form `merged` lists (`Closes #<n>`, `Closes #12, #<n>`, `Closes #12 and #<n>`). It reads the description, so it holds for a Base branch that is not the default branch too, where GitLab itself closes nothing. A command that fails prints no `true` or `false`: the claim is unchecked, never `false`.

### `pull-description`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq -re '.description // empty'
```

The merge request's description, as written: step 7 reads the Ruling lines in it. A merge request with no description, or a read that fails, exits non-zero and prints nothing: the claim is unchecked.

### `pull-closed-issues`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq -c '[(.description // "") | [match("\\b(?:clos(?:e[sd]?|ing)|fix(?:e[sd]|ing)?|resolv(?:e[sd]?|ing)|implement(?:s|ed|ing)?):? +(?:issues? +)?#[0-9]+(?:(?: *,? +and +| *,? *)#[0-9]+)*"; "gi") | .string | match("#([0-9]+)"; "g") | .captures[0].string | tonumber] | unique | .[] | {number: .}]'
```

The issues the merge request closes, as `[{"number": <n>}]`, read from the description by the closing words `merged` uses, so it holds for a Base branch that is not the default branch too. A command that fails is no list: say so, and never close nothing on its empty output. An issue of another project (`group/project#<n>`) is not in it.

### `pull-approvals`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr>/approvals | jq -c '[.approved_by[].user.username]'
```

The usernames of those who approved the merge request. An approving review exists when the list is not empty. A project with no approvals to read, or a read that fails (a `404`, a `403`, no `approved_by` in the answer), has none: the step says there is no approval to read, and never claims one. Reading approvals is not a Premium feature, though requiring them is; **check before use** ([below](#check-before-use)).

### `pull-merge-state`

```bash
set -o pipefail
glab api projects/:id/merge_requests/<mr> | jq -r .detailed_merge_status
```

`detailed_merge_status` gives one reason at a time, and it is not GitHub's `mergeStateStatus`: most of its values say why a merge cannot happen yet, for reasons other operations read. Each value GitLab documents gives one of three results:

| Value                            | Result      | Meaning                                                                                                                                   |
| -------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `approvals_syncing`              | `not-known` | The merge request's approvals are syncing: read it again.                                                                                 |
| `checking`                       | `not-known` | Git is still testing whether a valid merge is possible.                                                                                   |
| `ci_must_pass`                   | `no-change` | A pipeline must succeed before merge: the checks are read by their own operation.                                                         |
| `ci_still_running`               | `no-change` | A pipeline is running: the checks are read by their own operation.                                                                        |
| `commits_status`                 | `no-change` | The source branch should exist and have commits.                                                                                          |
| `conflict`                       | `no-change` | Conflicts: the check's own merge test finds them.                                                                                         |
| `discussions_not_resolved`       | `no-change` | Open threads: `pull-threads` reads them.                                                                                                  |
| `draft_status`                   | `no-change` | A draft. It can hide `need_rebase`: [read below](#a-draft-can-hide-a-branch-that-is-behind).                                              |
| `jira_association_missing`       | `no-change` | A Jira reference is required.                                                                                                             |
| `mergeable`                      | `no-change` | The branch can merge cleanly.                                                                                                             |
| `merge_request_blocked`          | `no-change` | Blocked by another merge request.                                                                                                         |
| `merge_time`                     | `no-change` | May not be merged until a set time.                                                                                                       |
| `need_rebase`                    | `behind`    | The merge request must be rebased: the project's merge method needs the source branch to contain the target's tip, and this one does not. |
| `not_approved`                   | `no-change` | Approval is required before merge.                                                                                                        |
| `not_open`                       | `no-change` | The merge request is not open: `pull-state` says which.                                                                                   |
| `preparing`                      | `not-known` | The merge request's diff is still being created.                                                                                          |
| `requested_changes`              | `no-change` | A reviewer has requested changes: `pull-threads` reads the threads.                                                                       |
| `security_policy_pipeline_check` | `no-change` | A security policy waits on the pipelines.                                                                                                 |
| `security_policy_violations`     | `no-change` | A security policy is not satisfied.                                                                                                       |
| `status_checks_must_pass`        | `no-change` | External status checks must pass.                                                                                                         |
| `unchecked`                      | `not-known` | Git has not yet tested whether a valid merge is possible.                                                                                 |
| `locked_paths`                   | `no-change` | Paths locked by another user.                                                                                                             |
| `locked_lfs_files`               | `no-change` | LFS files locked by another user.                                                                                                         |
| `title_regex`                    | `no-change` | The title does not match the project's regex.                                                                                             |

A value not in this table is `unrecognised`: the row is held, set back to `reported`, and the value is shown to the person as GitLab printed it. Nothing is guessed from it. GitLab's list was read on 2026-12-31 and can grow.

#### A draft can hide a branch that is behind

`orchestrate` opens drafts, and `draft_status` is then the one reason GitLab gives, so `need_rebase` cannot show. GitLab does not document the order it picks the one reason in, so any other `no-change` value can hide it too. For every `no-change` value, read whether the project needs the source branch to contain the target's tip, and whether it does:

```bash
set -o pipefail
glab api projects/:id | jq -r .merge_method
git merge-base --is-ancestor <tip> <head>
```

`merge_method` is `merge`, `rebase_merge` or `ff`. With `rebase_merge` or `ff`, a `<head>` that does not contain `<tip>` is `behind`, whatever the value said. With `merge`, or when `<head>` contains `<tip>`, the value stays `no-change`.

### `pull-threads`

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests/<mr>/discussions?per_page=100" | jq -c 'select(any(.notes[]; .resolvable and (.resolved | not))) | {id, author: .notes[0].author.username, body: .notes[0].body}'
```

One JSON line for each thread still open: a discussion with a note that can be resolved (`resolvable`) and is not (`resolved` false). Plain comments and system notes are not resolvable, so they are not listed. A thread an automatic reviewer opened counts like any other. A command that fails is no list, and its empty output is not "no open threads": say so, and count the claim as unchecked. `requested_changes` in `detailed_merge_status` says a reviewer has asked for changes; it is shown with the threads, since it can come with none.

### `pull-comments`

```bash
set -o pipefail
glab api --paginate --output ndjson "projects/:id/merge_requests/<mr>/notes?sort=asc&order_by=created_at&per_page=100" | jq -c 'select(.system | not) | {id, body, user: .author.username}'
```

One JSON line for each note of the merge request, oldest first, system notes left out (GitLab lists them among the others). Step 9 takes the one whose first line is `<!-- qa-report -->` and whose `user` is `viewer`'s username: a note by anyone else is not the QA Report, whatever its first line says, since `manual-qa` posts and edits only the signed-in user's own note. Of several such notes, take the oldest, the first in this list, which is the one `manual-qa` updates; none is no report. Save its `body` to a file and run `report.mjs summary` on it. A command that fails is no list, and its empty output is not a merge request with no QA Report: say so, and count the claim as unchecked.

### `commit-checks`

Run in `bash`, with `jq`:

```bash
set -o pipefail
row='{id, name: ($p + .name), status, web_url, allow_failure, pipeline_id: $r, source: $s}'
save() { # <pipeline id> <name prefix> <root pipeline id> <source>
  local bridges bridge child name
  glab api --paginate --output ndjson "projects/:id/pipelines/$1/jobs?include_retried=true&per_page=100" \
    | jq -c --arg p "$2" --argjson r "$3" --arg s "$4" "$row" || return 1
  bridges="$(glab api --paginate --output ndjson "projects/:id/pipelines/$1/bridges?per_page=100")" || return 1
  while read -r bridge; do
    [ -n "$bridge" ] || continue
    printf '%s\n' "$bridge" | jq -c --arg p "$2" --argjson r "$3" --arg s "$4" "$row" || return 1
    child="$(printf '%s\n' "$bridge" | jq -r '.downstream_pipeline.id // empty')" || return 1
    name="$(printf '%s\n' "$bridge" | jq -r .name)" || return 1
    [ -z "$child" ] || save "$child" "$2$name / " "$3" "$4" || return 1
  done <<< "$bridges"
}
commit_checks() { # <sha> <file> [<mr>]
  local pipelines pipeline source mrpipe mrid mrsource mrsha mrref keep parents
  rm -f "$2" "$2.part"
  pipelines="$(glab api --paginate --output ndjson "projects/:id/pipelines?sha=$1&per_page=100" | jq -r '[.id, .source] | @tsv')" || return 1
  if [ -n "${3:-}" ]; then
    mrpipe="$(glab api "projects/:id/merge_requests/$3/pipelines?per_page=1" | jq -r '.[0] // empty | [.id, .source, .sha, (.ref // "")] | @tsv')" || return 1
    if [ -n "$mrpipe" ]; then
      IFS=$'\t' read -r mrid mrsource mrsha mrref <<< "$mrpipe"
      keep=
      if [ "$mrsha" = "$1" ]; then keep=1
      elif [[ "$mrref" == */merge ]]; then
        parents="$(glab api "projects/:id/repository/commits/$mrsha" | jq -r '.parent_ids[]')" || return 1
        grep -qx "$1" <<< "$parents" && keep=1
      fi
      [ -z "$keep" ] || pipelines="$(printf '%s\n%s\t%s\n' "$pipelines" "$mrid" "$mrsource" | awk -F'\t' 'NF && !seen[$1]++')"
    fi
  fi
  while IFS=$'\t' read -r pipeline source; do
    [ -n "$pipeline" ] || continue
    save "$pipeline" "" "$pipeline" "$source" || { rm -f "$2.part"; return 1; }
  done <<< "$pipelines" > "$2.part" || { rm -f "$2.part"; return 1; }
  mv "$2.part" "$2"
}
commit_checks <sha> "<file>"
```

The jobs of every pipeline of commit `<sha>`, one JSON line each with `id`, `name`, `status`, `web_url`, `allow_failure`, `pipeline_id` and `source`; `relay.mjs` reads the file. A call that fails anywhere, such as a `404` from `bridges`, a `403` or a dropped connection, ends the command with a non-zero exit and leaves no file, so a part of the results is never read as all of them: save again, or report the failure. What GitLab does that shapes it:

- **Two pipelines.** A commit can have a branch pipeline and a merge request pipeline (`source` `merge_request_event`). Both are read, as two kinds. Within a kind the newest job of a name decides, in whatever pipeline it is: a pipeline run again on the commit replaces a name it runs again, and never clears a name it does not have.
- **Child pipelines.** A pipeline's job list does not hold the jobs of its child pipelines: the parent shows each as a bridge. The bridge is saved as a job, and its child pipeline's jobs are saved too, named `<bridge name> / <job name>` under the root pipeline's id, so a child's `test` never meets the parent's `test`. The pipeline list leaves child pipelines out unless asked, which is why they are reached through bridges.
- **Retries.** `include_retried=true` lists retried jobs as well, and when a name has several jobs in a pipeline the newest, the one with the highest `id`, decides.
- **What counts as a failure.** `failed` fails, unless `allow_failure` is `true`: that job does not fail its pipeline. `skipped` did not fail. A `manual` job with `allow_failure` `true` is not waited on and did not fail; one with `allow_failure` `false` holds its pipeline until a person starts it, so it is not green: read as not finished, never as a failure to relay, and a failure beside it is still relayed. `canceled` is not a failure of the code. `created`, `pending`, `preparing`, `running`, `scheduled`, `canceling`, `waiting_for_resource` and `waiting_for_callback` are still running. A status not in GitLab's list is refused.
- **No pipeline.** A commit with no pipeline gives an empty file. For the head, `relay.mjs` refuses it: no result is never green. For the base branch's tip, it means no base result, and a failure is relayed as unconfirmed, as on GitHub.
- **A merged results pipeline is not found by commit.** On a project with merged results pipelines (Premium and Ultimate), a merge request's newest pipeline runs on a temporary merge commit, which is not the head, so the list by `sha` does not hold it: a pipeline that failed there is missing from this operation's file, beside a green branch pipeline. For a pull request's head, read the checks with [`pull-checks`](#pull-checks), which asks the merge request for its newest pipeline as well. By commit alone, this operation cannot read it: the base branch's tip has no merge request, so it never holds one, and a head read here has only its own pipelines. **Check before use** ([below](#check-before-use)).

### `pull-checks`

Run in `bash`, with `jq`, after defining `commit_checks` as [`commit-checks`](#commit-checks) gives it:

```bash
commit_checks <sha> "<file>" <mr>
```

The checks of merge request `<mr>`, saved to `<file>` in the form `commit-checks` saves: `<sha>` is the merge request's head, `pull-state`'s `sha`. It reads every pipeline of that commit as `commit-checks` does, and also the merge request's own newest pipeline, listed at `merge_requests/<mr>/pipelines`, kept only when it is the head's: its `sha` is the head, or its `ref` ends in `/merge` (a merged results pipeline, which runs on a temporary merge commit) and that commit's `parent_ids`, read at `repository/commits/<its sha>`, hold the head. A merged results pipeline made for an older head is not this head's result: it is left out, and with no other pipeline the file is empty, which is never green. A commit read that fails ends the command with no file: a merge request whose own newest pipeline failed is never read as green, whatever the branch pipeline did. The same rules read the file: what counts as a failure, retried jobs, child pipelines, and no pipeline at all, which is never green. A call that fails ends the command with a non-zero exit and leaves no file: report the failure, and count the claim as unchecked. `relay.mjs` reads this file for the head, and `commit-checks`' for the base branch's tip.

## Rate limits

On gitlab.com, as of 2026-11-19: 2,000 authenticated API requests a minute per user, and 60 note creations a minute on issues and merge requests. Proposed per-plan limits, not in effect then, would hold Free at 5,000 an hour with a burst of 100 a minute. A self-managed instance's API limit is off by default, and creating notes is held to 300 a minute. A row is created once and then edited, and written only when it changes, so a Team Run stays well under all of these.

## Check before use

The merge request operations have not been run against GitLab. Each item below was not confirmed by the sources in **Facts from**; the first Team Run that relies on it records in its Activity Log what it found.

- **How a spec lists its tickets.** That GitLab keeps `- [ ] #<n>` as written in the description. Whether an issue can be the parent of another issue on any tier is not confirmed either. (`iids[]` returning each ticket is confirmed: [Facts from](#gitlab).)
- **`is_blocked_by` on Free.** Whether a Free instance rejects or silently downgrades a `blocks` link, and so whether `links` can ever return `is_blocked_by` there. That `links` returns the `is_blocked_by` link type is confirmed; the project's tier was not recorded. The `Blocked by:` line is read either way.
- **`closed_by` lists only the merge requests that close the issue.** That it lists those that close the issue (by "Closes #<n>" or the merge request's own setting) and not ones that only mention it. That it still lists a merge request once merged, with `state` `merged`, is confirmed.
- **`merged` and `close-ticket` on another Base branch.** That `closed_by` leaves out a merge request into a branch other than the default one, that `target_branch` filters as named, and that `state_event=close` closes the issue for its assignee's role.
- **Quick actions on a note's edit.** GitLab's Notes API says it runs and removes quick actions on create and on update; whether a line with spaces before its `/` is run too is not confirmed, which is why `write-row`'s check allows none.
- **Label names and case.** That GitLab compares label names ignoring case, as GitHub does, so a project label `Team: Planned` is the `team: planned` label. `config.mjs check` and TEAM.md assume it.
- **A Guest's label change.** Applying labels to an existing issue needs Planner; whether GitLab answers a Guest with an error or drops the change silently. `set-state` reads the labels back either way.
- **The marker and `<sub>`.** That GitLab hides an HTML comment in a rendered note and renders `<sub>`.
- **`-F body=@<file>`.** That `glab api` sends the file's text as a string, and does not read a body that starts with `[`, `{`, a number, `true`, `false` or `null` as JSON. A row starts with `**`, so the run does not depend on it.
- **Editing a deleted note.** That `PUT` on a deleted note fails with `404 Not found`. The first Team Run that re-creates a deleted row records in its Activity Log what the edit printed.
- **Editing a note and the rate limit.** Whether a `PUT` on a note counts toward the note-creation limit.
- **`iids[]` paging.** That one `spec-tickets` read returns every ticket asked for, up to 100; a spec with more is read in groups of 100.

- **`commit-checks` against a live pipeline.** That `bridges` lists a bridge's `downstream_pipeline` with its `id` (GitLab's documentation shows it without `project_id`, so a pipeline of another project is read as its bridge only, whose status follows the child only under `strategy: depend`); that a pipeline with no jobs, such as one whose configuration is invalid, gives no line and so reads as no pipeline; and that a GitLab that has dropped the deprecated `bridges` route (GitLab's documentation of 2026-12-31 names `trigger_jobs` as its replacement, from 19.2) answers `404`. The first Team Run on GitLab records what each printed.
- **`pull-checks` and the merge request's pipelines.** That `merge_requests/<mr>/pipelines` lists the newest pipeline first, that a merged results pipeline has `ref` `refs/merge-requests/<mr>/merge`, a `sha` that is not the head and a `source` of `merge_request_event`, and that `repository/commits/<sha>` of that temporary merge commit lists the head, the source branch's tip, among its `parent_ids`. A merge request with several pipelines for older heads is read by its newest only. Right after a push, before GitLab has made the new pipeline, the newest one is the old head's: it is left out, and the head has no result yet.
- **`pull-approvals` on Free.** That `merge_requests/<mr>/approvals` answers with `approved_by` on a project with no approval rules, and not with an error. The step says there is no approval to read when it does not.
- **The order of `detailed_merge_status`.** GitLab gives one reason and does not document the order it picks it in, so any value can hide `need_rebase`: every `no-change` value is read locally too ([`pull-merge-state`](#a-draft-can-hide-a-branch-that-is-behind)).
- **`pull-merge-state` and `pull-threads` against a live merge request.** That `need_rebase` appears for a source branch that lacks the target's tip under `ff` and `rebase_merge`, that `draft_status` hides it, and that an automatic reviewer's threads are `resolvable`. The first Team Run on GitLab records what each printed.
