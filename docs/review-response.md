# Review response First-class flow

Review response closes the loop after a review: plan → implement → review → **respond to the review**. It answers the code review on a pull request. Each unresolved review thread the reviewer started is a **Finding**, and each Finding gets a **Verdict**: `fixed` (one commit), `addressed` (the branch already handles it) or `declined` (with a reason). Setup steps: [Getting started](getting-started.md). Every input and secret: [reference.md](reference.md#review-response). Why the CI flow is built the way it is: [ADR 0005](adr/0005-review-responder-holds-no-write-credential.md).

The whole procedure lives in one Portable skill, [`address-pr-review`](../skills/address-pr-review/SKILL.md). You can run it yourself in any repository, with no CI at all. The CI flow runs the same skill unattended, and keeps for itself what an unattended agent must not be trusted with: the gate, the Work list, checking and pushing its commits, and speaking on the pull request.

Terms used here (Review responder, Finding, Work list, Verdict, Response round, Handoff, Maintainer guidance) are defined in the [glossary](../GLOSSARY.md#review-response).

## Run the skill yourself

Install it once, in your own skills directory ([Install individual skills](install-skills.md)), or adopt the kit, which copies it to `.agents/skills/address-pr-review/` (linked from `.claude/skills/` for Claude Code). It needs Node 22 or later, `git`, and `gh` signed in to the repository. From the root of the repository the pull request belongs to:

```text
/address-pr-review 42
```

One run is one **Response round** per pull request you name:

1. It reads the optional config, `address-pr-review.config.{yml,yaml,json}` at the repository root (keys `reviewer_logins`, `working_dir`, `worktree`, `commit_command`, `push_command`; see [ADAPTER.md](../skills/address-pr-review/ADAPTER.md)). A problem in the config stops the run, with its line.
2. It refuses a pull request that is closed or comes from a fork, and records the head as the round's start.
3. It builds the **Work list**: unresolved threads whose first comment a login in `reviewer_logins` wrote (default `github-actions`), oldest first, outdated threads included, at most 20. The kit's own reviewer posts every finding as such a thread, so in CI the Work list covers every finding of its review ([ADR 0011](adr/0011-every-review-finding-is-a-thread.md)); its Review report only links them (its tracking comment on `claude-code`; through the [Launcher](plan-implement-review.md#the-review-through-the-launcher), a comment the workflow writes). It says how many were left for the next round. It also shows top-level comments and requested-changes reviews by trusted people, and asks whether each one is a finding.
4. Each finding gets a provisional Verdict. A finding with no single clear fix (more than one reasonable fix, a behaviour change nobody asked for, work for its own issue, a finding it thinks is wrong) goes into **one batched question** with a recommendation.
5. It fixes in a `git worktree` under `working_dir` (default `tmp/address-pr-review`, which must be gitignored), so your checkout never moves. One commit per fixed finding, after the checks that cover it.
6. It shows you one batch: the commits, every reply in full, and which threads it will resolve. Nothing is pushed or posted until you confirm.
7. It pushes to the pull request's own head branch (never force, never another branch, not at all if the branch moved during the round), then posts the replies and resolves what [the resolution rule](#the-resolution-rule) allows.

Run by a person, guidance counts only from thread replies by `OWNER`, `MEMBER` or `COLLABORATOR`. Anyone else's reply is shown to you, labelled as untrusted, and never acted on. One pass per run: it never polls, waits for CI or merges. Run it again after the next review.

## The CI flow

| Piece                  | Where                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reusable workflow      | `.github/workflows/agent-review-response-reusable.yml`                                                                                                                                                                                                                                                                                                                                                                                   |
| Caller example         | [`examples/review-response-caller.yml`](../examples/review-response-caller.yml), or `npx @mnaimfaizy/agent-kit init --flows review-response`                                                                                                                                                                                                                                                                                             |
| Trusted script         | `.github/agent-review-response/review-response.mjs` (Kit-owned)                                                                                                                                                                                                                                                                                                                                                                          |
| Skill                  | `.agents/skills/address-pr-review/` (Kit-owned); `skill_path` names another `SKILL.md`, read from your default branch and not through a symbolic link                                                                                                                                                                                                                                                                                    |
| Trigger label          | `agent:address-review` on a pull request (`trigger_label`), consumed by the gate                                                                                                                                                                                                                                                                                                                                                         |
| Kill switch            | `AGENT_KIT_REVIEW_RESPONSE_ENABLED`: the flow runs only when it is `true`, whatever the Agent flow's switch says                                                                                                                                                                                                                                                                                                                         |
| Mode                   | `AGENT_KIT_REVIEW_RESPONSE_MODE`: exactly `auto` turns on [auto mode](#auto-mode); anything else, or unset, is manual                                                                                                                                                                                                                                                                                                                    |
| Harness, model, effort | The Review response row of [the stage settings table](getting-started.md#8-turn-the-flows-on-kill-switch-variables) names this flow's variables, the shared ones they fall back to and the defaults                                                                                                                                                                                                                                      |
| Secret                 | `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token`, or `ANTHROPIC_API_KEY` (the token wins when both are set); `OPENAI_API_KEY` for `codex`, `GEMINI_API_KEY` for `gemini` and `antigravity`. GitHub access is the job token, with no Claude GitHub App and no personal access token; [your own GitHub App](plan-implement-review.md#your-own-github-app-optional) (`app_id`, `app_private_key`) is optional and makes the push alone. |
| Caller permissions     | `contents: write`, `pull-requests: write`, `actions: write`, `packages: read`. Only the publish job holds all three writes (the gate holds `pull-requests: write`); the job that runs the agent gets read-only. `packages: read` pulls a private `sandbox_image` from GHCR.                                                                                                                                                              |

The Caller owns its toolchain and checks, the same way the implement Caller does: `setup_commands` runs before the agent, in a setup container of its own, in `sandbox_image` (empty is the kit's image, with Node.js and Python 3), and reaches only the hosts `setup_registries` names, one per line (empty is no network). The agent then runs, with no network, in a fresh container that takes only the workspace, with the dependency folders setup left in it, and the absolute paths `setup_paths` names ([ADR 0047](adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md)): a system-wide install does not reach it, and no process of setup's runs beside it. A [setup preset](../examples/setup-presets/) is these values, which `agent-kit init --preset` writes into this Caller; the copy is yours. A preset does not pin your toolchain: the image holds it, so name the version you need in `sandbox_image`, and put a service in that image too, since the sandbox has no Docker. `verify_commands` are the checks the agent runs before each fix commit; it runs them in the sandbox, with no network, so install everything in `setup_commands`, and in `verify_commands` call the installed tools directly (`.venv/bin/pytest`, `npm test`, or `python -m pytest` after a Python preset's `pip install --user`). Both are code the job runs: never build them from issue or pull request text. `format_commands` (optional) is a formatter the agent runs on its edits before the checks, in the same sandbox, such as `npx prettier --write .`; without one, it has to match the repository's format by hand, which a Markdown table rarely survives. During a round the kit writes `review-response-brief.md`, and the agent `review-response.json`, in the workspace root. Git ignores them through `.git/info/exclude`, but formatters such as prettier do not read that file: add `/review-response-brief.md` and `/review-response.json` to your formatter's ignore file (`.prettierignore`), or `prettier --check .` fails on the brief whatever the agent changed. The other inputs are `allowlist_actors`, `reviewer_logins`, `extra_protected_paths`, `sandbox_image`, `setup_registries`, `setup_paths`, `ci_workflow`, `app_id` (with the `app_private_key` secret), `harness`, `model` and `effort`; [reference.md](reference.md#review-response) has each one.

### What a round does

A round is three jobs, and each holds only what it needs:

1. **gate** checks the Kill switch and the Allowlist, consumes the label, and reads the pull request live from the API. It refuses what no round may run on ([below](#refusals-and-protected-paths)), and records the head commit and the **trusted commit**: the default branch's tip, read now.
2. **launch** builds the pull request's code, so it holds `contents: read`, `pull-requests: read`, `packages: read`, no `id-token`, and no credential that can write to GitHub. It runs the harness [in a sandbox](#the-responder-through-the-launcher). Its commits leave as a git bundle and its replies and Verdicts as a result file, both data.
3. **publish** runs on a fresh runner with only the trusted commit checked out, and is the only job that pushes or starts a run. It pushes nothing if the branch moved during the round. It accepts the bundle only as a straight line of at most 20 ordinary commits on the start head, with no merge, symlink or submodule, no protected, workflow or Windows-unsafe path, no commit message that puts a closing keyword (close, fix or resolve) before an issue reference or carries a `Co-authored-by:` or `Signed-off-by:` trailer, and no commit whose author or committer is not the fixed `github-actions[bot]` identity. It pushes with the job token (or [your App's](#ci-on-the-pushed-commits)), starts the held CI run ([below](#ci-on-the-pushed-commits)), then reads the threads from GitHub again and replies, resolves and posts one summary comment.

The agent's response is a claim, never trusted: a `fixed` Verdict must name a commit publish itself pushed, and a verdict for a thread that was not on the Work list is dropped. Replies are capped at 4000 characters and cannot mention anyone or carry an HTML comment.

### The runtime comes from your default branch

The trusted script, `.github/agent-runtime/` and the skill are read from your **default branch's tip**, not from the kit tag your `uses:` pins. So copy the Kit-owned paths there, and merge them before the first round: a round on a repository whose default branch lacks them fails in launch. This is also why a pull request into any other branch is refused: that branch's author would become the trust root.

### CI on the pushed commits

GitHub does not start your CI for a push made with the job token: it creates the `pull_request` runs and holds them for approval. Set `ci_workflow` to the one workflow (`.github/workflows/<file>.yml`) whose held run publish may start, and it starts that run, for exactly the commit it pushed. Nothing else the push queued is approved. With `ci_workflow` unset, the summary says CI did not start: approve it from the pull request's checks ("Approve workflows to run").

With [your own GitHub App](plan-implement-review.md#your-own-github-app-optional) (`app_id` and `app_private_key`), publish pushes with its token, so your CI starts on its own: `ci_workflow` is ignored, with a log line. The replies, Verdicts and summary stay on the job token, so the Review responder remains `github-actions[bot]`.

### The responder through the Launcher

On every harness ([the harnesses the Review response runs on](harnesses.md#which-harness-runs-each-stage)), the workflow runs the responder on Agent-kit's **Launcher** ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md), [ADR 0026](adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md)): `agent-kit stage review-response` runs the harness in the same sandbox as the implementer, behind the model proxy, with no GitHub credential and the network cut. In the kit's own repository alone, the run is a [Proving run](harnesses.md#proving-runs). The gate reads `AGENT_KIT_REVIEW_RESPONSE_MODE`; the Launcher changes nothing of who may start a round.

- **launch** holds `contents: read`, `pull-requests: read`, `packages: read`, no `id-token`. The gate has already resolved `sandbox_image` to a digest, and a trusted step pulls it. Before any pull request code runs, the job reads the trusted script and skill from the trusted commit, refuses a pull request that changes a protected path, and builds the Work list and the brief outside the workspace; your `verify_commands` and `format_commands` go into the brief as text. `setup_commands` run on the pull request's head in a setup container of their own; then the harness runs, with the network cut, in a fresh container that takes only the workspace and the paths `setup_paths` names, and holds the head as a one-commit git repository made from the trusted copy ([ADR 0047](adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md)). The model credential reaches the one step that starts the Launcher.
- **What comes out** is two things, both data: the **Stage result**, a JSON file with the replies and Verdicts (`review-response.json`, the same shape the [skill](../skills/address-pr-review/SKILL.md) defines, at most 150 KB and 20 entries), and a **git bundle** of the round's commits. A round that fixed nothing has no bundle, and is a whole round: replies alone.
- **publish** checks both before it does anything. The result must match its schema and name only threads of a Work list publish rebuilds itself from GitHub (with the trusted script, not the launch job's upload). A thread the reviewer started that was resolved or answered while the round ran is dropped, with a note in the summary; a thread that is not one of the reviewer's fails the run, with nothing pushed or posted. The bundle is accepted only as a straight line of at most 20 ordinary commits on the start head, with no merge, symlink or submodule, no protected, workflow or Windows-unsafe path, no commit message that puts a closing keyword before an issue reference or carries a `Co-authored-by:` or `Signed-off-by:` trailer, and no commit whose author or committer is not the fixed `github-actions[bot]` identity, with local actions and every harness's instruction files and config added to the protected paths, at any depth, as [`HARNESS_NAMES` in `implement-publish.mjs`](../.github/agent-runtime/implement-publish.mjs) lists them (such as `GEMINI.md` and `.codex/`; Antigravity CLI's `.agent/`, `_agent/` and `_agents/` are among them). A bundle that fails them fails the run too. A failed check, or a failure reading the open threads back from GitHub, pushes and posts no replies; the run leaves one comment on the pull request saying the round was not published, and why in a few words (never the agent's text). If your App's token cannot be minted, the push cannot happen: publish still checks the result, posts the replies and the summary on the job token, and the summary says the commits were not pushed. Otherwise it pushes with the job token (or [your App's](#ci-on-the-pushed-commits)), starts the held CI run or ignores `ci_workflow` under an App, and reads the threads from GitHub again to reply, resolve and post the summary, all on the job token.
- A Launcher run that does not complete posts nothing but one comment saying so. A branch that moved during the round, or a push GitHub refuses, pushes nothing and says so in the summary; the replies are still posted, and none claims a commit.

After a push, where the repository has the Factory's `sweep.mjs` on its default branch, `publish` also refreshes the pull request body: it rewrites the kit's managed Evidence and Merge risk blocks for the new head, with the job's own `github.token`. A pull request whose text the kit did not write is refused, which prints a notice and fails nothing.

### One run per pull request at a time

The review and response workflows share one concurrency group per pull request (`agent-kit-pr-<number>`), so a review and a response never run on the same pull request at once; the second waits. GitHub keeps only one waiting run per group: a third run queued meanwhile cancels the waiting one, whose label then stays on the pull request. Remove the label and apply it again to start that round.

## Manual and auto mode

### Manual mode

The default. A login on the Allowlist (`allowlist_actors`) applies `agent:address-review` to the pull request, and one round runs. An empty Allowlist skips that check, so anyone who can apply labels can start a round, and then accepts guidance from no one. Apply it again for the next round. Every `workflow_dispatch` run of the Caller is refused, including a person pressing "Run workflow".

### Auto mode

With `AGENT_KIT_REVIEW_RESPONSE_MODE` set to exactly `auto`, a finished review that left findings starts a round on its own: the **Handoff**. The review workflow's `handoff` job reads the trusted script from the default branch, counts the findings the round would see and the rounds the pull request has had, and dispatches your Review response Caller on the default branch with `pr_number`. A reusable workflow cannot be dispatched, so it dispatches your Caller file.

Both Callers need wiring.

**The review Caller** (the job that `uses:` `agent-review-reusable.yml`) passes the mode, names your Review response Caller, and grants `actions: write` for the handoff job. Every review Caller needs that job-level grant, even in manual mode: GitHub refuses a called workflow whose job asks for more than its Caller grants, even when that job would not run. The [example](../examples/plan-implement-review-caller.yml) already has it, and carries the four `response_*` lines commented: uncomment them. A Caller not built from the example adds them:

```yaml
review:
  permissions:
    contents: read
    issues: read
    pull-requests: write
    actions: write
  uses: mnaimfaizy/agent-kit/.github/workflows/agent-review-reusable.yml@<tag>
  with:
    # ...the review inputs you already pass...
    response_mode: ${{ vars.AGENT_KIT_REVIEW_RESPONSE_MODE || 'manual' }}
    response_workflow: .github/workflows/agent-review-response.yml
    # The handoff counts findings with the round's own lists: keep these equal
    # to the Review response Caller's allowlist_actors and reviewer_logins.
    # Empty, they fall back to this job's allowlist_actors and github-actions.
    response_allowlist_actors: '["your-github-login"]'
    response_reviewer_logins: "[]"
```

**The Review response Caller** passes `response_mode` too, and has a `workflow_dispatch` trigger with a `pr_number` input. The [example Caller](../examples/review-response-caller.yml) has both:

```yaml
on:
  pull_request:
    types: [labeled]
  workflow_dispatch:
    inputs:
      pr_number:
        description: "Pull request number (set by the review handoff)"
        required: true
```

The `|| 'manual'` fallback matters: `agent-kit doctor` treats a variable read without one as required, and an unset mode is the normal manual case. `agent-kit doctor` checks the rest of this wiring once the mode is `auto`.

The rules of auto mode:

- **Only the handoff's dispatch is accepted.** The gate accepts a `workflow_dispatch` run only from `github-actions[bot]` as both actor and triggering actor, only on the default branch, and only in `auto` mode. A person's dispatch, or re-run of a dispatched round, is refused in every mode, and its run log points to the label. A dispatched round skips the Allowlist actor check (the bot is on no Allowlist) and consumes no label; guidance still comes only from the Allowlist.
- **At most two rounds per pull request**, counted by the summary comments `github-actions[bot]` posted, so rounds started with the label count too. After two, the handoff says so on the pull request once and starts no more. Apply the label to run another round by hand.
- **A round never starts a review.** Two agents of one model family reviewing and answering each other converge on agreement, which is the failure to avoid. Apply `agent:review` yourself when you want a fresh review.
- **The handoff never runs on** a fork pull request, one into any branch but the default, or a Dependabot pull request.
- The dispatched round waits for the review run to end, in the shared concurrency group. If another run queued on the pull request meanwhile replaces it, no round reports; the handoff's comment says to apply the label then. If GitHub refuses the dispatch (no such Caller on the default branch, or no `workflow_dispatch` trigger with `pr_number`), the handoff says so on the pull request and in an error annotation, and the review run stays green.

## Refusals and protected paths

No round runs, and the pull request gets a comment saying why, on:

- a pull request from a **fork**: its branch is not this repository's to push to, and a fork run gets no secrets. The example Caller also skips fork pull requests before any run starts;
- a pull request **into any branch but the default one**;
- a **Dependabot** pull request (author `dependabot[bot]` or a `dependabot/` branch): a round builds the pull request, which would run a package version nobody has read beside the model credential;
- a pull request whose branch name has characters outside `A-Z`, `a-z`, `0-9`, `.`, `_`, `/` and `-`;
- a pull request that **changes a protected path**. Address that review by hand.

A login not on the Allowlist that applies the label gets a comment saying so. A pull request with no unresolved findings gets "nothing to address".

The **protected paths** are fixed by the kit:

<!-- generated:review-response-protected-paths -->

- Files named `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.claude.json` or `.gitmodules`, at any depth.
- Anything under `.claude/`, `.agents/skills/` or `.husky/`, at any depth.
- Anything under `.github/agent-runtime/`, from the repository root.
- Every Kit-owned path, from the repository root: `.agents/skills/code-review/`, `.agents/skills/security-audit/`, `.agents/skills/security-finding-triage/`, `.agents/skills/security-response/`, `.agents/skills/explainer/`, `.agents/skills/instruction-drift-audit/`, `.agents/skills/comment-audit/`, `.agents/skills/qa-plan/`, `.agents/skills/manual-qa/`, `.agents/skills/plain-prose/`, `.agents/skills/orchestrate/`, `.agents/skills/address-pr-review/`, `.agents/skills/resolve-merge-conflicts/`, `.agents/skills/fix-ci/`, `.github/agent-runtime/`, `.github/agent-pipeline/`, `.github/security-audit/`, `.github/agent-review-response/` and `.github/agent-factory/`.

<!-- /generated:review-response-protected-paths -->

They are the files that steer the agent itself, so a round would otherwise take its instructions from the change under review. Comparisons ignore case and trailing dots and spaces, as a case-insensitive checkout sees the path. `extra_protected_paths` adds plain paths from the repository root (one per line or comma-separated; no globs, `!`, `.` or `..`). Nothing can remove a path from the list.

A round never commits to a protected path or to `.github/workflows/` either: neither the job token nor your App's (granted no Workflows permission) can push a workflow change. A finding that needs one is declined. One commit that breaks this rule fails validation, and none of the round's commits are pushed.

The implementer's list differs from this one: see [Agent limits](plan-implement-review.md#agent-limits).

## Factory mode

The Factory answers a failed review in the task's own pull request: one **Response round** on the pull request of the task's newest build Attempt, pushed to the same Attempt branch. The Factory's `factory-review-respond` Caller ([the dogfood one](../.github/workflows/factory-review-respond.yml), [the example](../examples/factory/factory-review-respond.yml)) sets `factory: true` on this reusable. A run without it is the flow above, unchanged. The Dispatcher starts the Caller by `workflow_dispatch` with `issue`, `attempt` and `claim`, and names the run `factory-review-respond #<issue> attempt <n> claim=<nonce>`. The sweep starts it on a failed review, as [Response rounds](factory/review-respond.md) says.

What differs in a Factory round:

- **The Work list** holds the Blocking threads only. `factory_findings: all` adds the Nits; the Caller sets it from `review_respond.findings` in `.github/factory/config.json`, and a missing file or any other value is `blocking`. A thread's severity is the kit's own mark on its first comment (a thread with none is a Nit when it starts `nit:`), and the reviewer's own severity replies change it.
- **Maintainer guidance** is a reply by a person with write access on the repository (`admin`, `maintain` or `write`, asked of GitHub for each person who replied), not by an `allowlist_actors` login. A reply from anyone else is dropped, whatever the Allowlist says; a lookup that fails counts as no write access.
- **The start** is by dispatch alone, from the Factory's own Dispatcher. The label, `response_mode` and auto mode's two rounds do not apply: the Factory counts Attempts as [Response rounds](factory/review-respond.md#attempts) says.
- **The paths.** The round's commits must stay inside the plan's Allowed paths, the same check the build's diff passes, on top of the protected paths and the workflow-file rule. The Caller hands the plan's Allowed paths over from its own trusted job (`allowed_paths`). The reusable's publish job checks the bundle before anything else, and the Caller's `settle` job checks it again before any token is minted: one path outside, and nothing is minted, pushed or posted, and the run says so on the pull request. The check is `.github/agent-runtime/allowed-paths.mjs`, a copy of the Factory's, held equal over the same fixtures by `scripts/review-response-allowed-paths.static.test.mjs`.
- **Who pushes.** Not the reusable: in Factory mode it checks the bundle and the result and hands them over (`round_ready`, `head_ref`, `head_sha`, and the `agent-kit-review-response-stage` artifact), and its permissions and jobs are the same as for every Caller. The Caller's `settle` job, which holds `issues: write` and reads the App's key from the `factory-publish` environment, does the rest: the head note, the push, then the replies, Verdicts and the summary.
- **The early refusal.** Before the reusable starts, the Caller's `target` job runs the protected-path check on the files the pull request changes. A refusal skips the round and leaves a note on the task's issue that the sweep reads: [when a round cannot run](factory/review-respond.md#when-a-round-cannot-run).
- **The limits.** Before that gate check, `target` reads `limits.review_respond` from the default branch (`stage-limits --stage review_respond`) and passes `--max-turns <n> --max-tokens <n>` as `factory_flags`; the reusable requires those two flags whenever `factory: true` and passes them to the Launcher, while `limits.review_respond.minutes` remains the Claim's expiry only.
- **The head note.** Before the push, `settle` writes `<!-- factory:review-response v=1 head=<old> next=<new> -->` on the task's issue with the job token, so it is the engine's own (`github-actions[bot]`). The sweep knows a round's new head from the note alone, so a note that cannot be written (three tries) means no push, and a note whose push then fails counts for nothing.
- **The push** is the Factory App's token (`contents: write`), never forced, so CI and every Stage start on the new head. The App is required: the Caller's `target` job refuses the round without `AGENT_KIT_APP_ID`, and `settle` without the key, both naming the fix (`agent-kit factory setup` does it). The replies, Verdicts and the summary stay on the job token.

The Factory's pull request is the Factory's own: a round that finds the branch moved since it started pushes nothing and says so in the summary.

## Steer a finding

Reply on the finding's thread. On the next round, a reply by a login in the Caller's `allowlist_actors` reaches the agent as **Maintainer guidance** for that finding only (in [Factory mode](#factory-mode) it is a reply by anyone with write access instead, and `allowlist_actors` is not read): "use the second option", "this is intended, decline it", "fix it in the helper instead". Replies by anyone else are dropped before the agent sees them, whatever they say: anyone can reply on a public pull request. With an empty `allowlist_actors`, no reply is guidance. The reviewer's own follow-up replies on its threads reach the agent as part of the Finding.

Then apply `agent:address-review` again (in auto mode, the next review that leaves findings hands off on its own).

The flow keeps no state of its own. GitHub's thread state is the memory:

- A **resolved** thread drops out.
- Every reply a round posts ends with a verdict marker (`<!-- address-pr-review verdict=fixed -->`). A thread whose last trusted comment (the reviewer's, an Allowlist maintainer's, or the round's own) carries one is **answered**: it stays off the Work list until the reviewer or a maintainer replies again.
- On the next review, the kit's reviewer reads each open thread's Verdict. It stays silent on one it accepts; on one it disputes, it replies (without a marker), which puts the thread back on the Work list. In [Factory mode](#factory-mode) a declined Blocking thread is the exception: it keeps holding the review until a person with write access replies or resolves it ([held declined threads](factory/review.md#held-declined-threads)).
- A finding that an earlier round reported `fixed` and is still open **persists**: the reviewer or a maintainer did not accept the fix. In CI it is declined with that note and never tried a second time; run by a person, it goes to the batched question.
- In CI nobody can answer the batched question, so a finding that would go into it is **declined**, with the question and the agent's recommendation in its reply. Your reply on that thread is the answer, next round.

## The resolution rule

A thread is resolved only when the commit its `fixed` Verdict names was pushed by this round **and** changes the file the finding is on. A resolved thread then always means something changed where the reviewer pointed. Everything else gets a reply and stays open for you or the reviewer:

| Outcome on the summary                       | When                                                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Fixed, resolved                              | `fixed`, and the pushed commit changes the finding's file                                                 |
| Reported fixed in another file, left open    | `fixed`, and the pushed commit changes other files only                                                   |
| Already addressed, left open                 | `addressed`: nothing changed                                                                              |
| Declined, left open                          | `declined`, with the reason or the question                                                               |
| Claimed fixed, not verified — left untouched | `fixed`, but the commit is not one this round pushed (or touches a refused path): no reply, no resolution |
| No verdict — left untouched                  | the agent wrote no entry for it                                                                           |
| Publishing failed, see the run               | GitHub refused the reply or the resolution (a locked conversation, a deleted thread); the job then fails  |

Each round posts one summary comment, starting with `<!-- agent-review-response -->`, with counts, the table above per finding, how many findings were over the limit of 20 and left for the next round, why commits were not pushed or CI did not start, and the commits the round ran against and pushed. It holds no text the agent wrote, because its author and marker are what auto mode counts rounds by. A round that fails publishes only what it can prove.

## The `github-actions` caveat

The default reviewer login, `github-actions`, is shared. Every workflow in the repository that posts with the job token posts as `github-actions`, so any such workflow's review thread looks exactly like the kit reviewer's, and becomes a Finding. Anyone able to push a branch can add or change a workflow that posts that way. That person is already trusted: they can change the code directly, so letting their threads become findings gives them nothing new. Anyone who cannot push cannot post as `github-actions`. A repository whose reviewer posts as its own app login should list that login in `reviewer_logins` (and in `response_reviewer_logins` for auto mode) instead.

## What the agent can reach

The launch job runs the harness in the sandbox, with no GitHub token and the model credential only in the Launcher's proxy. `setup_commands` build pull request code in a setup container of their own, with egress to `setup_registries` alone. No job that runs pull request code can write to GitHub. See [Security model](security-model.md#review-response) for the full account, and [ADR 0005](adr/0005-review-responder-holds-no-write-credential.md) for the options rejected.

## CI recovery requests

Asking for a CI recovery on a pull request is a separate request from a review response round, and it is not wired into any workflow yet. Nothing here runs on an existing installation until a later change opts one in, and no model is called to route a request ([ADR 0065](adr/0065-ci-monitoring-runs-independently-of-ci-recovery.md), [ADR 0068](adr/0068-pull-request-ci-recovery-publishes-the-approved-patch-once.md), [design](design/ci-recovery.md#pull-request-experience)).

The router, [`cli/src/ci-recovery/route.mjs`](../cli/src/ci-recovery/route.mjs), takes one normalised event and answers with an outcome, every reason, the next state and the writes it would make. It holds no write credential: the caller applies the planned writes, so the same trust split as above holds.

- **Who may ask.** The label `agent:diagnose-ci`, `agent:fix-ci` or `agent:watch-ci`, or the same request as an `/agent` comment. The actor's permission on the repository is read live for each request: a person without write permission, or a bot, is refused. The refusal plans no write; for a person it sets `needsMaintainer` so the caller can ask a maintainer, and for a bot it does not. Only text on the command line is read; the rest of a comment never reaches a summary.
- **Commands.** `/agent diagnose-ci`, `/agent fix-ci`, `/agent watch-ci`, `/agent stop-ci`, `/agent resume-ci`, `/agent status-ci`, `/agent approve-ci <id>` and `/agent reject-ci <id>`. `stop-ci` and `resume-ci` take an optional `repository` argument that covers every pull request and needs maintain permission; a stop on one pull request is lifted only by a resume of the same or a broader scope. `approve-ci` and `reject-ci` are routed and authorised here, and carried out by a later change. Anything else after `/agent`, including names that only exist on every JavaScript object, is ignored.
- **Who owns the pull request.** Trusted records name the owner (Factory task, Orchestrate Delegation, implementation, corrective pull request). A branch name or description never does. A Factory pull request refuses an independent watch.
- **Forks and drafts.** Fork recovery follows `pull_requests.forks` in the recovery policy, which defaults to off. A fork is only ever investigated or suggested to, and publication to it is refused. Drafts are included unless the caller excludes them.
- **Watches.** `/agent watch-ci <duration> <mode>` starts a time-limited watch. It ends at its expiry, after an idle period with no push, on approval, closure or merge of the pull request, on a sensitive change, or when its label is removed. A repeated event, and a repeated request while a watch runs, change nothing. Stopping pauses recovery but not the clock. Resuming keeps the original expiry and the budget already spent, a new watch inherits what the pull request has spent, and a resume on one pull request never lifts a repository-wide stop. The limits are `WATCH_LIMITS` in the module.
- **Publication.** An approved proposal is refused once the head moved, the proposal expired, recovery was stopped or the approver lost write permission; a stop keeps completed work. The approval is read back from GitHub first: a comment that is missing, on another issue or pull request, not this proposal's `/agent approve-ci` command, edited, written by a bot or by an account other than the stored approver is refused. A proposal for an implementation branch is also refused once a pull request exists for that branch, and its stop is kept under the issue.
- **Summaries.** One summary comment per pull request is created once and updated in place. The originating issue's existing summary has only its own marked block replaced, so its other sections and human edits stay. `/agent status-ci` is informational and changes no state.
