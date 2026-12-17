---
name: create-pull-request
description: Use when asked to open, create, publish or update the pull request for a branch of this repository. Drafts the title and body from the branch, then opens it only through `agent-kit pr open`.
metadata:
  internal: true
---

# Create a pull request

Open and update this repository's pull requests with the Kit-owned runner, run from the checkout as `node cli/bin/agent-kit.mjs pr open`. Never run `git push` or `gh pr create` yourself: the runner pushes, and it refuses what [CONTRIBUTING.md](../../../CONTRIBUTING.md#opening-a-pull-request) lists.

The base branch is `main` unless the user or your brief names another. Wherever `<base>` appears below, use that one name.

## Draft from the branch

Draft from what you read now, not from what you remember writing. A brief or a user's request tells you why, and only the branch tells you what.

1. If the current branch is `<base>`, stop and say so.
2. Run `git fetch origin <base>`, then `git merge-base origin/<base> HEAD`. Keep the SHA it prints: it is `--merge-base`.
3. Read `git log --reverse --no-merges <merge-base>..HEAD` and `git diff <merge-base>...HEAD` (`--stat` first for a large one). With no commit in that range, stop.
4. Read each issue the commits or the branch name point at (`gh issue view <n>`).
5. Write the body to a file outside the checkout (the scratchpad or a temporary folder), with these sections in this order. Write each from the diff, and leave out what you cannot support from it.
   - `## Why`: one to three sentences on the problem.
   - `## Summary`: show the change to a person who has not read the code. A short before and after, an example command and its output, a small table.
   - `## Changes`: grouped by area. Do not restate commit subjects.
   - `## Evidence`: what the change did before and after, each under its own heading, `### Before` then `### After`, with the revision (short SHA) each was run at. Use the comparison that fits: command output, a failing and then passing reproduction, comparable measurements, an excerpt for docs. Say why a comparison is unavailable or does not apply. Leave out this whole section only when you cannot support any of it from the diff.
   - `## Issues`: one `Closes #<n>` line for each issue the branch fully resolves, and only when the work is complete. For partial, blocked or failed work write `Related to #<n>` with no closing keyword, and list what is still outstanding.
   - `## Decisions`: only when there is one: each Ruling or human answer, in the words your brief gives. Otherwise leave the whole section out.
   - `## Test plan`: the checklist from [the template](../../../.github/pull_request_template.md), each box ticked only for what you ran, with its result. Put what nobody has verified under a `Still to check:` line.
   - `## Merge risk`: what breaks if the change is wrong, then, as the body's last line, `**Reversible:** yes|no — <reason>`.
6. Judge `**Reversible:**` against `irreversible:` in [pull-request.yml](../../../.github/agent-kit/pull-request.yml): `no` when the diff does one of those, or a revert would not undo the merge for another reason, which you name.
7. Write the title as a Conventional Commit subject.
8. Pick labels only from `labels:` in the same file, only where the diff supports them. No label is a fine answer.

## Open it

```bash
node cli/bin/agent-kit.mjs pr open --base <base> --title "<title>" --body-file <path> --merge-base <sha>
```

Add `--draft` when the user or the brief asks for a draft, `--label <name>` for each label, and `--reviewer <login>` only for a reviewer the user named. The same command updates the pull request already open for the branch.

When the runner refuses:

- **The merge base:** the branch or `<base>` moved. Draft again from step 2; never paste in the SHA the message names.
- **The body:** fix the section it names.

To give the runner a Stage result instead of Markdown, write the result JSON ([the contract](../../../cli/src/stage/result.mjs)) and pass `--result-file <path> --issue <n> --source local` (or `orchestrate`) in place of `--title` and `--body-file`. The runner renders every section above itself, quotes your text, adds `Closes #<n>` only for a `complete` outcome, and opens anything else as a draft.

- **A diverged remote branch:** after your own rebase, add `--force-with-lease`. If you did not rebase, someone else pushed: stop and say so.

Report the title and the URL the runner printed. Do not paste the body back.
