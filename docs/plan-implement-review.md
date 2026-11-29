# Plan-implement-review First-class flow

This runbook documents the reusable plan -> implement -> review flow. Setup steps: [Getting started](getting-started.md); each Stage's harness, model and effort variables are in [its step 8](getting-started.md#8-turn-the-flows-on-kill-switch-variables). Every input and secret: [reference.md](reference.md#plan).

## How a change flows

1. A human adds `agent:plan` to an issue. The plan job writes a plan and posts it as a comment that starts with the planner marker, authored by the job token (`github-actions[bot]`). That comment is the **Verified plan**.
2. A human reads it and adds `agent:implement`. The implement job extracts only the Verified plan, runs the Caller's `setup_commands`, lets the agent change code under a deny-by-default tool list, and opens a **draft** PR as the Claude GitHub App. A separate read-only job checks out the agent's branch and runs `setup_commands` and `verify_commands` there.
3. A human adds `agent:review` to the PR. The review job restores its runtime from the PR base (from the default branch when the base is not on it), reviews on three axes, and the findings land as review threads and one Review report: posted by the reviewer on `claude-code`, and by a trusted job from the reviewer's result [through the Launcher](#the-review-through-the-launcher) on `codex` and `gemini`. It never pushes, approves, or merges.

Each Stage's run summary names its harness, the pair's [Support Level](harnesses.md#support-levels) and that it is not a Proving run; at `documented`, where every pair starts, the Stage runs with a warning there.

Each stage consumes its label, so re-adding the label re-runs the stage. Humans decide every transition. After review, [Review response](review-response.md) answers the review's findings: on its own label, or, in its auto mode, handed off by the review.

## Reusable jobs

- `.github/workflows/agent-plan-reusable.yml`
- `.github/workflows/agent-implement-reusable.yml`
- `.github/workflows/agent-review-reusable.yml`

Caller example: `examples/plan-implement-review-caller.yml`

## Required gates

Every job enforces:

- kill switch
- allowlist (when configured)
- consume trigger label so the run cannot loop

Caller workflows should trigger plan and implement on `issues.labeled`, and review on `pull_request.labeled` (or manual dispatch), not issue create.

Issue and PR text is untrusted and fenced as data.

## Verified plan contract

Implement reads only a Verified plan comment that:

- starts with the trusted marker
- is authored by the trusted bot login
- is extracted to `verified-plan.md` for this run only

`verified-plan.md` is removed and must not be committed.

## Implementer contract

- implement only from Verified plan
- open a draft PR, or post exact `gh` error plus compare link
- no merge, approve, or mark-ready actions
- no edits to `.github/workflows`, `.github/actions/`, or the Kit-owned `.github/` paths; the full list of limits is in [Agent limits](#agent-limits)
- verify commands are caller-owned inputs
- branch naming is caller-owned: `branch_prefix` (default `claude/`, at most 24 characters) and `branch_name_template` (must contain `{{entityNumber}}`; a re-run whose name already exists falls back to default naming), checked before the agent runs

## Reviewer contract

- on-demand review of a pull request (`pr_number`, `head_sha`, `base_sha`, `base_ref`)
- report three axes: Standards, Spec, Correctness
- every finding, on all three axes and nits included, is an inline review thread, anchored on the changed line that causes it ([ADR 0011](adr/0011-every-review-finding-is-a-thread.md)); a finding about an unchanged line or a missing file goes on the changed line that causes it and names the real location in its first sentence, and one with no fitting line goes on the first changed line of the most relevant changed file
- the Standards axis also reports a **Docs-impact finding** when the diff leaves a doc page saying the old thing; it does not block the change. A Consumer can steer which pages the reviewer reads with a **Docs map** (one that `AGENTS.md` or `CLAUDE.md` names, else a file named `docs-map.md`); without one, or for a changed path the map does not cover, it searches the docs. Like every finding, it is an inline review thread ([ADR 0011](adr/0011-every-review-finding-is-a-thread.md))
- the **Review report** (on `claude-code`, the tracking comment; [through the Launcher](#the-review-through-the-launcher), a comment a trusted step writes): under each axis, one entry per thread, linking it, and no finding of its own; what the reviewer checked and found fine goes below a `### Checked` line at the end of the axis, and on re-review the earlier findings the head fixed go below a `### Fixed` line; neither is an entry. On `claude-code`, a trusted step after the reviewer checks every entry against the pull request's review comments; an entry that links no thread the reviewer started there fails the review job, naming the entry, and the Handoff does not start
- on re-review, the reviewer's brief lists its open threads with their latest Verdict (read only from the Review responder's marked replies; no reply text reaches it). It posts no second thread for a finding, stays silent on a Verdict it accepts, and disputes one in a reply (its report's `## Replies` section on `claude-code`, its result's `replies` through the Launcher), which a trusted step posts on the thread, putting it back on the next Work list
- Spec axis uses a Verified plan when the PR (or `issue_number`) names one
- without a Verified plan, the Spec axis uses the latest issue comment that starts with `<!-- agent-kit-brief -->` and is written by a login in `trusted_spec_authors` (empty by default, which turns this off; logins match exactly, and an invalid value fails the review); a triage agent brief can carry the marker to become the spec
- no push or product execution, no auto-fix
- fork pull requests are a no-op; do not switch the Caller to `pull_request_target`
- the review Caller's job grants `actions: write` (with `contents: read`, `issues: read`, `pull-requests: write`) for the `handoff` job, which runs only when `response_mode` is `auto`; see [Review response](review-response.md#auto-mode)

## The review through the Launcher

With the `harness` input `codex` or `gemini`, the review workflow runs the reviewer on Agent-kit's **Launcher** instead of `claude-code-action` ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md)): it installs gVisor and this release's CLI, and calls `agent-kit stage review`. The gate, the trusted-branch restore, the Spec source and the open-thread list are the same steps. A Consumer on `claude-code` stays on `claude-code-action`. What differs:

- **Support Level.** Both pairs start at [`documented`](harnesses.md#support-levels): the review runs, with a warning in the run summary.
- **Credential.** `openai_api_key` on `codex`, `gemini_api_key` on `gemini`, held by the model proxy outside the sandbox. The agent holds a placeholder, and no GitHub token of any kind. A run without the key fails in the first step.
- **Model and effort.** An empty `model` is `gpt-6.2-sol` on `codex` and `auto` on `gemini`. `codex` also takes `ultra` as an effort; Gemini CLI has no effort setting. Another provider's model of the Stage's own fails the run, and one inherited from `AGENT_KIT_MODEL` is dropped for the default.
- **Sandbox and tools.** The harness runs under gVisor with the network cut to the model proxy. It has a shell and may write, in a disposable copy of the head, with the harness's own config left out and instruction files from the trusted commit. There is no tool list: what bounds the review is the sandbox, so no `extra_allowed_tools` applies.
- **What it sees.** The brief holds the skill, the Spec source, the reviewer's open threads and the pull request's title and description; the diff and the commit log are files beside it.
- **Limits.** Setup 10 minutes, the review 30 minutes, 120 turns where the harness has a turn limit (Codex CLI has none) and 10,000,000 tokens. The job's timeout is 70 minutes. A run completes only when the harness exits cleanly and leaves a valid result.
- **The Stage result** is one JSON file: `entries` under the three axes (a new finding with its `path`, `line`, `summary` and `body`, or one an open thread already holds, with that `thread`'s url), `fixed` and `checked` notes per axis, and `replies`.
- **Publishing.** A separate `publish` job, where no agent runs, posts every new entry as **one pull request review** with the job token, as `github-actions[bot]`. A finding whose line is not in the diff is moved to the first changed line of its file, else of the first changed file, under a first line that names the location it claimed; none is dropped. The job then writes the **Review report** from the threads it posted, and posts the replies.
- **Nothing half-lands.** Nothing is published, and the run fails, when the review did not complete, when the result is over a cap (100 entries, 100 replies, 50 notes in a list, 500 characters in a summary or note, 10,000 in a finding's body, 4,000 in a reply, 256 KiB in the file, 60,000 characters of report), when an entry or a reply names a thread that is not one of the reviewer's open threads in the brief, or when there is a new finding and the diff has no changed line to put it on. Agent text is published unable to mention anyone or to hide in an HTML comment.
- **Status comment.** A trusted step posts one comment (Stage, harness, run link) when the run starts, and edits it to the outcome. It carries no agent text.
- **Transcript.** The raw transcript and the error output stay in files on the runner: nothing reads or uploads them, so they end with the job.
- **Files to copy.** `.github/agent-runtime/review-threads.mjs` must be on the trusted commit, with the rest of `.github/agent-runtime/` at the tag your Caller pins.

In the kit's own repository alone, `claude-code` takes this path too, as a [Proving run](harnesses.md#proving-runs), once the trusted commit holds the Stage.

## Agent limits

What each agent can change, read and run. "Cannot" means a deny rule, a hook or a tool that is not granted stops it, not that the agent is asked to avoid it. Each row names the file to update if the limit changes.

| Agent                                                                                                                                                                                                                                            | Can edit                                                                                                                                                                             | Cannot edit                                                                                                                                                                                                                                                                                                                                                                | Can run                                                                                                                                                                                                                                                                | When a task needs more                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Plan** (`agent-plan-reusable.yml`)                                                                                                                                                                                                             | Writes files in its own checkout with `Write`. Nothing is pushed; only the plan is published, as the issue comment.                                                                  | `.claude/`, `.mcp.json`, `.github/agent-runtime/`.                                                                                                                                                                                                                                                                                                                         | `Read`, `Glob`, `Grep` (inside the workspace, never `.git`) and `Write`. No Bash, no subagents. Uses the job token.                                                                                                                                                    | It only writes a plan. A human decides what comes next.                                                                                      |
| **Implement** (`agent-implement-reusable.yml`, `confine-writes-to-worktree.mjs`, `guard-implementer-push.mjs`)                                                                                                                                   | Ordinary source files, `CLAUDE.md`, `AGENTS.md`, `.claude/skills/` and other `.claude/` files except the two settings files.                                                         | `.github/workflows/`, `.github/actions/`, `.github/agent-runtime/`, `.github/agent-pipeline/`, `.github/security-audit/` and `.github/agent-review-response/`, `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`, anything under `.git/`, and anything outside the working tree. Paths are judged with symlinks resolved; a dangling symlink is refused. | `git status`, `gh pr view`, the action's `git add`, `commit`, `rm` and push wrapper, the GitHub MCP `create_pull_request` tool, and the Caller's `extra_allowed_tools`. Not `gh pr create`, `git diff`, `git log` or `git show`. A Bash guard refuses more; see below. | A plan that needs a workflow change: it skips those files and says so in the PR body. A denied command is not retried; the comment notes it. |
| **Review** on `claude-code` (`agent-review-reusable.yml`)                                                                                                                                                                                        | Nothing. `Edit` and `Write` are not granted, and it never pushes. The job token reads contents and comments.                                                                         | Everything: it is not granted an edit or push tool.                                                                                                                                                                                                                                                                                                                        | `Read`, `Glob`, `Grep`, subagents, `gh pr diff`, `gh pr view` and the inline-comment tool. Not `gh pr comment`, `git diff`, `git log` or `git show`; the diff and log are precomputed into its brief.                                                                  | It reports a finding. No auto-fix.                                                                                                           |
| **Review** through the [Launcher](#the-review-through-the-launcher), on `codex` and `gemini` (`agent-review-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/review.mjs`, `review-threads.mjs`)                                                | A disposable copy of the head inside a gVisor sandbox. Nothing it changes is kept: only the result, the transcript and the error output come out.                                    | The runner, its checkout and GitHub: the sandbox mounts nothing and holds no GitHub token or model key.                                                                                                                                                                                                                                                                    | A shell and any command, inside the sandbox, whose only network route is the model proxy. Web and server-side tools are off.                                                                                                                                           | It reads the diff and log files its brief names and writes one result. A trusted job posts it.                                               |
| **Review response** (`agent-review-response-reusable.yml`, `review-response.mjs`, `confine-writes-to-worktree.mjs`)                                                                                                                              | Files in the working tree. It commits; the separate `publish` job pushes.                                                                                                            | `.github/workflows/` (denied), the write hook's paths, and the protected paths, which `publish` refuses. See [Review response's protected paths](#review-responses-protected-paths).                                                                                                                                                                                       | `git status`, `git add`, `git commit`, `git rev-parse HEAD`, and the Caller's checks as one staged script. Not push, `gh`, `git diff`, `git log`, `git show`, web access or subagents.                                                                                 | The finding is declined with a reply.                                                                                                        |
| **Security audit** on `claude-code` (`security-audit-reusable.yml`)                                                                                                                                                                              | Writes its report in its own checkout with `Write`. Nothing is pushed; later, staged steps publish the report.                                                                       | `.claude/`, `.mcp.json`, `.github/agent-runtime/`.                                                                                                                                                                                                                                                                                                                         | `Read`, `Glob`, `Grep` (inside the workspace, never `.git`) and `Write`. No Bash, no subagents.                                                                                                                                                                        | It reports what it found.                                                                                                                    |
| **Security audit** on `codex`, the [Launcher path](security-audit.md#the-audit-through-the-launcher) (`security-audit-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/audit.mjs`, `cli/src/stage/workspace.mjs`, `cli/src/harness/codex.mjs`) | A disposable copy of the checkout inside a gVisor sandbox. Nothing it changes is kept: only the report, the transcript and the error output come out, and staged steps publish them. | The runner, its checkout and GitHub: the sandbox mounts nothing and holds no GitHub token or model key.                                                                                                                                                                                                                                                                    | A shell and any command, inside the sandbox, whose only network route is the model proxy. Web and server-side tools are off.                                                                                                                                           | It reports what it found.                                                                                                                    |

Permission rules and hooks the Consumer commits to `.claude/settings.json` apply to every agent, on top of these grants, except on the audit's Launcher path, which leaves the harness's own config out of its copy.

The implementer's Bash guard (`guard-implementer-push.mjs`) refuses `$`, backticks, `<` and line continuations (a backslash before a newline) outside single quotes, git global options (`-c`, `-C`, `--git-dir`, ...), git options that read a file (`-F`/`--file`, `-t`/`--template`, `--pathspec-from-file`), and an environment assignment before git. It judges every git invocation in a command, not only the first. Write each command on one line, and repeat `-m` for more paragraphs. It also checks the push: a branch that changes `.github/workflows/` or `.github/actions/` is refused before the push, even if a tool added through `extra_allowed_tools` wrote the file. The push must run as its own command. Code run through `extra_allowed_tools` is outside these checks.

### Review response's protected paths

Review response's write hook (`confine-writes-to-worktree.mjs`) blocks edits to `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`, `.git/` and anything outside the working tree. The other protected paths are not blocked at the edit: a commit to one fails validation in `publish`, and none of the round's commits are pushed. The protected paths are the kit's fixed list, generated from the trusted script in [Refusals and protected paths](review-response.md#refusals-and-protected-paths), plus the Caller's `extra_protected_paths`.

A pull request that already changes a protected path gets no round. The full rules are on that page too.

### Two protected lists

The implementer and Review response protect different files. The implementer **can** edit `CLAUDE.md`, `AGENTS.md` and `.claude/skills/`, and Review response refuses all of them at its gate. They differ because the implementer works from a Verified plan a human approved, while Review response would take its instructions from the change under review. See [why Review response is stricter](security-model.md#review-response) and [Refusals and protected paths](review-response.md#refusals-and-protected-paths).

### Issues that need a workflow change

An issue that needs a change under `.github/workflows/`, `.github/actions/`, `.github/agent-runtime/`, `.github/agent-pipeline/`, `.github/security-audit/` and `.github/agent-review-response/` needs a human. Give it `ready-for-human` rather than `agent:implement`. If the implementer gets one anyway, it skips the workflow files and says so in the PR body; for `.github/actions/`, the edit deny and the push check are what stop it.

The reasons for each limit: [Workflow controls](security-model.md#workflow-controls).

## Runner controls

Plan, implement, the `claude-code` review and the `claude-code` audit load `.github/agent-runtime/` from the Consumer checkout, stage it to `$RUNNER_TEMP`, and run the staged copy. A PreToolUse hook denies Read/Grep/Glob paths outside the workspace. Copy that directory from the same tag as the workflow pin: a job refuses a settings file that runs the hook from the workspace. The audit's [Launcher path](security-audit.md#the-audit-through-the-launcher) (`codex`) and the [review's](#the-review-through-the-launcher) (`codex`, `gemini`) run no hook: the sandbox confines what the agent reads.

Checkouts set `persist-credentials: false`. Plan, the `claude-code` review and the `claude-code` audit pass the job token into the Claude action; on a Launcher path no GitHub token reaches the agent. The implementer does not: a pull request opened with the job token does not start CI, so that job uses the Claude GitHub App and needs `id-token: write`.

The implement job starts GitHub's MCP server as a Docker container, so the runner needs Docker (GitHub-hosted `ubuntu-latest` has it). The agent opens the draft PR through that server as the Claude GitHub App, so CI starts on it. If the agent did not open one (for example, the server could not start), the workflow's own draft-PR step opens the PR with the job token instead, and CI does not start until the branch is pushed again.

`anthropics/claude-code-action` is pinned to a commit SHA. The implementer tool list is deny-by-default; package-manager rules belong in `extra_allowed_tools`, and toolchain install belongs in `setup_commands`.
