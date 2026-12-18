# Plan-implement-review First-class flow

This runbook documents the reusable plan -> implement -> review flow. Setup steps: [Getting started](getting-started.md); each Stage's harness, model and effort variables are in [its step 8](getting-started.md#8-turn-the-flows-on-kill-switch-variables). Every input and secret: [reference.md](reference.md#plan).

## How a change flows

1. A human adds `agent:plan` to an issue. The Plan Stage publishes a **Verified plan** or asks for maintainer answers, then updates the issue's triage state. A trusted workflow step writes the comment as `github-actions[bot]`. See [Plan outcomes](#plan-outcomes).
2. A human reads it and adds `agent:implement`. The implementer takes only the Verified plan and runs [through the Launcher](#the-implementer-through-the-launcher), with `setup_commands` and `verify_commands` [in the sandbox](#the-sandbox-image-and-setup): trusted jobs push its commits, verify them, and only then open a **draft** PR.
3. A human adds `agent:review` to the PR. The review job restores its runtime from the PR base (from the default branch when the base is not on it), reviews on three axes, and the findings land as review threads and one Review report, posted by a trusted job from the reviewer's result ([through the Launcher](#the-review-through-the-launcher)). It never pushes, approves, or merges.

Each Stage's run summary names its harness, the pair's [Support Level](harnesses.md#support-levels) and that it is not a Proving run; at `documented`, where every pair starts, the Stage runs with a warning there.

Each stage consumes its label, so re-adding the label re-runs the stage. Humans decide every transition. After review, [Review response](review-response.md) answers the review's findings: on its own label, or, in its auto mode, handed off by the review.

## Reusable jobs

- `.github/workflows/agent-plan-reusable.yml`
- `.github/workflows/agent-implement-reusable.yml`
- `.github/workflows/agent-command-reusable.yml` ([approving a plan](#approving-a-plan))
- `.github/workflows/agent-review-reusable.yml`

Caller example: `examples/plan-implement-review-caller.yml`

## Required gates

Every job enforces:

- kill switch
- allowlist (when configured)
- consume trigger label so the run cannot loop

Caller workflows should trigger plan and implement on `issues.labeled`, and review on `pull_request.labeled` (or manual dispatch), not issue create.

Issue and PR text is untrusted and fenced as data.

## Plan outcomes

Both Plan routes require `.github/agent-runtime/plan-comment.mjs` and `.github/agent-runtime/plan-evaluate.mjs` on your default branch. Copy them with the rest of `.github/agent-runtime/` from the tag your Caller pins.

The opening heading of the planner's Markdown result determines which comment the Stage posts. A result starting with `## Agent plan` becomes the Verified plan. A result starting with `## Agent plan: questions` asks the maintainer for answers.

After posting the comment, the Stage sets the triage label for the plan's eligibility outcome and removes the stale ones: `ready-for-agent` for `eligible`, `needs-info` for questions or `clarification_required`, `needs-decision` (only when you set `needs_decision_label`) for `approval_required` and `split_required`, and `ready-for-human` for an `ineligible` plan only a person can do. An `ineligible` plan with no valid header sets nothing and only removes `ready-for-agent`. The full table is in [triage labels](agents/triage-labels.md). Failed, refused, or stopped planning attempts leave triage as it was. If the issue already has `ready-for-human` or `wontfix`, the Stage keeps its triage labels, except a `ready-for-human` it set itself for the previous plan, which only an eligible plan clears.

The [generated Plan workflow reference](reference.md#plan) lists the label inputs and their defaults. An empty input disables changes or protection for its role.

If the planner posts questions, add the answers to the issue description and apply `agent:plan` again. Implement waits for a fresh Verified plan even when there is an earlier one on the issue.

## Implementation eligibility

Whether the agent can complete a plan's work is decided from the plan's versioned Plan header: its Allowed paths against the repository's approval-required paths, its unresolved questions and its proposed split. The outcomes are `eligible`, `approval_required`, `clarification_required`, `split_required` and `ineligible`. The Factory uses the same header and evaluator ([docs/factory/plan.md](factory/plan.md#implementation-eligibility)), so one plan gets one answer on both paths. Risk is a separate value: it never changes the outcome. A plan from before the header, or with a header that names no `plan_version`, is read safely and, when it declared no scope or names a sensitive path, must be replanned. The Stage posts that outcome as the first lines of the plan comment, the current summary ([the issue summary](factory/plan.md#the-issue-summary)), and sets the triage label for it. The normal path runs the evaluator from `.github/agent-runtime/plan-evaluate.mjs`, generated from the same modules. The planner is asked for the header by `.github/agent-pipeline/planner-header-prompt.md`; a plan with no header shows as not eligible and is planned again.

## Plan freshness and scope

**Before the agent starts**, the implement run checks that the latest plan still describes the work (`.github/agent-runtime/plan-freshness.mjs`, the same rules as `cli/src/plan/freshness.mjs`). The run needs a fresh plan, and stops with "Plan not fresh", when any of these holds:

- The issue text was edited after the plan was written (a changed requirement).
- A file the plan's Allowed paths cover changed on the base branch after the plan was written (a changed relevant file). A change to a file outside them does not matter.
- A file under `.github/agent-kit/` changed after the plan was written (a changed policy).
- The plan has no readable Plan header, or its Allowed paths are empty or unsafe (an absolute path, `..`, a backslash): safe scope cannot be established. Run the Plan Stage again.

**Before anything is published**, the trusted step reads every commit of the bundle as git objects and checks every changed path against the plan's Allowed paths: on the normal path, the publish step (`.github/agent-runtime/implement-publish.mjs`, which takes the plan's Allowed paths from the `plan_paths` job output of the prepare job, set before the agent starts); on the Factory path, its build check (`cli/src/factory/checks/allowed-paths.mjs`). It is every commit, not the final diff: a path an earlier commit changed and a later commit put back is still changed, and fails. A changed file on the forbidden list (`FORBIDDEN_PATHS` in `cli/src/factory/checks/allowed-paths.mjs`, in any letter case) fails whatever the Allowed paths say, so `docs/**` never covers `docs/.env`.

`cli/src/plan/scope.mjs` is groundwork: it tells a request for more scope from a violation and never treats a violating commit as a checkpoint, but no run calls it yet. Today the publish step refuses any bundle with a path outside the plan's scope, whether or not the agent asked for it.

## Approving a plan

A plan that needs a person says so in its first lines ("Approval required", "Split required"). The person decides in a comment on the issue, with one command per comment:

| Command                      | Effect                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/agent approve <n>`         | Authorises plan revision `n` as it shows: its scope, and for a split its displayed sub-issues. Work starts or resumes. |
| `/agent reject <n> <reason>` | Ends any approval of revision `n` and leaves the reason on the issue for the next plan. Apply `agent:plan` to replan.  |
| `/agent stop`                | Ends every approval on the issue. Work already done stays for a person.                                                |

The command must start its own line, outside a code fence and a quote. A malformed command (no revision, `/agent approve latest`, two commands in one comment) is answered once with what to write, and decides nothing.

**Who may decide.** The trusted job (`.github/workflows/agent-command-reusable.yml`, run from the default branch by `agent-command.yml` on each new issue comment, never on a pull request's) reads the comment as data and asks GitHub for the commenter's permission at that moment, not what the comment says. Write access or more is needed for every command, so a product stakeholder who can only read the repository cannot approve, reject or stop. A plan with sensitive paths (`approval_required`) also needs a maintainer or administrator, or a login named in the `approvers` input (or a member of a team in `approver_teams`), who still has write access. Automation, including `github-actions[bot]`, never decides.

**What a grant covers.** Approval is written back as one record comment by the trusted job, which carries the revision, a digest of the plan's scope (every Allowed path, every split entry's title, paths and blockers, and the risk), the approver and an expiry. It lasts `approval_lifetime_days` (7 by default, a whole number from 1 to 90). The implement run (`agent-implement-reusable.yml`, step "Check the plan's approval") lets a plan that needs approval go on only while a grant stands for its current revision and scope, is not expired, and its approver still holds the authority they needed. Refused, each with a one-line reply:

- a **stale** approval, for a revision other than the one shown (the reply names the current one);
- an **expired** grant, which the run refuses and a new `/agent approve <n>` replaces;
- a **repeated** approval while a grant stands, which starts nothing more, and a replay of the same comment, which writes nothing;
- an **unauthorised** one, for the reasons above;
- a revision that was **rejected**, which stays rejected even after a stop: replan it;
- a plan that needs no approval, or cannot be approved as it is (open questions, `ineligible`).

The implement run also stops any plan, approval or not, whose revision was rejected or that was stopped after it was written; a newer plan, or a later approval, lifts a stop. A newer plan, a changed scope, a rejection, a stop and a lost permission each end the grant. A record someone types by hand is void: only the engine's comments count.

**Resuming.** For the normal path, a recorded approval of an ordinary plan sets the handler's `resume` output, and the caller then starts the implement workflow for the issue with no second trigger and no label. It runs under the same switches and allowlist as the label trigger. A task of the Factory records the grant and leaves the rest to the Dispatcher ([Decision Requests](factory/decisions.md#approving-with-a-command)).

**Splits.** `/agent approve <n>` on a split plan creates the displayed sub-issues as native sub-issues of the parent, with a native blocked-by edge for each `blocked_by` entry, then posts the list once. A child gets no label and no approval: each needs its own plan, its own approval and its own pull request. The children are made before the approval is recorded, so a run that stopped half way finishes under the same event, keeps the children it made and sets no blocker twice. Approving again, or replaying the event, creates nothing more.

**Settings.** The reusable takes `approval_lifetime_days`, `approvers`, `approver_teams`, `planner_marker` and `trusted_plan_author`; the implement reusable takes the same `approvers` and `approver_teams`, so both judge an approver alike. A team is read with the job token, which an organisation may not let it do: name users where that is so. The kit files `.github/agent-runtime/agent-command.mjs` and `plan-evaluate.mjs` must be in the Consumer's checkout.

## Verified plan contract

Implement reads only a Verified plan comment that:

- starts with the trusted marker
- is authored by the trusted bot login
- is newer than the latest questions comment from the same trusted author, if one exists
- is extracted to `verified-plan.md` for this run only

`verified-plan.md` is removed and must not be committed.

## Implementer contract

- implement only from Verified plan
- open a draft PR, or post the exact error plus compare link (through the Launcher, a trusted job does both)
- no merge, approve, or mark-ready actions
- no edits to `.github/workflows`, `.github/actions/`, or the Kit-owned `.github/` paths; the full list of limits is in [Agent limits](#agent-limits)
- verify commands are caller-owned inputs
- branch naming is caller-owned: `branch_prefix` (default `{{harness}}/`, which fills in `claude` on `claude-code` and the harness's own name otherwise; at most 24 characters once filled in) and `branch_name_template` (must contain `{{entityNumber}}`; a re-run whose name already exists falls back to default naming), checked before the agent runs

## Reviewer contract

- on-demand review of a pull request (`pr_number`, `head_sha`, `base_sha`, `base_ref`)
- report three axes: Standards, Spec, Correctness
- every finding, on all three axes and nits included, is an inline review thread, anchored on the changed line that causes it ([ADR 0011](adr/0011-every-review-finding-is-a-thread.md)); a finding about an unchanged line or a missing file goes on the changed line that causes it and names the real location in its first sentence, and one with no fitting line goes on the first changed line of the most relevant changed file
- the Standards axis also reports a **Docs-impact finding** when the diff leaves a doc page saying the old thing; it does not block the change. A Consumer can steer which pages the reviewer reads with a **Docs map** (one that `AGENTS.md` or `CLAUDE.md` names, else a file named `docs-map.md`); without one, or for a changed path the map does not cover, it searches the docs. Like every finding, it is an inline review thread ([ADR 0011](adr/0011-every-review-finding-is-a-thread.md))
- where the repository's documented rules limit code comments, the Standards axis also reports each added comment that breaks them
- the **Review report**, a comment a trusted step writes: under each axis, one entry per thread, linking it, and no finding of its own; what the reviewer checked and found fine goes below a `### Checked` line at the end of the axis, and on re-review the earlier findings the head fixed go below a `### Fixed` line; neither is an entry
- on re-review, the reviewer's brief lists its open threads with their latest Verdict (read only from the Review responder's marked replies; no reply text reaches it). It posts no second thread for a finding, stays silent on a Verdict it accepts, and disputes one in a reply (its result's `replies`), which a trusted step posts on the thread, putting it back on the next Work list
- in the Factory, a review that fails only on declined Blocking threads is held: the sweep starts no Response round and no rebuild, and asks a person ([held declined threads](factory/review.md#held-declined-threads))
- Spec axis uses a Verified plan when the PR (or `issue_number`) names one
- without a Verified plan, the Spec axis uses the latest issue comment that starts with `<!-- agent-kit-brief -->` and is written by a login in `trusted_spec_authors` (empty by default, which turns this off; logins match exactly, and an invalid value fails the review); a triage agent brief can carry the marker to become the spec
- no push or product execution, no auto-fix
- fork pull requests are a no-op; do not switch the Caller to `pull_request_target`
- the review Caller's job grants `actions: write` (with `contents: read`, `issues: read`, `pull-requests: write`) for the `handoff` job, which runs only when `response_mode` is `auto`; see [Review response](review-response.md#auto-mode)

## The plan through the Launcher

On every harness ([the harnesses the plan runs on](harnesses.md#which-harness-runs-each-stage)), the plan workflow runs the planner on Agent-kit's **Launcher** ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md)): it installs gVisor and this release's CLI, and calls `agent-kit stage plan`. A trusted step holds the allowlist, writes the brief with the fenced issue text and consumes the label. How the run is bounded:

- **Support Level.** A pair at [`documented`](harnesses.md#support-levels) still runs the plan, with a warning in the run summary.
- **Credential.** `claude_code_oauth_token` or `anthropic_api_key` on `claude-code`, `openai_api_key` on `codex`, `gemini_api_key` on `gemini` and `antigravity` (no Google sign-in), held by the model proxy outside the sandbox. The agent holds a placeholder, and no GitHub token of any kind. `cursor` is the exception, in the weaker form ([ADR 0025](adr/0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md)): Cursor's backend cannot sit behind the model proxy, so `cursor_api_key` itself sits in the sandbox, which reaches Cursor's hosts alone through the Launcher's allowlist proxy, and the Launcher refuses a result or commit that holds the key ([details](harnesses.md#cursor-cli)). A run without the key fails in the first step.
- **Model and effort.** An empty `model` is `claude-opus-5-5` on `claude-code`, `gpt-6.2-sol` on `codex`, `gemini-3.1-pro` on `antigravity` and `auto` on `gemini` and `cursor`. `codex` also takes `ultra` as an effort; Gemini CLI and Cursor CLI have no effort setting, and on `antigravity` each model takes only some of `low` to `max`. Another provider's model of the Stage's own fails the run, and one inherited from `AGENT_KIT_MODEL` is dropped for the default.
- **Sandbox and tools.** The checkout is the default branch's tip. The harness runs under gVisor with the network cut to the model proxy (`cursor`: to the Launcher's allowlist proxy, which reaches Cursor's hosts alone; [Cursor CLI](harnesses.md#cursor-cli)). It has a shell and may write, in a disposable copy of that commit, with the harness's own config left out. There is no tool list: what bounds the plan is the sandbox.
- **Limits.** Setup 10 minutes, the plan 20 minutes, 60 turns where the harness has a turn limit (Codex CLI has none) and 5,000,000 tokens. The job's timeout is 50 minutes. A run completes only when the harness exits cleanly and leaves a valid result.
- **The Stage result** is one UTF-8 Markdown file with a [plan or questions heading](#plan-outcomes) followed by its content. It permits tabs and line endings as control characters and caps the result at 256 KiB, 60,000 characters, and 2,000 lines.
- **Publishing.** A separate `publish` job, where no agent runs, validates the result, posts the comment with the job token as `github-actions[bot]`, and applies the [triage outcome](#plan-outcomes). The job writes a distinct marker for each outcome. Every `@` mention gets a zero-width space after the `@`, and every `<!--` is escaped. That holds inside code blocks too.
- **Publication failures.** An incomplete run or a missing, invalid, or oversized result produces no plan or questions comment. If updating the triage labels fails after publication, the comment stays on the issue and the run reports the label failure.
- **Status comment.** A trusted step posts one comment (Stage, harness, run link) on the issue when the run starts, and edits it to the outcome. It carries no agent text.
- **Transcript.** The raw transcript and the error output stay in files on the runner: nothing reads or uploads them, so they end with the job.

In the kit's own repository alone, the run is a [Proving run](harnesses.md#proving-runs).

**The Factory's plan.** The reusable takes three more inputs for the Factory's plan Stage ([docs/factory/plan.md](factory/plan.md)): `factory` (off by default), `factory_claim` and `factory_attempt`. With `factory` off, nothing above changes. With it on, the planner also writes a Plan header (the header and its eligibility check are shared with the normal path, which also asks the planner for it), and the publish job runs `node .github/agent-factory/sweep.mjs plan-publish` instead of `plan-comment.mjs`: it checks the header, applies the risk rules from the base branch and posts the numbered plan comment, or a failure note. Only the `factory-plan` Caller sets it. With `factory` on, the plan's limits (`limits.plan`) reach the Launcher as `--max-turns`, `--max-tokens` and `--scan-minutes`, the Launcher writes its usage (`--usage`), and the `plan` job exposes `stage_code` and `stage_usage` outputs for the Caller's release comment: [docs/factory/limits.md](factory/limits.md).

**The Factory's build.** The implement reusable takes the same three inputs for the Factory's build Stage ([docs/factory/build.md](factory/build.md)): `factory` (off by default), `factory_claim` and `factory_attempt`. With `factory` off, nothing here changes. With it on, the implementer builds from the latest plan and its Allowed paths, and its diff is checked against them before the push; the run needs `app_id` and no `verify_commands`, and the publish job alone holds the App's token and opens the pull request, which closes the issue. The build's limits are the row of `limits.build` that the latest plan's Task size names ([docs/factory/limits.md](factory/limits.md)), passed to the Launcher with `--usage`; the reusable exposes `stage_code`, `stage_usage` and `factory_ending` outputs.

## The implementer through the Launcher

On every harness ([the harnesses the implementer runs on](harnesses.md#which-harness-runs-each-stage)), the implement workflow runs the implementer on Agent-kit's **Launcher** ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md)): it installs gVisor and this release's CLI, and calls `agent-kit stage implement`. No agent writes to GitHub ([ADR 0026](adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)), and the work moves through jobs of their own:

1. **`prepare`** checks the settings, reads the base branch's head, names the branch from `branch_prefix` and `branch_name_template`, and posts a kit-written status comment on the issue.
2. **`launch`**, with a read-only job token, takes the Verified plan and the fenced issue text into the brief and runs the harness in the sandbox. The sandbox's copy of the base commit is a git repository holding that one commit, with no remote and no history. The agent commits there. Two things come out: the **Stage result**, a JSON file with the pull request's `title` and `body`, and a **git bundle** of the commits.
3. **`publish`**, where no agent runs, validates both and pushes the branch with the job token, or with [your own GitHub App's](#your-own-github-app-optional). The bundle must be a straight line of at most 20 non-merge commits on the commit the run started from, add no symbolic link or submodule, touch no workflow file, no local action (`.github/actions/`) and no protected path, hold no path unsafe to check out on Windows, and carry no commit message that puts a closing keyword (close, fix or resolve) before an issue reference. The protected paths are [Review response's](review-response.md#refusals-and-protected-paths), plus every built-in harness's instruction files and config at any depth, as [`HARNESS_NAMES` in `implement-publish.mjs`](../.github/agent-runtime/implement-publish.mjs) lists them (such as `GEMINI.md` and `.codex/`; Antigravity CLI's `.agent/`, `_agent/` and `_agents/` are among them). One bad commit and nothing is pushed. The push creates the branch and never moves one that exists.
4. **`verify`** runs `setup_commands` and `verify_commands` on the pushed commit, [in the sandbox](#the-sandbox-image-and-setup), with no agent, no model key and no write credential. A failure leaves the branch for a human to inspect, and no pull request opens.
5. **`draft-pr`** opens the pull request, always a draft, with the same token as the push, through the Kit-owned pull request runner ([ADR 0050](adr/0050-pull-requests-go-through-one-kit-owned-runner.md)). The body is in the runner's sections: the kit writes them, with `Closes #<issue>` under Issues, the contract notes under Changes and `**Reversible:** no — not assessed` as the last line; the agent's title and body are untrusted text, capped at 200 and 20,000 characters, with mentions, issue references, HTML tags and HTML comments broken, and the body is quoted under Changes. A pull request already open for the branch is left as it is, so a re-run of the job writes over nothing. Without an App of your own, it then starts the held run of `ci_workflow`.

- **Support Level.** The pairs start at [`documented`](harnesses.md#support-levels): the implementer runs, with a warning in the run summary.
- **Credential, model and effort.** As on [the review's Launcher path](#the-review-through-the-launcher). The agent holds a placeholder key (on `cursor`, the real key: [Cursor CLI](harnesses.md#cursor-cli)) and no GitHub token of any kind.
- **Sandbox and tools.** gVisor, with the network cut to the model proxy (`cursor`: to the Launcher's allowlist proxy, which reaches Cursor's hosts alone; [Cursor CLI](harnesses.md#cursor-cli)), so a command of the agent's that needs the network fails: what the project needs is installed by `setup_commands` [before the cut](#the-sandbox-image-and-setup). The harness's own config is left out of the copy and instruction files come from the trusted commit. There is no tool list: what bounds the implementer is the sandbox.
- **Limits.** Setup 20 minutes (the image and `setup_commands`), the implementer 60 minutes (the verify job: 35 minutes for `verify_commands`), 200 turns where the harness has a turn limit and 40,000,000 tokens. A run a limit stops, one with no commit and one with a missing or invalid result fail with nothing pushed.
- **CI.** A pull request opened with the job token has its `pull_request` runs held for approval. `ci_workflow` names the one whose held run the flow starts; empty leaves it for a human ("Approve workflows to run"). With [your own GitHub App](#your-own-github-app-optional), CI starts on its own and `ci_workflow` is ignored.
- **Repository setting.** "Allow GitHub Actions to create and approve pull requests" must be on, or `draft-pr` fails and posts the error and a compare link on the issue. A pull request your own GitHub App opens does not need it.
- **Caller permissions.** The Caller's implement job must grant `actions: write` and `packages: read` beside `contents`, `issues` and `pull-requests`, as the example Caller does. GitHub refuses the whole run otherwise. It needs no `id-token: write` from `v1.0.0-beta.20` on; a Caller pinned to an older tag must keep granting it, at the workflow level and on the implement job.
- **Files to copy.** `.github/agent-runtime/`, `.github/agent-review-response/` and `.github/agent-factory/` (the pull request runner) at the tag your Caller pins, on the default branch.

In the kit's own repository alone, the run is a [Proving run](harnesses.md#proving-runs).

### The sandbox image and setup

The `launch` and `verify` jobs run in one **Sandbox image**, and nothing of the project runs on the runner ([ADR 0029](adr/0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md)).

Four Caller inputs shape it: `sandbox_image` (your toolchain), `setup_registries` (the hosts setup may reach), `setup_commands` (the script that installs dependencies, and starts any service the checks need) and `setup_paths` (what setup makes outside the workspace that the agent needs). The [reference](reference.md#implement) says what each takes and what it means when empty.

- **The image.** The kit's image is the harness's own Harness image ([ADR 0029](adr/0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md) lists what its base holds). A `sandbox_image` must be glibc Linux (Alpine is refused) with git and bash, and its user must be able to write `/workspace`. The Launcher builds it plus `/opt/agent-kit`, the pinned harness, once per job. A digest is recommended. A tag is accepted: `prepare` resolves it once, the log records the digest, and both jobs run that digest.
- **A private image** is pulled from GHCR only, by a step before the Launcher, with the job token and `packages: read`; the login is removed when the step ends, and the Launcher holds no token.
- **Setup** runs in a setup container of its own, from the same image, in the copy of the checkout, as `bash -eo pipefail` ([ADR 0047](adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md)). Its one way out is a proxy on the runner that forwards to `setup_registries` alone (ports 80 and 443 unless a host names one), set in `HTTP_PROXY` and `HTTPS_PROXY`; a tool that ignores them has no network. Then the network is cut and checked from the host, the setup container is removed with every process setup left, and the agent or `verify_commands` run in a fresh container from the same image, with the harness from the image.
- **What setup leaves.** Only this crosses to the fresh container: the workspace, with the dependency folders setup left in it (`node_modules/`, `.venv/`); and the absolute paths `setup_paths` names, one per line. The Launcher takes them out as one archive and checks it on the host before any of it goes in. Then the checkout is put back from the trusted commit, with no harness config and no instruction file but the commit's, and `.git/` is made again from it. Nothing else setup wrote crosses: not a system-wide install (`apt-get`, `npm install -g`, `pip install` without `--user`), a home folder's config, `.git/` or the harness's files, and no process of setup's runs beside the agent. Environment variables it sets do not reach later commands either. `setup_paths` refuses the harness's install and config, the shell's and git's config, `/etc`, `/tmp` and the folders the image's programs and libraries live in ([reference](reference.md#implement)); a Playwright cache (`/root/.cache/ms-playwright`) or a Python user site (`/root/.local/lib`) is the kind of path it is for. Packages a `pip install --user` puts there cross, but their console scripts in `~/.local/bin` do not, so call Python tools as modules: `python -m pytest`, not `pytest`.
- **No Docker.** A service, such as a database, goes into your `sandbox_image` and starts in `setup_commands`.
- **Verify** copies the whole pushed commit in, runs `setup_commands` again with the same registries in a setup container, and runs `verify_commands` with `bash`, with no network, in a fresh container that takes the same things. `CI` is `true` in both.

The [setup presets](../examples/setup-presets/) hold the values for Node.js, Python and both; the Python ones install with `pip install --user` and name `/root/.local/lib` in `setup_paths`.

### Your own GitHub App (optional)

By default the two pushes that need CI to start, the implement publish and the [Review response](review-response.md#ci-on-the-pushed-commits) push, use the job token, and `ci_workflow` starts the held run. A GitHub App of your own is recommended instead: CI then starts on its pushes with no held run ([ADR 0026](adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)):

1. [Create an App](https://github.com/settings/apps/new) with repository permissions **Contents** and **Pull requests**, both read and write, with its webhook off. Install it on the repository, and generate a private key.
2. Set the repository variable `AGENT_KIT_APP_ID` (the App ID or Client ID) and the secret `AGENT_KIT_APP_PRIVATE_KEY`: `gh secret set AGENT_KIT_APP_PRIVATE_KEY < your-app.private-key.pem`.
3. In each implement and Review response Caller job, pass `app_id: ${{ vars.AGENT_KIT_APP_ID || '' }}` under `with:` and `app_private_key: ${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}` under `secrets:` (commented lines in the example Callers). `secrets: inherit` does not pass it. On a [Factory](factory/setup.md) whose key `factory setup` stored as a `factory-publish` environment secret, an implement or Review response Caller outside the Factory cannot read it: leave both inputs out of that job, and it pushes with the job token.

Its token is minted only in the trusted publish jobs, where no agent runs (`publish` and `draft-pr` here, `publish` in Review response), for this repository alone, with those two permissions, and revoked when the job ends. It makes exactly these writes: the implement push, the draft pull request and the Review response push. The pull request's author is then your App, CI starts on it with no approval, and `ci_workflow` is ignored, with a log line. Every comment, thread, reply and Verdict stays on the job token. One of the two settings without the other fails the run, naming the missing one, and a token that cannot be minted fails the job rather than falling back to the job token.

The one flow that cannot do without it is [conflict resolution](resolve-conflicts.md): its run ends at its GitHub App setup check, with nothing pushed, unless both are set and passed. `agent-kit doctor` fails a resolve Caller (a job of `agent-resolve-conflicts-reusable.yml`) when neither is set.

No Stage needs the Claude GitHub App. Keep your App off every [ruleset bypass list](repository-hardening.md); `agent-kit doctor` [checks the setup](adopt.md#check-an-adoption-with-doctor).

## The review through the Launcher

On every harness ([the harnesses the review runs on](harnesses.md#which-harness-runs-each-stage)), the review workflow runs the reviewer on Agent-kit's **Launcher** ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md)): it installs gVisor and this release's CLI, and calls `agent-kit stage review`. Trusted steps hold the gate, restore the trusted branch's runtime, pick the Spec source and list the open threads. How the run is bounded:

- **Support Level.** A pair at [`documented`](harnesses.md#support-levels) still runs the review, with a warning in the run summary.
- **Credential.** `claude_code_oauth_token` or `anthropic_api_key` on `claude-code`, `openai_api_key` on `codex`, `gemini_api_key` on `gemini` and `antigravity` (no Google sign-in), held by the model proxy outside the sandbox. The agent holds a placeholder, and no GitHub token of any kind. `cursor` is the exception, in the weaker form ([ADR 0025](adr/0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md)): Cursor's backend cannot sit behind the model proxy, so `cursor_api_key` itself sits in the sandbox, which reaches Cursor's hosts alone through the Launcher's allowlist proxy, and the Launcher refuses a result or commit that holds the key ([details](harnesses.md#cursor-cli)). A run without the key fails in the first step.
- **Model and effort.** An empty `model` is `claude-opus-5-5` on `claude-code`, `gpt-6.2-sol` on `codex`, `gemini-3.1-pro` on `antigravity` and `auto` on `gemini` and `cursor`. `codex` also takes `ultra` as an effort; Gemini CLI and Cursor CLI have no effort setting, and on `antigravity` each model takes only some of `low` to `max`. Another provider's model of the Stage's own fails the run, and one inherited from `AGENT_KIT_MODEL` is dropped for the default.
- **Sandbox and tools.** The harness runs under gVisor with the network cut to the model proxy (`cursor`: to the Launcher's allowlist proxy, which reaches Cursor's hosts alone; [Cursor CLI](harnesses.md#cursor-cli)). It has a shell and may write, in a disposable copy of the head, with the harness's own config left out and instruction files from the trusted commit. There is no tool list: what bounds the review is the sandbox.
- **What it sees.** The brief holds the skill, the Spec source, the reviewer's open threads and the pull request's title and description; the diff and the commit log are files beside it.
- **Limits.** By default setup 10 minutes, the review 30 minutes, 120 turns where the harness has a turn limit (Codex CLI has none) and 10,000,000 tokens. The Caller can raise or lower each with the `setup_minutes`, `scan_minutes`, `max_turns` and `max_tokens` inputs; the two clocks together stay at most 100 minutes, or the run fails before the agent starts. The job's timeout is 130 minutes. A run completes only when the harness exits cleanly and leaves a valid result.
- **The Stage result** is one JSON file: `entries` under the three axes, each with its `severity` (`blocking` or `nit`): a new finding with its `path`, `line`, `summary` and `body`, or one an open thread already holds, with that `thread`'s url, `fixed` and `checked` notes per axis, and `replies`.
- **Publishing.** A separate `publish` job, where no agent runs, posts every new entry as **one pull request review** with the job token, as `github-actions[bot]`. A finding whose line is not in the diff is moved to the first changed line of its file (the first line it adds, else the first it deletes), else of the first changed file, under a first line that names the location it claimed; none is dropped. The job then writes the **Review report** from the threads it posted, and posts the replies. Each entry of the result carries a `severity`, `blocking` or `nit`, which the job writes on the new thread (a hidden mark and a **Blocking** or **Nit** label) or, when a re-review changes it, as a reply on the existing one. The report opens with the **Review result**: "Changes requested" while any Blocking finding is open, else "No blocking findings", for the head it names; it tags each entry with its severity, lists the reviewer's open threads no entry names under `## Still open from earlier reviews`, and closes with the counts by severity and by axis (a collapsed section of full texts follows them when a line was shortened). It never submits a GitHub approval.
- **Nothing half-lands.** Nothing is published, and the run fails, when the review did not complete, when the result is over one of these caps (100 entries, 100 replies, 50 notes in a list, 1,000 in a finding's path, 10,000 in its body, 4,000 in a reply, 256 KiB in the file, 60,000 characters of report), when an entry or a reply names a thread that is not one of the reviewer's open threads in the brief, when there is a new finding and the diff has no changed line to put it on, or when a force push or a deleted branch during the run has left the reviewed commit on no branch. A summary or a note over 500 characters is not refused: it is shortened to that, ending `… [cut by Agent-kit]`, and published. The report ends with a collapsed section, **Full text of … shortened lines**, holding the whole of each; when that section would take the report past its 60,000 characters, it is left out, the run says so in a notice, and the review is published without it. Agent text is published unable to mention anyone or to hide in an HTML comment, and in the Review report it cannot name the header's `agent-kit-review` marker either, so the header stays the one line that does. A write GitHub refuses partway can leave the threads without a report: running the failed job again posts what is missing, and no thread twice.
- **Status comment.** A trusted step posts one comment (Stage, harness, run link) when the run starts, and edits it to the outcome. It carries no agent text.
- **Transcript.** The raw transcript and the error output stay in files on the runner: nothing reads or uploads them, so they end with the job.
- **Files to copy.** `.github/agent-runtime/review-threads.mjs` must be on the trusted commit, with the rest of `.github/agent-runtime/` at the tag your Caller pins.

In the kit's own repository alone, the run is a [Proving run](harnesses.md#proving-runs).

**The Factory's review.** The review reusable takes one more input for the Factory's review Stage ([docs/factory/review.md](factory/review.md)): `factory` (off by default). With it off, nothing above changes. With it on, the publish job runs `review-threads.mjs publish --factory`, which also counts each Ruling in the pull request body that does not hold (ADR 0040) and says the merge gate decides. Every report through the Launcher, with `factory` on or off, carries the strict header line (the Review result, the head and the count of open Blocking findings) and the result in words ([ADR 0054](adr/0054-the-review-result-is-shown-in-the-report-never-as-a-github-approval.md)). With `factory` on it also takes `factory_flags` (the Launcher's limit flags, only as `--max-turns <n> --max-tokens <n> --scan-minutes <n>`, in place of `scan_minutes`, `max_turns` and `max_tokens`) from the Caller's trusted job, and exposes `stage_code` and `stage_usage` outputs: [docs/factory/limits.md](factory/limits.md). The reusable writes no commit status: the `factory-review` Caller's own jobs do, from that header.

## Agent limits

What each agent can change, read and run. "Cannot" means a deny rule, a hook or a tool that is not granted stops it, not that the agent is asked to avoid it. Each row names the file to update if the limit changes.

| Agent                                                                                                                                                                                                                          | Can edit                                                                                                                                                                                                                                                                           | Cannot edit                                                                                                                                                                               | Can run                                                                                                                                                                                                                    | When a task needs more                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Plan** through the [Launcher](#the-plan-through-the-launcher) (`agent-plan-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/plan.mjs`, `plan-comment.mjs`)                                                                 | A disposable copy of the default branch's tip inside a gVisor sandbox. Nothing it changes is kept: only the result, the transcript and the error output come out.                                                                                                                  | The runner, its checkout and GitHub: the sandbox mounts nothing and holds no GitHub token or model key (`cursor` holds its own key: [the weaker form](harnesses.md#cursor-cli)).          | A shell and any command, inside the sandbox, whose only network route is the model proxy (`cursor`: the allowlist proxy to Cursor's hosts, [the weaker form](harnesses.md#cursor-cli)). Web and server-side tools are off. | It writes one result. A trusted job posts it.                                                              |
| **Implement** through the [Launcher](#the-implementer-through-the-launcher) (`agent-implement-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/implement.mjs`, `implement-publish.mjs`)                                      | A disposable copy of the base inside a gVisor sandbox. Only its commits and its result come out, and the `publish` job refuses a bundle that touches a workflow file, a local action or a protected path.                                                                          | `.github/workflows/`, `.github/actions/`, [Review response's protected paths](review-response.md#refusals-and-protected-paths) and every built-in harness's instruction files and config. | A shell and every local tool of the harness, with no network beyond the model proxy (`cursor`: the allowlist proxy to Cursor's hosts, [the weaker form](harnesses.md#cursor-cli)) and no GitHub token.                     | It skips the file and says so in the PR body; a commit that changes one fails the run with nothing pushed. |
| **Review** through the [Launcher](#the-review-through-the-launcher) (`agent-review-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/review.mjs`, `review-threads.mjs`)                                                       | A disposable copy of the head inside a gVisor sandbox. Nothing it changes is kept: only the result, the transcript and the error output come out.                                                                                                                                  | The runner, its checkout and GitHub: the sandbox mounts nothing and holds no GitHub token or model key (`cursor` holds its own key: [the weaker form](harnesses.md#cursor-cli)).          | A shell and any command, inside the sandbox, whose only network route is the model proxy (`cursor`: the allowlist proxy to Cursor's hosts, [the weaker form](harnesses.md#cursor-cli)). Web and server-side tools are off. | It reads the diff and log files its brief names and writes one result. A trusted job posts it.             |
| **Review response** through the [Launcher](review-response.md#the-responder-through-the-launcher) (`agent-review-response-reusable.yml`, `cli/src/stage/review-response.mjs`, `review-response-publish.mjs`)                   | A disposable copy of the pull request's head inside a gVisor sandbox. Only its commits and its replies and Verdicts come out, and `publish` refuses a bundle that touches a workflow file, a local action or a protected path, and a result that names a thread the brief did not. | `.github/workflows/`, `.github/actions/`, every harness's instruction files and config, and the same paths as the implementer.                                                            | A shell and every local tool of the harness, with no network beyond the model proxy and no GitHub token. Web and server-side tools are off.                                                                                | The finding is declined with a reply.                                                                      |
| **Security audit** through the [Launcher](security-audit.md#the-audit-through-the-launcher) (`security-audit-reusable.yml`, `cli/src/stage.mjs`, `cli/src/stage/audit.mjs`, `cli/src/stage/workspace.mjs`, `cli/src/harness/`) | A disposable copy of the checkout inside a gVisor sandbox. Nothing it changes is kept: only the report, the transcript and the error output come out, and staged steps publish them.                                                                                               | The runner, its checkout and GitHub: the sandbox mounts nothing and holds no GitHub token or model key (`cursor` holds its own key: [the weaker form](harnesses.md#cursor-cli)).          | A shell and any command, inside the sandbox, whose only network route is the model proxy (`cursor`: the allowlist proxy to Cursor's hosts, [the weaker form](harnesses.md#cursor-cli)). Web and server-side tools are off. | It reports what it found.                                                                                  |

The harness's own config the Consumer commits, such as `.claude/settings.json`, is left out of every sandbox's copy, so its permission rules and hooks do not apply there; instruction files come from the trusted commit.

### Review response's protected paths

The sandbox does not block an edit to a protected path: a commit to one fails validation in `publish`, and none of the round's commits are pushed. The protected paths are the kit's fixed list, generated from the trusted script in [Refusals and protected paths](review-response.md#refusals-and-protected-paths), plus the Caller's `extra_protected_paths`.

A pull request that already changes a protected path gets no round. The full rules are on that page too.

### Two protected lists

The implementer is held to [Review response's list](review-response.md#refusals-and-protected-paths), plus every built-in harness's instruction files and config. A pull request that changes a protected path gets no Review response round. See [why Review response is stricter](security-model.md#review-response).

### Issues that need a workflow change

An issue that needs a change under `.github/workflows/`, `.github/actions/` or a protected path needs a human. Give it `ready-for-human` rather than `agent:implement`. If the implementer gets one anyway, it skips those files and says so in the PR body; a commit that changes one fails the run with nothing pushed.

The reasons for each limit: [Workflow controls](security-model.md#workflow-controls).

## Runner controls

No hook confines the agent: the gVisor sandbox confines what it reads and runs. The runner needs Docker and gVisor, which each job installs (GitHub-hosted `ubuntu-latest` takes both).

Checkouts set `persist-credentials: false`, and no GitHub token reaches the agent. The implementer's pull request is opened with the job token, which then starts the held `ci_workflow` run, or with [your own GitHub App](#your-own-github-app-optional).

Toolchain install belongs in `setup_commands`.
