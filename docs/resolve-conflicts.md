# Resolve conflicts on a pull request

Add the `agent:resolve-conflicts` label to a pull request that conflicts with its base. The flow merges the base into the branch, settles the conflicts, runs your checks and pushes one merge commit, or asks you to choose when both sides changed behaviour and neither intent clearly wins. It never rebases and never force-pushes.

It runs the [`resolve-merge-conflicts`](resolve-merge-conflicts.md) skill, which you can also run in your own session.

## Set it up

1. Copy the Kit-owned paths ([Adopt](adopt.md)) and the skill to `.agents/skills/resolve-merge-conflicts/`, from the same tag as your workflow pin, to your default branch. A run reads its trusted code from there, never from the pull request.
2. Write the Caller: `npx @mnaimfaizy/agent-kit init --tag <tag> --flows resolve` writes `.github/workflows/agent-resolve-conflicts.yml` from the tag's [`examples/resolve-conflicts-caller.yml`](../examples/resolve-conflicts-caller.yml) with your login in `allowlist_actors`, the tag pin, your checks in `verify_commands` and a setup preset, and prints steps 3 and 4 as `gh` commands. By hand, copy that example to `.github/workflows/` and fill those in yourself.
3. Create your own GitHub App with `contents: read and write`, install it on the repository, and set the variable `AGENT_KIT_APP_ID` and the secret `AGENT_KIT_APP_PRIVATE_KEY`. The flow needs it: a push made with the job token starts no CI.
4. Pass a model credential, set the variable `AGENT_KIT_RESOLVE_ENABLED` to `true`, and create the label `agent:resolve-conflicts`.

Every input is in the Caller and in the inputs of [`agent-resolve-conflicts-reusable.yml`](../.github/workflows/agent-resolve-conflicts-reusable.yml).

The Caller listens on `pull_request_target`, because GitHub starts no `pull_request` run for a pull request that has merge conflicts. The workflow runs from your default branch and the pull request's code runs only in the sandbox. Add no step of your own that checks it out.

## What you get

The label is removed when the run starts. Add it again to run again.

| On the pull request   | What happened                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| "resolved" comment    | One merge commit was pushed, with your checks passing on it. A table says what was kept in each conflicted file, and names any change outside them. |
| "needs decision"      | Nothing was pushed. Each question comes with options, both sides quoted and a recommendation.                                                       |
| "nothing to resolve"  | The branch merges cleanly. Nothing was pushed.                                                                                                      |
| "skipped" or "failed" | Nothing was pushed. The comment says why.                                                                                                           |

The comment formats are the skill's, in [`RESULT.md`](../skills/resolve-merge-conflicts/RESULT.md).

## Answer a question

Reply on the pull request with a line for each question, then add the label again:

```text
A1: 2
A2: keep both, the new flag first
```

The next run gets the question and your answers. Only `A<n>:` lines from people with write access count, and only those posted after the latest question. A reply that was edited after it was posted is not read, since GitHub does not say who edited it: to change an answer, post a new reply. A later result of any kind, such as a resolved merge, ends the question, so a later run gets none of it. A later answer to the same number wins.

## What it refuses

- An actor who isn't in `allowlist_actors`. An empty list means nobody.
- A pull request from a fork, or from Dependabot.
- A pull request whose branch is the default branch.
- A conflict in a protected path: agent instruction files, harness settings, workflows, the Kit-owned paths, and anything in `extra_protected_paths`. Resolve that merge by hand.
- A branch that moved while the run worked. Add the label again.

A push that brings a workflow file change from the base into the branch can be rejected by GitHub, because the App's token never takes the `workflows` permission. The comment says so; merge that one by hand.

## What each job can do

| Job       | Can do                                                                             | Never holds                        |
| --------- | ---------------------------------------------------------------------------------- | ---------------------------------- |
| `gate`    | Read the pull request, comment, remove the label.                                  | The model credential, the App key. |
| `launch`  | Run the resolver in the sandbox, with a read-only token outside it.                | A token that can write.            |
| `publish` | Check the merge, mint the App's one-hour token right before the push, and comment. | The model credential.              |

`publish` runs no agent. It merges the two commits itself and refuses a result whose tree differs from that merge anywhere other than the conflicted files and the files the result lists, then commits the tree under its own message and identity ([ADR 0026](adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)).

After a push, where the repository has the Factory's `sweep.mjs` on its default branch, `publish` also refreshes the pull request body: it rewrites the kit's managed Evidence and Merge risk blocks for the new head, with the job's own `github.token`. A pull request whose text the kit did not write is refused, which prints a notice and fails nothing.

## The resolver through the Launcher

The resolver runs as `agent-kit stage resolve`, in a gVisor sandbox behind the model proxy. `claude-code`, `codex`, `gemini` and `antigravity` run it. Set the harness, model and effort with `AGENT_KIT_RESOLVE_HARNESS`, `AGENT_KIT_RESOLVE_MODEL` and `AGENT_KIT_RESOLVE_EFFORT`, or the shared `AGENT_KIT_*` variables. Every harness is at Support Level `documented` for this Stage ([Support Levels](harnesses.md#support-levels)), so a run warns that none has been recorded.

`setup_commands` runs before the network is cut and reaches only `setup_registries`. `verify_commands` runs after, with no network, in a separate worktree that holds the merge. The `node_modules`, `.venv`, `venv` and `vendor` folders setup installed are linked into it; nothing else setup built is there, so build it in `verify_commands`. An editable install (`pip install -e`, an npm workspace link) still points at the branch as it was before the merge. A `sandbox_image` of your own needs git, bash and Node.js 22 or later.

The Stage takes its work as input files: `resolve-task.json` (the branch, the base, the base's commit and the paths it may change), the skill's `SKILL.md`, `RESULT.md`, `resolve.mjs` and `result.mjs`, and optionally `verify.sh`. It writes the skill's result file and, for `resolved`, a git bundle holding the merge commit. Both are data for a trusted step to check.
