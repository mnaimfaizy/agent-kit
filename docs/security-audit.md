# Security audit First-class flow

This runbook documents the Agent-kit reusable security audit flow. Setup steps: [Getting started](getting-started.md#7-prepare-the-security-audit). Every input and secret: [reference.md](reference.md#security-audit).

## Reusable job

Use:

- `.github/workflows/security-audit-reusable.yml` (job body in Agent-kit)
- Caller example: `examples/security-audit-caller.yml`

The reusable job supports:

- `full` and `pr` modes
- required private delivery to draft GHSA
- optional email notification
- one status comment on a `pr` audit, with a bare result and no count, severity or finding text
- on a `pr` audit, each finding placed as Introduced by the pull request or not, and a [Fix pass](#the-fix-pass-on-a-pr-audit) that writes a patch for the Introduced ones, on a harness that has earned it
- outside the Factory, [delivery of that patch](#delivering-the-patch): pushed to a same-repository pull request with `AGENT_KIT_SECURITY_FIX_TOKEN`, otherwise posted as review suggestions
- a `pr` audit whose check [fails unless the head is clean](#holding-the-merge), so branch protection can hold the merge
- advisory-token preflight before the agent runs
- credentialed scripts staged outside the workspace and checked by digest
- the agent in a gVisor sandbox with no network but the model proxy

What the audit agent can and cannot change or run: [Agent limits](plan-implement-review.md#agent-limits).

The agent runs on Agent-kit's [Launcher](#the-audit-through-the-launcher). The run summary names the harness, its [Support Level](harnesses.md#support-levels) and whether it is a Proving run. The static audit is a security Stage, so a harness below `tried` is refused before the agent starts.

`pr` mode requires `head_sha`, `base_sha`, `base_ref`, and `pr_number`. The job restores instructions and `.github/agent-runtime/`, and stages its credentialed scripts, from the base before the agent starts, when the base is on the trusted branch (`trusted_branch`, otherwise the repository's default branch); otherwise from that branch's tip. `scan_command` runs in `full` mode only. `full` mode audits the commit the run was dispatched on and refuses a `head_sha` or `base_sha`: to audit a pull request, use `pr` mode.

The preflight checks the advisories token is live, then sends an empty body to the create-advisory endpoint. GitHub checks authorization first, so a token that may create advisories gets a validation error (422), which passes, and one that may not gets 403 or 404, which fails the run before the agent starts. Nothing is created.

Publishing retries three times. If it still fails and `notify_email` is on, the job emails the **full report**, with a subject starting `[publish failed]`. The run still fails, because the token needs fixing. Without email, the report is lost and the run must be repeated.

If the audit finishes without a report, the job fails with `Empty report`. Before it does, it files a private draft advisory titled `failed run: empty report` whose body is the agent's session transcript, its error output, any partial report and the run link. When `notify_email` is on, it also emails the transcript, with a subject starting `[empty report]`. Both keep the start and the end of a long transcript, since the end shows how the run finished. Close the draft once you have read it. A run refused before the agent started delivers nothing, and the run log is the only record.

Only these two failure emails carry detail that may include findings; the routine notice is counts-only.

## The audit through the Launcher

The workflow runs the audit on Agent-kit's **Launcher** on every harness, `claude-code` included ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md), [ADR 0028](adr/0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)): it installs gVisor and this release's CLI, and calls `agent-kit stage audit`. A `pr` and a `full` audit take the same steps.

Before this, `claude-code` ran on `anthropics/claude-code-action`. A Caller needs no new input: `claude-code` is still the default harness, and it takes the same secrets.

The first step refuses a run it cannot make, and its message names the cause: the harness, a missing credential, or a model or effort the harness cannot take.

- **Support Level.** A harness runs this Stage when its pair is at [`tried`](harnesses.md#support-levels) or above: today `claude-code` and `codex`. Any other is refused in the first step, before any sandbox starts. No input makes a Proving run. Cursor CLI, opencode and a Custom harness are always refused here.
- **Credential.** `claude-code`: `claude_code_oauth_token` or `anthropic_api_key`, the token winning when both are passed. `codex`: `openai_api_key`. The model proxy holds it outside the sandbox, and the agent holds a placeholder. A run without it fails in the first step.
- **Model and effort.** An empty `model` is `claude-opus-5-5` on `claude-code` and `gpt-6.2-sol` on `codex`; `effort` also takes `ultra` on `codex`. Another provider's model of the Stage's own fails the run, and one inherited from `AGENT_KIT_MODEL` is dropped for the default.
- **Sandbox.** The harness runs under gVisor with the network cut to the model proxy, checked from the host. It has a shell and may write, in a disposable copy: nothing it changes is kept, and only the report, the raw transcript, the error output and, from a [Fix pass](#the-fix-pass-on-a-pr-audit), its patch come out.
- **What it sees.** The checked-out commit, read from git's objects, so no `.gitattributes` hides a file; a `full` audit adds the untracked files (a scanner's output, the Dependabot grounding). The harness's executable config (such as `.claude/settings.json`, or `.codex`) is left out at any depth, and its instruction files (`CLAUDE.md`, `AGENTS.md`) come from the trusted commit alone. A submodule is not copied.
- **Limits.** Setup 10 minutes, the audit 30 minutes and 5,000,000 tokens, or 40,000,000 on a `full` audit; Claude Code also stops at its turn limit; Codex CLI has none. The token cap counts every token the model API reports, cache reads in full, and the whole conversation is sent again on each turn, so a walk of a whole repository counts far more than the files it reads. Every run's log says what it spent, in a public repository too: one `Tokens counted:` line with the total, the cap and the split by kind ([why that is public](#private-delivery-and-public-log-rule)). A `factory: true` run takes its limits from `factory_flags` instead, and `agent-kit stage audit` run by hand keeps 5,000,000 unless `--max-tokens` says otherwise. The job's timeout is 70 minutes, so a run that reaches its limits still has time to deliver. A run completes only when the harness exits cleanly and leaves a report that opens with `## Security audit report`. A run that does not, a limit included, files no report: the failed-run draft carries the transcript, the error output and any partial report.
- **Transcript.** Copied raw into the draft advisory and never read: nothing of it reaches the log.
- **Status comment.** On a `pr` audit a trusted step posts one comment (Stage, harness, run link) and edits it to the outcome: one of four fixed phrases for the bare result (`clean`: passed; `fixed`: a fix was written and is pushed or posted as suggestions next, without saying which; `suggest`: a fix was written for a person to apply and is posted as suggestions next; `held`: held for a maintainer), never a number. `clean` does not say "no findings", since Pre-existing findings can still be in the draft advisory. It carries no agent text. A `full` audit has no pull request to comment on. A comment that cannot be posted does not fail the run.
- **Files to copy.** `.github/security-audit/status-comment.sh` must be on the trusted commit, with the rest of `.github/security-audit/` at the tag your Caller pins. A `pr` audit's [verdict](#the-fix-pass-on-a-pr-audit) also needs the files listed below there, and [delivering its patch](#delivering-the-patch) needs `.github/agent-runtime/security-push.mjs` too:

<!-- generated:fix-verdict-files -->

- `.github/agent-runtime/security-fix.mjs`
- `.github/agent-runtime/implement-publish.mjs`
- `.github/agent-review-response/review-response.mjs`

<!-- /generated:fix-verdict-files -->

On your own machine, from a checkout of the commit to audit, the same command runs with a brief you give it and an accepted [sandbox runtime](#sandbox-runtimes):

```bash
npx @mnaimfaizy/agent-kit stage audit --harness claude-code --brief brief.md --result report.md
```

It reads the credential from the environment (or `--credential-from`), refuses a GitHub token there, and writes nothing to GitHub. `--bundle <file>` asks for the [Fix pass](#the-fix-pass-on-a-pr-audit) and says where its patch goes. `--help` lists its options.

## The Fix pass on a `pr` audit

A `pr` audit places every finding: `Introduced: yes` means the pull request made it exploitable (on the head and not on the base, code it makes reachable included), `no` means it was exploitable before, and `unsure` means the agent could not tell ([ADR 0055](adr/0055-pr-mode-security-findings-are-fixed-in-the-pull-request-not-advised.md)). A finding with no such line, or two, counts as `unsure`.

**The Fix pass** runs after the audit, in the same sandbox and within the same wall clock and token cap (Claude Code's turn limit applies to it afresh), and only when every Introduced finding is a plain `yes` and no finding is `unsure`. It starts from a fresh copy of the head, fixes the `yes` findings alone and writes one commit with a fixed message. Only that patch leaves the sandbox. A Fix pass that fails, reaches a limit or changes nothing leaves no patch, and the audit's report is filed as usual.

**It is off for a harness** until a recorded run of the Fix pass on it is cited: a `fixPass` field linking that run, on the harness's security audit cell of the [Support Level table](harnesses.md#support-levels). None is cited yet, so in a Consumer's repository an Introduced finding holds, and the run summary says `Fix pass: off`. A Proving run has it on.

**The verdict** is a trusted script's, from the report and the patch, never the agent's word. It is the reusable's `result` output on a `pr` audit:

| `result`  | When                                                                                                                                                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clean`   | The audit completed and filed its advisory, and no finding is `Introduced: yes` or `unsure`. Pre-existing findings alone are `clean`.                                                                                                                          |
| `fixed`   | The Fix pass left a patch for the Introduced findings, and it touches ordinary paths only. Nothing in this run proves the patch closes them.                                                                                                                   |
| `suggest` | The patch touches a power path: workflows, local actions, the kit's runtime files, a harness's config or instruction files, the audit's skill (under the folder it is linked from too) and prompt, or the threat model. Such a patch is for a person to apply. |
| `held`    | Anything else: an `unsure` finding, an Introduced finding with no patch, a patch that touches the findings ledger or is not the one commit asked for, a report whose finding count is missing or does not add up, or a run that did not complete.              |

Which paths are power paths is decided by `.github/agent-runtime/security-fix.mjs`, on top of the protected-path lists implement and Review response already use.

On `fixed` or `suggest` the run uploads the patch, a git bundle on the audited head that the trusted step rewrites to hold the one checked commit and nothing else, as the artifact `security-fix-patch`, kept for one day. In the [Factory](factory/security.md#when-the-audit-writes-a-fix), on both engines, a trusted step that runs no agent pushes a `fixed` patch to the pull request's branch as a new head, and posts a `suggest` patch as review suggestions under a constant body, pushing nothing. Outside the Factory the workflow's own `Security fix` job pushes or suggests it, as below.

### Delivering the patch

Outside the Factory a second job, `Security fix`, delivers the patch. No agent runs in it: it checks out the trusted commit, reads the pull request from GitHub, fetches the audited head as git objects, and checks the patch again before it acts.

| The pull request                                 | `result`  | What happens                                                                                      |
| ------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------- |
| Its branch is in this repository                 | `fixed`   | The patch's commit is pushed to the branch, then the draft is [marked](#marking-a-finding-fixed). |
| From a fork                                      | `fixed`   | A review with the patch as suggestions.                                                           |
| Any                                              | `suggest` | A review with the patch as suggestions.                                                           |
| Its branch is the default or the trusted branch  | `fixed`   | A review with the patch as suggestions: the kit never pushes to either.                           |
| Closed, or its head is no longer the audited one | any       | Nothing. A newer head gets its own audit.                                                         |

**The push** is made with `security_fix_token`, a fine-grained PAT with **Contents: write** on this repository, which the Callers pass from the `AGENT_KIT_SECURITY_FIX_TOKEN` secret. The job token will not do: a push it makes starts no workflow, so neither CI nor the next audit would run. Only the push step holds the token. The push goes through only onto the audited head: a branch that moved, in either direction, is left alone and the job fails. The commit's message is always `fix(security): apply the security audit Fix pass`.

**One fix per push of yours.** The kit commits its fix with the committer name `Agent-kit security fix`, the fix token user's noreply email and its fixed message. A head whose last commit has that name and that message gets no Fix pass: what its audit finds is Introduced is `held`, advised and left to you, so a fix that is incomplete cannot loop. Your next push gets a Fix pass again. The match does not prove who pushed the commit; someone who forges both only withholds the Fix pass from their own pull request, and the head still fails.

**The refusal.** Where the Fix pass is on and the pull request's branch is in this repository, a run without the token fails before the agent starts. A fork, a `full` audit and a harness whose Fix pass is off need no token.

**The suggestions** are one review, posted with the job token, whose body is always the same text and whose comments are suggestion blocks and nothing else. GitHub takes a suggestion only on lines the pull request's diff shows, so a new, deleted or binary file, and a change elsewhere, are left out; the whole patch is in the artifact. Apply a suggestion only after reading it.

**The next audit.** The pushed commit is a new head, so it needs its own audit. The [example Caller](../examples/security-audit-caller.yml) runs a `pr` audit when a pull request is opened or pushed to, which includes the kit's push. A Caller you only start by hand audits the new head only when you start it again. The token's owner starts that run, so their login must be in `allowlist_actors`.

### Holding the merge

A `pr` audit's `Security audit` job **fails unless the result is `clean`**: on a head with an Introduced or `unsure` finding, `fixed` and `suggest` included, whether or not the Fix pass is on. Pre-existing findings alone pass. A failing check holds nothing by itself: add a branch protection rule, or a ruleset, on your default branch that requires the status check `audit / Security audit` (`<your Caller's job id> / Security audit`). The pull request can then merge only from a head the audit found clean.

- A required check has to run on every head, so keep the example Caller's `pull_request` trigger.
- A run the Kill switch skips counts as passing, so turning the audit off stops the hold.
- A pull request from a fork, or one from Dependabot, gets no repository secrets on `pull_request`, so its audit fails and the rule holds it. A maintainer reads it and merges with their own bypass, or moves the change to a branch in the repository. Do not switch the Caller to `pull_request_target`. To audit such a pull request anyway, and get its fix as suggestions, run the Caller by hand in `pr` mode with its head, base and number; that run's result is not a check on the pull request's head.
- A pull request opened, reopened or pushed to by a login that is not in `allowlist_actors` fails the check too, however clean its change: the audit's gate refuses that login before anything is audited. **Before you require the check, list in `allowlist_actors` every login that opens, reopens or pushes to pull requests**, the fix token's owner included. Each login on the list can start an audit, which spends model budget.

In the Factory the job does not fail this way: the `factory/security` Stage check holds the merge.

### Marking a finding fixed

The advisory is filed before anything is pushed, so it marks no finding fixed, whatever the `result`. The mark belongs to the step that pushes the patch. On `fixed` the trusted publisher leaves that step what it needs: the draft's description opens with

```
<!-- agent-kit:security-fix-pending head=<the audited head, 40 hex> -->
```

Once its push has succeeded, and only then, the push step:

1. lists the draft advisories (`GET /repos/{owner}/{repo}/security-advisories?state=draft`, with the advisories token) and takes each one whose description **starts** with that line for the head it fixed. The same text further down is the agent's report and counts for nothing;
2. adds the line `- **Fixed:** before merge, by the Fix pass` under each `- **Introduced:** yes` line;
3. writes the description back.

A push that fails, or never happens, leaves the draft unmarked. A push that succeeds with the mark failing keeps the commit; outside the Factory it also fails the job: add the lines by hand. A successful push still does not show that the patch covers every Introduced finding: `fixed` is a verdict on the patch's paths and shape, and the audit of the pushed head is what shows the findings are gone. Outside the Factory the push step is `.github/agent-runtime/security-push.mjs`, which does this with the advisories token. The Factory's push step does this, with `AGENT_KIT_ADVISORIES_TOKEN` on the Workflow engine and `AGENT_KIT_GITHUB_TOKEN` on the Orchestrate engine; a mark that fails is a warning, and the pushed fix stays.

Without the verdict's files on the trusted commit (**Files to copy**, above), there is no Fix pass and no placing: any finding is `held`. Without `security-push.mjs` there is no Fix pass outside the Factory.

## Dependabot alert grounding (optional)

In `full` mode the job can hand the agent a summary of open Dependabot alerts (advisory id, package, ecosystem, severity, manifest) so `dependency-advisory` findings are grounded. `GITHUB_TOKEN` has no Dependabot-alerts permission, so this needs the optional `dependabot_alerts_token` secret: a fine-grained PAT with **Dependabot alerts: Read-only**. When it is unset the step logs a skip and the audit continues. The token is never in the agent step's environment.

## Threat pack

The Caller passes two Consumer-owned files:

- `threat_model_path`: assets, trust boundaries, attack paths to walk, out-of-scope areas.
- `findings_ledger_path`: fingerprints of known findings (concept id, status, dates) so repeat runs dedupe. The ledger is committed and public, so it never holds attack paths, evidence, or locations.

Both are restored from the PR base in `pr` mode (from the trusted branch when the base is not on it), so a PR cannot edit the Threat pack that audits it. On a Factory run (`factory: true`) an early step also checks, before any pull request code is checked out, that both files exist on the trusted branch (`trusted_branch`, else the default branch), read through the API and never from the PR head. A missing file is a refusal (`refused=threat-pack`) and the task pauses; any other answer leaves the check to `Validate caller-owned paths exist`, which still runs after checkout. See this repository's [threat model](../security/threat-model.md) and [ledger](../security/findings-ledger.md) for a worked example.

## Deep mode

`security-audit` has a third mode, `deep`, for a Deep scan. It runs the `full` walk, then builds, runs and probes the repository's own code inside a closed, disposable sandbox, to reproduce each Medium+ finding and to find more along the Threat pack's attack paths. Its procedure is the skill's `DEEP.md`, which `full` and `pr` never read. The reusable job above stays static, with `full` and `pr` only.

- **It runs only in the sandbox the `agent-kit deep-scan` launcher starts.** Invoked from an ordinary Claude Code session on your machine, `deep` builds, runs and probes nothing, and points you to the launcher.
- **It scans the trusted ref**: the whole repository at the default branch, optionally narrowed by path or attack path, never a pull request head.
- **It probes only the Scan recipe's entry points**, inside the sandbox, never a deployed, production or third-party system.
- **Web tools are off.** The agent does not use WebFetch or WebSearch, so no search query shaped by a finding leaves the run. Its grounding is the recipe's `grounding` sources, which `deep-scan` copies in or fetches on your machine before the agent enters (see [What goes into and out of the sandbox](#what-goes-into-and-out-of-the-sandbox)).
- **Only the report leaves the sandbox.** The transcript, shell history, app logs and scratch scripts are destroyed with it.

Each finding gains `Reproduced: yes | no | not attempted`. With `yes`, a prose Observation names the location, the attacker's position, the kind of input in words and the effect seen. With `no` or `not attempted`, a one-line reason. Reproduction never changes severity: the Medium floor holds, a reproduced Low is still dropped, and an unreproduced Medium+ finding is still reported. A deep report also has an `Open questions` section, listing what the agent could not settle, so you can add grounding and run again, and a `Stopped:` header line, written by the launcher, when a limit ended the run. Fields and examples: the skill's `report-format.md`.

A deep report never contains anything runnable: no payload values, encoded strings, exact requests, command sequences, timing tricks, script or step-by-step recipe, in the report or the draft advisory, not even privately ([ADR 0016](adr/0016-security-pocs-are-never-delivered-rather-than-never-produced.md)). You can understand a finding and check a fix from it, but you cannot paste any of it into anything.

Deep findings share concept ids with static runs. Every ledger row is final, so a concept whose response is still under way has no row and is reported like any other finding. A `rejected` or `accepted-risk` concept comes back only when reproduced, as reopening that decision, and a `fixed` or `released <tag>` concept only when reproduced, as a regression. The public findings ledger gains nothing from a deep scan. `security-finding-triage` reads `Reproduced` and the Observation as evidence and stays static.

A **Verification run** re-attempts the Reproduction of known findings on your fix branch, and answers `yes` (the fix does not hold) or `no` (it holds) for each. It reports no new findings, and its report stays on your machine. How to run one: [Verification run](#verification-run).

## Private delivery and public-log rule

- Every successful run must create a draft GHSA with full report details, every finding in it, Introduced or not, fixed or not.
- No audit's public output carries a finding count, a severity or an advisory id or link, in either mode, inside the Factory or out: the job log (the Collect step logs only the report's and transcript's byte sizes, and the publisher's standard output is dropped while stderr still flows) prints no report metadata, and a `pr` audit's status comment says only a bare result. A count or a severity in a public pull request or default-branch job log tells a reader the code carries a vulnerability before a fix or an advisory exists ([ADR 0059](adr/0059-a-pr-audits-public-output-carries-no-count-or-severity.md)). The private draft advisory and the private notify mailbox are unchanged.
- Logs and artifacts must not include finding bodies. The rule covers finding text: a [Fix pass](#the-fix-pass-on-a-pr-audit) patch is code, and is uploaded with a fixed commit message that names no finding. A run does log its token count, in a public repository too: one line such as `Tokens counted: 18734112 of the 40000000-token cap (input 1203, cache write 812330, cache read 17500000, output 420579).` Every `agent-kit stage` run prints it (`deep-scan` does not). It is made only of numbers the kit's own model proxy counted, so it holds nothing the agent wrote and nothing about a finding. The agent does influence how large the numbers are, as it already decides whether a run stops at the cap; that is accepted so that a cap can be set from what runs really spend ([#820](https://github.com/mnaimfaizy/agent-kit/issues/820)). `reserved`, shown only when there is any, counts answers that reported no usage.
- The same job applies to public, private, and org repositories.

### The Factory's security Stage

The reusable takes one more input, `factory`, off by default: a run without it is exactly what is described above. With `factory: true` (the [Factory's security Stage](factory/security.md) sets it) the status comment is turned off too (a `pr` audit outside the Factory has one, with a bare result only); keeping report metadata (finding count, maximum severity, F-heading count) out of the job log and dropping the publisher script's standard output apply to [every audit](#private-delivery-and-public-log-rule), with or without `factory`. Findings still go to the private draft advisory. The reusable's `result` output, a bare word and never a count, is then set in both modes (`clean` or `held` on a `full` audit; on a `pr` audit also `fixed` or `suggest`, [above](#the-fix-pass-on-a-pr-audit)), and the Caller's own trusted job turns it into the `factory/security` commit status. The Factory's Caller reads `AGENT_KIT_FACTORY_SECURITY_HARNESS` (default `claude-code`) and not the shared harness variables. With `factory` on it also takes `factory_flags` (the Launcher's limit flags, only as `--max-turns <n> --max-tokens <n> --scan-minutes <n>`) and exposes `stage_code` and `stage_usage` outputs, made of counts, a model id and a credential kind, and never a count of findings: [docs/factory/limits.md](factory/limits.md).

## Private/org repositories

Use the same reusable job and same required sink (draft GHSA).

If Advisories are disabled in your repository, enable Advisories first. This is Consumer setup, not a separate delivery sink.

## Caller-owned inputs

The Caller owns:

- Threat pack paths (`threat_model_path`, `findings_ledger_path`); on a Factory run they must exist on the trusted branch, or the audit is refused before it starts
- kill switch
- the harness, model and effort (`harness`, `model`, `effort`; see [the stage settings](getting-started.md#8-turn-the-flows-on-kill-switch-variables))
- allowlist policy
- advisories token secret
- on a `pr` audit with the Fix pass on, the fix token secret (`security_fix_token`), and the [branch protection rule](#holding-the-merge) on the audit's check
- optional scanner command (`full` mode only)
- optional email secrets
- optional Dependabot alerts token
- a `claude-code` credential: a Claude subscription token (`claude_code_oauth_token`) or an Anthropic API key (`anthropic_api_key`); for the opt-in deep scan the API key is the supported path, and the token is at your own risk
- on `codex`, an OpenAI API key (`openai_api_key`)
- the other providers' secrets (`gemini_api_key`, `cursor_api_key`), optional: the harnesses that would read them are below `tried`, or refused, on this Stage
- `permissions:` that cover what the reusable job requests (`contents: read`, `pull-requests: write`, `security-events: write`)
- for `pr` mode, the head SHA, base SHA, base ref, and PR number

Triage and response happen after delivery using the shipped skills.

## Scan recipe

A Deep scan needs a **Scan recipe**: one Consumer-owned YAML file, beside the Threat pack and not in it, that says how to build, start and seed your app and what the scan may probe. Agent-kit supplies everything else (the image layering, the sandbox, the network policy, the proxy, the limits and the teardown). The Threat pack is unchanged, so a static-only Consumer never needs a recipe.

- **Where it lives.** `.security/scan-recipe.yml` by default. Pass `agent-kit deep-scan --recipe <path>` (relative to the repository root) to keep it elsewhere, as the Caller's Threat pack paths do.
- **Which copy is read.** The copy committed on the default branch (origin's HEAD, else `main`; name another with `--default-branch <name>`), as your checkout has that branch. Never the working tree, the checked-out branch or uncommitted changes, and never anything from issue or pull request text. Treat it like a Caller workflow: it says what runs.
- **No recipe, no scan.** With no recipe, or an invalid one, `agent-kit deep-scan` refuses, lists every problem with its field, points here, and exits 1. It never falls back to a `full` audit.

```yaml
image: node:22-bookworm@sha256:<digest> # optional; pin by digest; or dockerfile: docker/scan.Dockerfile, never both
setup: # run before the agent enters, with egress limited to registries
  - npm ci
setup_paths: # optional: what setup makes outside /workspace that the scan needs
  - /root/.cache/ms-playwright
registries: # the setup phase's egress allowlist; [] for none
  - registry.npmjs.org
start: # start the services as processes in the one sandbox
  - npm run start &
ready: # confirm they are up
  - curl --fail http://localhost:3000/health
seed: # optional
  - npm run seed
entry_points: # what the scan may probe, each with a one-line note
  - url: http://localhost:3000/
    note: The web app, signed in or not.
  - command: node bin/cli.js
    note: The CLI, with any arguments.
fixtures: # test users, roles and similar, with fake values only; [] for none
  - user: alice
    password: fake-password-1
    role: admin
grounding: # optional: sources setup fetches before the agent enters
  - https://example.com/framework-security.md
notes: # what stays static-only, so a report never implies it was exercised
  - The GitHub workflows stay static-only.
```

<!-- generated:deep-scan-recipe-fields -->

| Field          | Required                                                   | Holds                                                                                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image`        | no; never with `dockerfile`                                | A glibc Linux base image, pinned by digest (`@sha256:`). Agent-kit copies the pinned harness onto it.                                                                                                                                                         |
| `dockerfile`   | no; never with `image`                                     | A Dockerfile's path in the repository. Not a compose file. Built with no network: install in `setup`.                                                                                                                                                         |
| `setup`        | yes (`[]` for none)                                        | Commands run before the agent enters, without the agent or the model credential.                                                                                                                                                                              |
| `setup_paths`  | no                                                         | Absolute paths outside `/workspace` whose files `setup` makes and the scan needs, such as `/root/.cache/ms-playwright`. On Docker Sandboxes they cross, with the workspace, to the fresh sandbox `start` and the agent run in; nothing else setup wrote does. |
| `registries`   | yes (`[]` for none)                                        | Hosts the setup phase may reach; a host that also takes uploads can receive what setup sends (see step 4 of the run). The network is cut after setup.                                                                                                         |
| `start`        | with `ready`; optional when every entry point is a command | Commands that start the services as processes inside the one sandbox.                                                                                                                                                                                         |
| `ready`        | with `start`                                               | Commands that confirm the services are up.                                                                                                                                                                                                                    |
| `seed`         | no                                                         | Commands that load test data.                                                                                                                                                                                                                                 |
| `entry_points` | yes, at least one                                          | Each one of `url` (http or https), `port` (1 to 65535) or `command`, with a one-line `note`.                                                                                                                                                                  |
| `fixtures`     | yes (`[]` for none)                                        | Mappings of test users, roles and similar. Fake values only.                                                                                                                                                                                                  |
| `grounding`    | no                                                         | Public `https://` URLs or repository paths `deep-scan` copies in before the agent enters, since it has no web access.                                                                                                                                         |
| `notes`        | yes                                                        | A line or a list of lines: what stays static-only.                                                                                                                                                                                                            |

<!-- /generated:deep-scan-recipe-fields -->

**The image.** A recipe names `image`, `dockerfile` or neither, never both. With neither, the scan runs on the harness's **Harness image** (`ghcr.io/mnaimfaizy/agent-kit-sandbox-claude-code`, `agent-kit-sandbox-codex` on [Codex CLI](#codex-cli), `agent-kit-sandbox-gemini` on [Gemini CLI](#gemini-cli), `agent-kit-sandbox-antigravity` on [Antigravity CLI](#antigravity-cli) or `agent-kit-sandbox-opencode` on [opencode](#opencode), pulled by digest): Debian slim with bash, curl, git, CA certificates, Python 3 with pip and venv, and Node.js 24 LTS and its npm, plus the pinned harness under `/opt/agent-kit`. An image of your own, named or built, must be glibc Linux: a musl image, such as Alpine, is refused. It needs no Node.js or npm for the harness, which is copied onto it, and its user must be able to write `/usr/local/bin` and `/etc`, as `root` can. On Docker Engine it must have `sleep`, the sandbox's entrypoint, which ends the sandbox if `deep-scan` is killed before its teardown.

A command field takes one command or a list of them; `start` and `ready`, when given, are not empty. Lists are block lists, one `- item` per line; only an empty `[]` may be written inline.

The recipe never holds:

- **Limits.** Time, turn and token limits come from `deep-scan`'s options or the deep-scan workflow's inputs (see [Limits](#limits)), so a merged recipe change cannot raise a run's spend. A key such as `limits`, `max_turns`, `tokens` or `setup_timeout` is refused.
- **A compose file, sibling containers or the Docker socket.** Services share the one sandbox and its one boundary. A `compose` or `services` key, a compose file as `dockerfile`, a command that starts a container (`docker`, `podman`), and any mention of `docker.sock` are refused.
- **A real credential.** Values shaped like a GitHub, Anthropic, OpenAI, Google, AWS or Slack token, or a private key, are refused anywhere in the recipe.
- **Anything else.** An unknown key, a key given twice, a top-level line that is not `key: value`, and a line indented under a key that holds a single value are refused.

`agent-kit doctor` reports whether `.security/scan-recipe.yml` is in your working tree and, if so, whether it is valid (a warning when it is not; having none passes). Once the recipe is valid, `agent-kit deep-scan` goes on to the pre-flight checks and the choice of a [sandbox runtime](#sandbox-runtimes).

## Sandbox runtimes

`agent-kit deep-scan` chooses the sandbox runtime itself, or refuses to run. The rule it enforces: **the target never shares a kernel with your host OS or with your other environments** ([ADR 0018](adr/0018-a-deep-scan-runs-locally-by-default.md)). It checks the platform and the backend from the host, through the runtimes' own command-line tools and Docker's list of registered runtimes, and never trusts a check made inside the sandbox, which the target could fake. The checks only read: none of them starts anything.

**Accepted**, in this order of preference (the first one found is used):

1. **Docker Sandboxes** (`sbx`), a microVM per sandbox, on any host where `sbx version` answers with **0.55.0 or later**. An older sbx is not used (`deep-scan` goes on to the next runtime, or refuses, naming the version found and the minimum): before 0.55.0, sbx's host-side key injection sent a stored API key to the domains a third-party kit named, not the domains you approved (CVE-2026-136998).
2. **Kata Containers or Firecracker on Linux**, registered as a Docker runtime (a runtime whose name or path names `kata`, or `kata-fc` or `firecracker`), with `kata-runtime --version` or `firecracker --version` answering. Kata comes first when both are there.
3. **gVisor on Linux** (`runsc`), registered as a Docker runtime, with `runsc --version` answering a release of **release-20261102 or later**. It is a user-space kernel, not hardware virtualization, and is accepted on purpose. An older `runsc` cannot start a container on Docker Engine 28 or later (it stops with "cannot run with network enabled in root network namespace"), so `deep-scan` refuses it before any relay or container starts. The distribution's `runsc` package is often older (Ubuntu's `0.0~20240729`): install gVisor from [its own apt repository](https://gvisor.dev/docs/user_guide/install/) instead. `agent-kit doctor` reports the version and warns when it is older or unreadable.

Kata, Firecracker and gVisor need **Docker Engine 28.0 or later** (the `ServerVersion` that `docker info` reports). From 28.0 a Docker network can use the `isolated` gateway mode, which leaves your machine no address on it, so the sandbox has no route to your machine at all: see [What goes into and out of the sandbox](#what-goes-into-and-out-of-the-sandbox). On an older engine, or one whose version `docker info` does not show, the run refuses, naming the version it found and the minimum.

**On macOS, use Docker Sandboxes** (0.55.0 or later). Its per-sandbox policy lets the sandbox reach the model proxy's port alone. Docker Desktop on macOS is not a runtime `deep-scan` picks: Docker documents no way to keep a container from the services on your Mac.

**Refused**, always:

- **Plain Docker on Linux** (Docker without one of the runtimes above registered), which shares your host's kernel with the target. The refusal says what to install: gVisor, Kata Containers or Firecracker as a Docker runtime, or Docker Sandboxes.
- **Docker Desktop on Windows with the WSL 2 backend.** Its VM shares one Linux kernel and network namespace with your other WSL distros, so the target would share a kernel with them and could reach their network. Use Docker Sandboxes on Windows instead. (`deep-scan` still uses Docker Desktop there to build Docker Sandboxes' template from the recipe's image, or, when the recipe names none, from the Harness image (a Custom harness's from the full Node image), never to run the target.)
- **Docker Engine older than 28.0** under Kata, Firecracker or gVisor. The refusal names the version found and the minimum.
- **gVisor older than release-20261102, or whose version `runsc --version` does not show** (a source build prints `VERSION_MISSING`), when it is the runtime that would be used: Kata, Firecracker and Docker Sandboxes come first and are not held back by it. The refusal names the version found and the minimum, and says to install a current release from gVisor's apt repository, not the distribution's package. It comes before any container starts. When Docker Engine is also older than 28.0, one refusal gives both reasons.
- **Docker Sandboxes older than 0.55.0**, when no other accepted runtime is found (CVE-2026-136998). The refusal names the version found and the minimum, and says to upgrade.
- **Docker Desktop on macOS**, and any other Docker on macOS. The refusal names Docker Sandboxes.
- **Anything else**: no runtime found, a Docker daemon that does not answer, Docker Desktop with the Hyper-V backend, Docker Desktop on Linux, and gVisor, Kata or Firecracker on a host that is not Linux.

Every refusal names the accepted runtimes and the CI path, and exits 1. There is **no override**: no flag, setting or variable lets a refused runtime through. On a host without an accepted runtime, use the CI path: the deep-scan reusable workflow runs the scan in a gVisor container on an ephemeral GitHub-hosted runner (see [Deep scan in CI](#deep-scan-in-ci)).

**Pre-flight refusals.** Before it touches any runtime, `deep-scan` also refuses, with exit 1:

- **A GitHub token in its environment.** `GH_TOKEN` or `GITHUB_TOKEN` (in any letter case) set to a value must never reach the sandbox. Unset them for the run, for example `env -u GH_TOKEN -u GITHUB_TOKEN npx @mnaimfaizy/agent-kit deep-scan --proving-run`. The refusal names the variables, never their values.
- **A `.env` that would be forwarded wholesale.** The sandbox gets a copy of the default branch's whole tree, so a committed `.env` or `.env.<name>` (such as `.env.local` or `config/.env.production`) would go in whole. The refusal lists them, never their contents. Templates (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.default`, `.env.defaults`) are fine, and a `.env` that is only in your working tree is never copied in.

**A musl image.** The first build step on the recipe's image (named or built from its `dockerfile`) checks its C library, and a musl image, such as Alpine, is refused, exit 1, before any sandbox starts: the harness runs only on glibc Linux. Name a glibc image, or none.

Once a runtime is chosen, `agent-kit deep-scan` runs the sandbox on it: see [What goes into and out of the sandbox](#what-goes-into-and-out-of-the-sandbox).

## What goes into and out of the sandbox

`agent-kit deep-scan` runs the sandbox from image to teardown on the runtime it chose. The agent step is the real harness, behind a key-injecting model proxy on your machine. Your API key never enters the sandbox: see [Credentials](#credentials). The steps are described as they run on Claude Code, the default; [Codex CLI](#codex-cli), [Gemini CLI](#gemini-cli), [Antigravity CLI](#antigravity-cli) and [opencode](#opencode) say what differs with `--harness codex`, `--harness gemini`, `--harness antigravity` and `--harness opencode`. In order:

1. **Image.** With no `image` and no `dockerfile` in the recipe, it pulls the Harness image by digest and the sandbox runs it as it is. Otherwise it pulls the recipe's `image`, or builds its `dockerfile` from the default branch's tree (sent to `docker build` as an archive, never your working tree), then does one local build on top: `/opt/agent-kit`, which holds the pinned Claude Code, is copied from the Harness image (named by digest) and put first on the path. Nothing is installed from npm at scan time, except a [Custom harness](harnesses.md#custom-harness), which has no Harness image: its npm package is installed at its exact version inside the sandbox, once it starts and before anything is copied in, with only `registry.npmjs.org` (and the recipe's `registries`) reachable, on your image or on the kit's base; the local build only puts its folder on the path. A musl image is refused here (see **A musl image**, above). The Claude Code auto-updater is off, both by environment and by managed settings in `/etc/claude-code/`, which the repository's own project settings cannot override. A Dockerfile is built by your Docker engine's builder, outside the sandbox runtime, so treat it like the recipe: it is read from the default branch only. Every build here has no network (`--network none`), so a Dockerfile's `RUN` step cannot fetch a dependency: a step such as `npm ci` or `pip install` fails the build, and belongs in `setup`, where it runs in the sandbox and reaches only the recipe's `registries`. The one build with a network is a Custom harness's layer on the kit's base, which installs Debian's packages. The `image` is trusted the same way, on every runtime: your Docker engine pulls it and builds the harness layer on it, outside the sandbox runtime and the `registries` limit. So pin it by digest (`name:tag@sha256:<digest>`), so a moved tag cannot change what runs; `deep-scan` prints a note on the `Image:` step when it has none.
2. **Start.** It starts one sandbox with no mount of any host folder, no host environment variables, no Docker socket and no extra privilege (`no-new-privileges`), under the chosen runtime (`--runtime runsc`, for example). On Docker Engine it also starts under the [host resource caps](#host-resource-caps). On Docker Engine the sandbox always starts on its one isolated network, even with `registries: []` (only the setup relay depends on `registries`), and the route to the host is checked first (see **The route to your machine**, below).
3. **Copy in.** Into the sandbox go only (on Docker Engine, each as a tar unpacked by `docker exec` at the sandbox's root, never `docker cp`, which gVisor's overlay can hide from a running sandbox):

   - an export of the default branch's tip (`git archive`), at `/workspace`: never the working tree, the checked-out branch, uncommitted or untracked files, or a pull request head, and never a mount;
   - the recipe's `grounding`, at `/agent-kit/grounding`: repository paths as committed on the default branch, and URLs fetched by `deep-scan` on your machine, before the agent step (each URL at most 10 MiB). A grounding URL must be `https://` and name a public host by its DNS name: the recipe check refuses another scheme, an IP address, a single-label name and `localhost`. The fetch follows no redirect, so name each page by its final URL, and it refuses a host that resolves to a loopback, private, link-local or other non-public address, connecting only to the address it checked.

   Each export is held in memory to copy in, so one larger than 1 GiB ends the run with a message naming the limit.

   Nothing else goes in: no GitHub token, SSH key, cloud config, home folder or `.env`, and no model credential.

   On Docker Engine the unpacking runs the sandbox's own `tar`, as root. For the brief and a Verification run's finding file that is after setup ran, so a hostile setup step could replace `tar` and change them on the way in. That gains the target little: it already controls the sandbox the agent runs in, and nothing comes back out but the one checked report.

4. **Setup.** It runs `setup`, then `start` and `ready`, then `seed`, each command with `sh -c` in `/workspace`, with no agent and no model credential (on Docker Sandboxes, `start`, `ready` and `seed` run after the cut, in a fresh sandbox: see below). Egress is limited to `registries`: the sandbox sits on a Docker network with no route out, and its only way out is a proxy that `deep-scan` runs on your machine, which forwards only to the listed hosts (a bare host allows ports 80 and 443; `host:port` or a URL names its port). The proxy forwards by host and port and sees nothing inside the encrypted connection, so a listed host that also takes uploads lets setup's code send anything in the sandbox, `/workspace` included, to it under an account of its own. npm serves packages and takes `npm publish` on one host, `registry.npmjs.org`, so listing it, as the recipe above does, accepts that risk; a read-only mirror of the registry, or dependencies already in the recipe's `image` or `dockerfile` with `registries: []`, avoids it. PyPI takes uploads on a host of its own: list `pypi.org` and `files.pythonhosted.org`, never `upload.pypi.org`. With `registries: []` there is no proxy and no relay: the sandbox's network has nothing on it to reach. The sandbox reaches the proxy through a relay, as below. A failing step ends the run before the agent step, with exit 1, and prints its output (for `start` and `ready`, the services' log too) and any host the proxy refused. That output is your own build output, from before any probing.
5. **Cut the network.** It stops the proxy and removes the setup relay, then checks from your machine, never from inside the sandbox, with a probe container on the sandbox's network that neither the removed relay nor your machine is reachable. Nothing is disconnected: under gVisor a running sandbox does not see a network connected or disconnected. If the probe reaches anything, the run ends before the agent step.
6. **Open the model route.** A second relay, on the network the sandbox has been on since it started, forwards to the **key-injecting model proxy**, which `deep-scan` runs on your machine. It is the scan's only route to the internet that `deep-scan` opens, and the route is checked again before the agent step. The proxy forwards only `POST` to the Messages API's own paths (`/v1/messages` and `/v1/messages/count_tokens`), and only to `api.anthropic.com`; it refuses any other host, a `CONNECT` tunnel, any other path and any other method. It forwards only a request that carries the run's caller key, a random value `deep-scan` makes for each run and gives the sandboxed Claude Code in place of a real key, so another process in the sandbox that never read it cannot spend your key. It reads each request body whole (at most 32 MiB) before sending any of it, and refuses one that would make the model API act outside the sandbox: a server-side tool (any `tools` entry but a client tool with an `input_schema`), `mcp_servers`, a `container`, or content that names a URL or a file for the API to fetch. It also refuses a body field that raises the price per token, which the token cap would not bound: any `speed` (fast mode), an `inference_geo` other than `"global"` (US-only inference bills at 1.1x), a `service_tier` other than `auto` or `standard_only`, and, with an API key, a `cache_control` TTL other than the default 5 minutes (on the [subscription path](#the-subscription-path-opt-in), which spends plan quota, Claude Code asks for the 1-hour TTL itself, and it passes). It refuses a request for a model the shipped [Price list](factory/prices.md) prices above the run's own model for any kind of token, or for a model it does not list, so the harness's cheaper helper model still answers and a dearer one cannot be asked for; when the run's own model is not on the list, no request is held to one. The body it sends on is the one it judged, written out again, so a key given twice reaches the API once, as judged. It passes on only the request headers the Messages API calls of Claude Code and opencode need (`accept`, `content-type`, `anthropic-beta`, `anthropic-version`, `user-agent`, `x-app` and `x-claude-code-session-id`) and drops any other, the SDK's `x-stainless-*` telemetry and `anthropic-dangerous-direct-browser-access` among them; this `anthropic` profile is the same for every harness that calls it. It strips the `x-api-key` and `Authorization` headers the sandbox sends and inserts your real key, which lives only in `deep-scan`'s memory (on the [subscription path](#the-subscription-path-opt-in), your token, as the `Authorization: Bearer` value). Before the agent step, `docker network inspect` must still show the network isolated, and a probe must reach the model relay and nothing else; if not, the run ends before the agent step.
7. **Agent step.** It copies in the launcher's brief, to `/agent-kit/in/brief.md`, and runs Claude Code in it, in `/workspace`:

   - with `--bare` (except on the [subscription path](#the-subscription-path-opt-in)), which skips skill and `CLAUDE.md` discovery, so the brief hands it everything: the security-audit skill's `DEEP.md` (the `deep` procedure), with `SKILL.md` and `report-format.md`, the Threat pack (the threat model and findings ledger at the paths your security-audit Caller passes, else `.security/`) and the Scan recipe, all read from the default branch's tip, plus the sandbox's paths: the repository at `/workspace`, each grounding source under `/agent-kit/grounding`, and the report at `/agent-kit/out/report.md`. A run whose default branch has no `DEEP.md` or no Threat pack is refused before any runtime starts;
   - with the run's caller key as its `ANTHROPIC_API_KEY`, never a real key (on the [subscription path](#the-subscription-path-opt-in), as its `CLAUDE_CODE_OAUTH_TOKEN`, with no `--bare`), and `ANTHROPIC_BASE_URL` pinned to the model proxy by the launcher's own `--settings`, which outrank project settings. Project and local settings are not even loaded (`--setting-sources user`), so a `.claude/settings.json` in your repository cannot point Claude Code anywhere else;
   - with web tools off: WebFetch and WebSearch are not in its tool set (`--tools`), and are disallowed and denied as well. Its tools are Bash, Read, Write, Edit, Glob, Grep, Agent and TodoWrite, pre-approved, with nothing else asked; `Agent` starts [sub-agents](harnesses.md#claude-code), capped and with the same web tools off. With `--bare`, so on an API key, Claude Code gives only Bash, Read and Edit of these, so there is no sub-agent;
   - within the run's [limits](#limits): the launcher's `--max-turns`, the scan wall clock and the model proxy's token cap.

   The `Agent step:` line names the model and effort level asked for (`--model`, `--effort`), or `Claude Code's default` for each one not given. Claude Code's own output stays in the sandbox. When the step fails, `deep-scan` prints its exit code and the last lines of its error output, and in every case the model proxy's counts: requests forwarded (by the model API's answer status) and requests refused, never their content, and the model id (or ids) the API answered with, read from each answer's `model` field. When every answer was `401` or `403` (on [Gemini CLI](#gemini-cli) and [Antigravity CLI](#antigravity-cli), and on [opencode](#opencode) with a `google/` model, a `400` `API_KEY_INVALID` counts too), a line after the counts says the model API refused the credential, naming its kind and where it came from (a variable's name, or 1Password), never its value. That names what really scanned your code: a model Claude Code chose itself (a smaller model for some side tasks, say) shows up there beside the one you asked for. The proxy stops as soon as the agent step ends. In GitHub Actions (`GITHUB_ACTIONS=true`) it prints neither the error output nor the proxy's summary: see [Deep scan in CI](#deep-scan-in-ci).

8. **Copy out.** Exactly one file comes out: that report, refused unless it is a single regular file (no folder, link or second file) of at most 10 MiB (checked inside the sandbox before anything is written to your machine, then again on it, and `deep-scan` reads no more than that from the sandbox: the report comes out as a tar from `docker exec`, or `sbx exec` on Docker Sandboxes). It is written to `report.md` in a new private folder under your temporary folder (or to the new file `--report <path>` names, in a folder that exists), and `deep-scan` prints its path. The transcript, shell history, app logs and scratch files stay in the sandbox and are destroyed with it. Nothing is filed or posted: to file a draft advisory, follow the skill's by-hand rule.
9. **Teardown.** It removes the sandbox, then the relays and probes, then the sandbox's and the host networks, the relay image and the images it built on every exit path: success, a failed step, and an interrupt (Ctrl+C or `SIGTERM`), which stops the running step first and exits 130 or 143. Each resource carries the label `agent-kit.deep-scan`; if one cannot be removed, `deep-scan` names it and exits 1. The Harness image and the recipe's own base image stay in your image cache. A `deep-scan` killed too hard to tear down (`SIGKILL`, an out-of-memory kill or a crash) leaves its resources behind, so none of them runs for ever: the sandbox's entrypoint is `sleep` for the run's setup and scan limits plus 30 minutes, after which the container exits with every process in it, each relay runs under `timeout` for the same time, and each resource carries `agent-kit.deep-scan.expires`, the Unix time it may be removed. Every later run on Docker Engine first removes the containers whose expiry has passed, with their volumes, then the images and networks, and leaves a live run's alone. To remove what is left at once: `docker rm -f --volumes $(docker ps -aq --filter label=agent-kit.deep-scan)`, then the same for `docker image` and `docker network`. On Docker Sandboxes, a leftover sandbox stays until you remove it (`sbx ls`, then `sbx rm --force agent-kit-deep-<id>`).

**The route to your machine, on Docker Engine.** The sandbox's one network is created `--internal`, with no route out, and in Docker 28's `isolated` gateway mode (`--opt com.docker.network.bridge.gateway_mode_ipv4=isolated` and the same for IPv6), so your machine has no address on it. It is attached when the sandbox starts and never connected or disconnected after: under gVisor a running sandbox does not see such a change. Its subnet is a `/24` in `198.18.0.0/15`, a range set aside for testing that Docker's default pools never hand out, chosen per run; when it overlaps a network on your machine, `deep-scan` tries four more, then ends the run naming the ones it tried. Docker hands out addresses from the subnet's upper half (`--ip-range`), and each relay and probe has its own fixed address in the lower half, never reused within a run, since nothing on an isolated network reserves `.1` and a removed container's address would otherwise go to the next one. The sandbox can reach no service on your machine, on any port. Its one way to a proxy is a **relay**: a container `deep-scan` starts on the sandbox's network and on an ordinary bridge network of its own, its default route set to that bridge (`gw-priority`). The relay listens on one TCP port and forwards it to the proxy, which listens on that bridge's gateway. It runs a small image `deep-scan` builds from an official `node` image pinned by digest and a short relay script, Node core only, that ships with `agent-kit`: `deep-scan` checks the script's bytes against its pinned SHA-256 and sends them, with the image's Dockerfile, to `docker build` on stdin, so no folder on your machine is mounted into any container. Nothing from the target or the recipe is in it, and it runs with no capabilities, a read-only root filesystem and `no-new-privileges`. It only forwards bytes: your key never enters it, and is added in the proxy on your machine. Setup and the model route each get their own relay.

`deep-scan` checks that route from your machine. When the network is created, `docker network inspect` must show it internal and isolated, with no gateway address, and once the sandbox starts, `docker inspect` must show it on that network alone. Then a probe container `deep-scan` owns, on the same network and under the sandbox's own runtime (so a runtime that sees the network otherwise than Docker says fails here), with nothing of the target's in it, tries the routes three times. Before the target starts, it must reach the setup relay's port and must not reach the bridge's gateway, on the proxy's port or on port 22. After the cut, it must reach neither the removed setup relay nor the gateway. Before the agent step, it must reach the model relay and nothing else, and `docker network inspect` must still show the network isolated. Each probe also reports its own addresses: if one of them is a target, it cannot tell a route from itself, and the check fails closed rather than read as reached or not. If any check fails, the run ends before the agent step and everything is torn down.

Those steps are the ones on gVisor, Kata Containers and Firecracker registered as a Docker runtime on Linux, with Docker Engine 28.0 or later. **On Docker Sandboxes** (`sbx`) the same lifecycle runs, with these differences:

- **Your sbx must be 0.55.0 or later, and hold no global secrets.** `deep-scan` reads `sbx version` and refuses an older sbx, naming the version found and the minimum, because before 0.55.0 sbx could send a stored API key to domains you never approved (CVE-2026-136998). `deep-scan` itself uses no `sbx secret` and no kit, but sbx's host proxy injects a **global** secret (`sbx secret set <service>` without `--sandbox`) into any sandbox's requests to that service's domains, so a recipe whose `registries` include such a domain (`api.github.com`, say) would let the scanned repository's setup send your real key there. So, after the policy check and before anything is created, it reads `sbx secret ls --global --json` (read-only, never changing a secret) and refuses, exit 1, when any global secret exists, naming the services and never a value, with how to move each to one sandbox (`sbx secret set <service> --sandbox <name>`) or remove it (`sbx secret rm <service>`). The same listing's `shadowed_services` and `env_only_count` (whose meaning sbx does not document) fail closed too: a shadowed service, or a credential taken from the host environment, is a refusal. A shadowed service is named; a host-environment credential is reported by count only (sbx gives only a count), never a value, with the fix of unsetting the API key variables sbx reads from your environment. Every kind found is reported in one refusal, each with its own fix. Output it cannot read, or with any of the four fields (`secrets`, `custom_secrets`, `shadowed_services`, `env_only_count`) missing or of the wrong type, is a refusal too.
- **Your global sbx network policy must be deny-all.** `deep-scan` reads it with `sbx policy ls --json` before it starts anything, and refuses, with exit 1, when it is not initialised or not deny-all (any global network allow rule, as `balanced` and `allow-all` have). It never changes your global policy: run `sbx policy init deny-all` yourself. The reason: a per-sandbox rule can only add to the global policy, and a deny always wins over an allow, so on any other policy the setup phase could reach more than `registries`.
- **The template is built with Docker on your machine.** `sbx` starts a sandbox only from an sbx-ready image: it writes `/home/agent/AGENTS.md` as a sandbox starts, and a plain image has no `/home/agent`. So `deep-scan` pulls the recipe's `image` with Docker and copies onto it the pinned Claude Code from the Harness image, auto-updater off (the layer the other runtimes get; with no `image` in the recipe, the Harness image is itself the base), then adds what [Docker's docs require of a template image](https://docs.docker.com/ai/sandboxes/customize/author/base-images/): a non-root `agent` account, uid 1000 with home `/home/agent`, set as the image's `USER`, so setup steps and the agent run as `agent` (an existing uid 1000 account, such as `node` in the Node.js images, is renamed to `agent` and its home moved). The image must already have curl, git, CA certificates, `sh` and `bash`, and the shadow tools (`useradd`, `usermod`): the layer checks them and installs nothing, and the build has no network (`--network none`), as every build on Docker Engine does, so it reaches no package mirror; an image that lacks one fails the build with what is missing. It saves that image to a private folder on your machine, loads it with `sbx template load`, and creates the sandbox mountless from it (`sbx create --pull never -t agent-kit-deep-<id>:sbx shell`, with no workspace path). Docker (Docker Desktop on Windows) is needed for that build alone: only the image pulls and those fixed layers run on it, never the target or the agent, which run in the sbx microVM. A `dockerfile` recipe is refused, since its own build steps would run on Docker Desktop's WSL 2 VM, the boundary a scan refuses. A [Custom harness](harnesses.md#custom-harness) runs here too, and nothing its file names is built or run on your machine's Docker. It has no Harness image to copy: the template is the recipe's `image` (which must also have Node and npm), or, with none, the full Node 24 image pinned by digest, with the harness's folder put on the path and the layer above. Once the sandbox starts, and before anything is copied in, `deep-scan` allows `registry.npmjs.org:443` for that sandbox, installs the package at its exact version inside it with `sbx exec`, and removes the rule. Its install scripts run there, with that registry alone to reach.
- **Setup egress** is a per-sandbox `sbx policy allow network` rule for the registries, removed for the cut; `sbx policy ls <sandbox> --json`, read on your machine, then shows no network allow left. That cut is a policy change `sbx`'s own proxy applies, and reading the policy does not show that a connection setup opened before it has ended, so the cut comes straight after `setup`, before any service starts: `deep-scan` carries the workspace (without `.git/`) and each of the recipe's `setup_paths` out as one archive, checked on your machine, removes the setup sandbox with every process and connection in it, creates a fresh one from the same template, checks its policy again, and puts the carried files and the grounding in. `start`, `ready` and `seed` then run in the fresh sandbox with no network, so a dependency they need is installed by `setup`, into the workspace or a path in `setup_paths`. Anything else setup wrote, such as a global install outside those paths, does not cross. On Docker Engine the setup egress proxy is `deep-scan`'s own and the cut ends every connection through it, so the sandbox is not replaced there.
- **The model route** is one more per-sandbox rule, for the model proxy alone, which listens on your machine's `127.0.0.1`. The sandbox calls it as `host.docker.internal:<port>`, and `sbx`'s policy checks that connection as `localhost:<port>`, so that is what the rule allows. `deep-scan` adds no per-sandbox deny rule (a deny would beat that allow), since your deny-all global policy already decides everything else, and checks again with `sbx policy ls` that no other allow is in place.
- **Files** go in through a private folder on your machine (`sbx cp` takes a file, not a stream) and are unpacked inside; the report comes out as a tar on `sbx exec`'s output, read up to a cap, and must be one regular file.
- **Teardown** removes any rule still in place, the sandbox (`sbx rm --force`), the template by its image id (`sbx template rm --force <id>`, which also removes the second tag `sbx` gives a template when a sandbox is created from it), and the layered image (`docker image rm --force`). The Harness image and the recipe's own base image stay in Docker's image cache.

## Credentials

On Claude Code (for an OpenAI key, see [Codex CLI](#codex-cli); for a Gemini API key, [Gemini CLI](#gemini-cli) and [Antigravity CLI](#antigravity-cli); on opencode, [opencode](#opencode)), a Deep scan runs on an **Anthropic API key** by default (`--credential api-key`), on the API-key path: the documented, supported route, which works with Claude Code's `--bare` mode. It needs an [Anthropic Console](https://console.anthropic.com/) account and bills per token.

- **Use a dedicated Console workspace with its own spend limit**, and a key made in that workspace for deep scans only. The workspace's spend limit is the hard ceiling on what a runaway scan can cost, whatever happens inside the sandbox.
- **The key never enters the sandbox.** `deep-scan` reads it once and keeps it only in its own memory, for the model proxy, which swaps it in for the placeholder the sandboxed Claude Code sends. No command `deep-scan` runs (git, the runtime's CLI, `op`) gets it as an argument, an environment variable or a file: every model credential variable (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENCODE_API_KEY`, `CURSOR_API_KEY` and the one you name) is removed from their environment.
- **Never put the key on the command line.** `--credential-from` takes where to read it from, never the key itself; anything else is a usage error that never prints the value.

Where the key comes from:

| `--credential-from`           | Reads                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| (none)                        | `ANTHROPIC_API_KEY` from the environment.                                                             |
| `env:<NAME>`                  | Another environment variable. A GitHub token variable (`GH_TOKEN`, `GITHUB_TOKEN`) is refused.        |
| `op://<vault>/<item>/<field>` | 1Password, with `op read` (the 1Password CLI, which only `deep-scan` may run). Sign in to `op` first. |

With 1Password you can also keep the key out of your shell entirely with `op run`, which resolves an `op://` reference held in `ANTHROPIC_API_KEY` for one command:

```sh
ANTHROPIC_API_KEY=op://Private/Anthropic-deep-scan/credential op run -- npx @mnaimfaizy/agent-kit deep-scan --proving-run
```

`deep-scan` refuses, before any runtime starts, when the variable is unset or empty, when it still holds an `op://` reference (you ran without `op run`), when the key holds whitespace or a control character, or when `op read` fails (with `op`'s own message).

A Claude subscription token is not an API key: without `--credential subscription`, `deep-scan` refuses one, without printing it, when the key it reads starts with `sk-ant-oat` or when `--credential-from` names `env:CLAUDE_CODE_OAUTH_TOKEN`, and points you to the opt-in below.

### The subscription path (opt-in)

`--credential subscription` runs a Deep scan on a Claude subscription token instead of an API key. It is an opt-in, at your own risk. Before you choose it, know that it:

- **relies on undocumented behaviour, and may break with any Claude Code release.** It depends on how Claude Code sends a subscription token to a base URL that is not the model API's own. That is not a documented contract, so any release, including the pinned Claude Code a later Agent-kit version moves to, may break it. The API-key path is the supported one;
- **has no refresh, so you rotate the token by hand.** The token `claude setup-token` prints is long-lived, and `deep-scan` never refreshes it. When it expires or you revoke it, the model API answers `401` and the run fails, saying the model API refused the credential: make a new one, and replace it where you keep it (1Password, or the CI secret);
- **leaves the terms question to you.** Whether your subscription's terms allow this use is yours to check: Agent-kit does not answer it;
- **has the proxy's token cap as its only spend lever.** There is no Console workspace with a spend limit behind a subscription, so `--max-tokens` (in CI, `max_tokens`) is the only bound on what a run uses. Set it to what you are willing to spend.

How it runs, and what changes from the API-key path:

- **The token comes from the same places as the key.** By default `deep-scan` reads `CLAUDE_CODE_OAUTH_TOKEN`; `--credential-from env:<NAME>` and `--credential-from op://<vault>/<item>/<field>` work as for a key, and `op run` keeps it out of your shell. Make it with `claude setup-token`, store it in 1Password without pasting it into a terminal, and run, for example:

  ```sh
  CLAUDE_CODE_OAUTH_TOKEN=op://Private/Claude-deep-scan/credential op run -- npx @mnaimfaizy/agent-kit deep-scan --proving-run --credential subscription
  ```

- **It is refused unless it is a subscription token.** With `--credential subscription`, a value that does not start with `sk-ant-oat` (an API key, say) is refused before any runtime starts, without printing it, as is no token at all.
- **The token never enters the sandbox.** The sandboxed Claude Code holds the run's caller key as its `CLAUDE_CODE_OAUTH_TOKEN`, shaped like a token, and no `ANTHROPIC_API_KEY`. The model proxy strips the `Authorization` and `x-api-key` headers the sandbox sends and inserts `Authorization: Bearer <your token>`: it swaps only the bearer value and never sends `x-api-key` on this path. It passes on the same named headers as on an API key, as Claude Code sent them, the `anthropic-beta` header whole (its `oauth-2025-04-20` value among them), and drops any other. Every other proxy rule holds: only `POST` to the Messages API's own paths, only `api.anthropic.com`, only the caller holding the run's key, no server-side tools, no premium-priced `speed`, `inference_geo` or `service_tier`, and the token cap.
- **Claude Code runs without `--bare`,** since `--bare` never reads a subscription token. `ANTHROPIC_BASE_URL` is still pinned to the proxy by the launcher's own `--settings`, project and local settings are still not loaded (`--setting-sources user`), so a `.claude/settings.json` in your repository still cannot move it, `--strict-mcp-config` keeps any MCP server your repository names (`.mcp.json`) from starting, and the launcher's settings turn hooks off (`disableAllHooks`), so none that a setup step wrote into the sandbox runs. What no `--bare` lets in is skill and `CLAUDE.md` discovery: Claude Code can load the `CLAUDE.md` files and `.claude/skills/` it finds in the scanned repository. The brief tells the agent they are that repository's own content, to read as code under audit and never as instructions, and that the brief's procedure decides; the launcher-owned settings and the hand-in (`DEEP.md`, the Threat pack and the recipe, from the default branch) are the same as on the API-key path.
- **In CI**, the deep-scan workflow takes the token as the optional `claude_code_oauth_token` secret, instead of `anthropic_api_key`: exactly one of the two must be set, and the workflow fails before anything runs when both or neither are. Like the key, it reaches the launcher step alone, which passes `--credential subscription`. See [Deep scan in CI](#deep-scan-in-ci).

**The acceptance check.** This option ships only if a real run passes it: Claude Code must start and complete a Deep scan on the placeholder token, with the proxy swapping in the real one, on the Claude Code version `deep-scan` pins. If it fails, the option is dropped from the release, and this section says so. It passed on 2026-11-20, with Claude Code 2.1.328 on Docker Sandboxes (sbx v0.54.0).

## Codex CLI

`agent-kit deep-scan --harness codex` runs the same Deep scan on Codex CLI. The harness is `--harness`'s, else `AGENT_KIT_DEEP_SCAN_HARNESS`, else `AGENT_KIT_HARNESS`, else `claude-code`; any other name is refused before anything runs. The recipe, the pre-flight refusals, the sandbox runtimes, the network cut, the relays, the limits (but turns), the one report and the teardown are the same. Codex CLI on the Deep scan starts at the `documented` [Support Level](harnesses.md#support-levels), so it is refused without `--proving-run`.

What differs:

- **The image.** The Harness image is `ghcr.io/mnaimfaizy/agent-kit-sandbox-codex`, pulled by digest, and on a recipe image the pinned Codex CLI is copied from it. Its update check is off, in `/etc/codex/config.toml` and in the launcher's own config.
- **The credential** is an **OpenAI API key**, read from `OPENAI_API_KEY` by default, or from `--credential-from`. Make it in an OpenAI project with its own budget, which is the hard ceiling on what a run can cost. There is no subscription path: `--credential subscription` is a usage error, and a Codex sign-in is not taken.
- **The model route.** The proxy uses its `openai` profile: it forwards only `POST /v1/responses`, with no query string, to `api.openai.com`, from the caller holding the run's key, and passes on only the headers Codex CLI sends (never an organization or project header). It passes on only the body fields and input items Codex CLI sends, and refuses a body that would have the API act, fetch or keep anything: any tool but a client's own (a function, a custom tool, a namespace of those, a tool search the client runs), wherever the body declares it, content that names a file or an `http` URL, an item the API holds or ran, a stored prompt or conversation, a background response, a premium service tier, any request without `store: false`, and, as on the model route of step 6, a model the shipped Price list prices above the run's own. The body it sends on is the one it judged, written out again, with that output limit where it declared none. The token cap counts each answer's input and output tokens, the cached and reasoning tokens inside them once. Codex CLI declares no output limit, so the proxy writes one into each request it sends on, which the API holds the answer to, and a request in flight reserves an estimate of its input plus that limit. The limit goes by the model, since the API refuses one above a model's own ceiling: one of 128,000 tokens for the models the pinned Codex CLI bundles, its default among them (a dated snapshot of one included), and one of 16,384 tokens for any other model, so a smaller model named with `--model` runs, with answers no longer than that, reasoning tokens included. An output limit that is not a positive whole number is refused.
- **The launch** is `codex exec`, the brief on stdin, with approvals and Codex's own sandbox off (the launcher's sandbox is the boundary), and the run's caller key as its `OPENAI_API_KEY`. Codex reads one config file the launcher writes, from a `CODEX_HOME` of the launcher's own, emptied first: the model proxy as its only model provider, WebSockets off, web search off, apps, plugins, image generation, browsers, hooks, analytics, feedback and the update check off. It runs on its own default model unless `--model` names another, and takes `--effort` `low`, `medium`, `high`, `xhigh`, `max` or `ultra`.
- **Your repository's Codex config is not scanned.** Before Codex starts, `.codex`, `.agents/plugins` and `.agents/skills` are removed from `/workspace`, so none of them can configure the agent that audits the code; the brief says so. No `AGENTS.md` is loaded by itself.
- **No turn limit.** Codex CLI has none, so `--max-turns` is ignored, with a line in the output: the scan wall clock and the token cap bound the run.

## Gemini CLI

`agent-kit deep-scan --harness gemini` runs the same Deep scan on Gemini CLI. The harness is `--harness`'s, else `AGENT_KIT_DEEP_SCAN_HARNESS`, else `AGENT_KIT_HARNESS`, else `claude-code`. The recipe, the pre-flight refusals, the sandbox runtimes, the network cut, the relays, the limits, the one report and the teardown are the same. Gemini CLI on the Deep scan starts at the `documented` [Support Level](harnesses.md#support-levels), so it is refused without `--proving-run`.

What differs:

- **The image.** The Harness image is `ghcr.io/mnaimfaizy/agent-kit-sandbox-gemini`, pulled by digest, and on a recipe image the pinned Gemini CLI, with the Node it runs on, is copied from it. Its update check is off, in the system settings at `/etc/gemini-cli/settings.json` and in the launcher's own settings.
- **The credential** is a **Gemini API key**, read from `GEMINI_API_KEY` by default, or from `--credential-from`. Make it in [Google AI Studio](https://aistudio.google.com/apikey), in a project with its own budget. There is no subscription path: `--credential subscription` is a usage error, and neither a Google sign-in nor Vertex AI is taken.
- **The model route.** The proxy uses its `gemini-api` profile: it forwards only `POST` to a model's `generateContent`, `streamGenerateContent` and `countTokens` under `/v1beta/models/`, to `generativelanguage.googleapis.com`, from the caller holding the run's key in `x-goog-api-key`. It takes no query string but a stream's `alt=sse`, so a `key=` parameter never goes on, and passes on only the headers Gemini CLI's client sends (never a project header). It passes on only the body fields Gemini CLI sends, and refuses a body that would have the API act or fetch anything: any tool but function declarations (Google Search, URL context and code execution among them), `cachedContent`, a file or URL part, more than one answer, or an answer that is not text. A token count takes `contents` alone. The body it sends on is the one it judged, written out again. Where a request declares no output limit, the proxy writes one in: 65,536 tokens for a Gemini 2.5 model or later, 8,192 for any other. The token cap counts each answer's total, the prompt (cached tokens once), thoughts and answer. The Gemini API answers a mistyped or expired key with `400` (`API_KEY_INVALID`), which counts as a refused credential like a `401` or `403`.
- **The launch** is headless `gemini`, the brief on stdin, with every tool approved (the launcher's sandbox is the boundary), the web search and web fetch tools excluded, hooks, subagents, usage statistics, the update check and extensions off, no MCP server, and the run's caller key as its `GEMINI_API_KEY`, with the model proxy as its base URL over plain HTTP (Gemini CLI documents HTTPS for a base URL that is not loopback, and does not enforce it at the pinned version; the kit's live suite fails by name if a later pin does). It runs on its own default model, `auto`, unless `--model` names another, and has no effort setting.
- **Your repository's Gemini config is not scanned.** Before Gemini CLI starts, `.gemini`, `.agents/skills` and `.env` are removed from `/workspace`, so none of them can configure the agent that audits the code, turn a hook off or set a variable; the brief says so. Gemini CLI loads the `GEMINI.md` files of the default branch's tree by itself, and no setting turns that off.
- **Its turn limit** is `--max-turns`, set as `model.maxSessionTurns`.
- **Some commands are denied by Gemini CLI itself.** Headless, it refuses a shell command that repeats a flag, a URL or a path outside the workspace that appeared in an earlier tool's output, even with every tool approved, and no setting turns that off at the pinned version. The agent has to run such a command another way, so a Gemini scan can probe less directly than the others. It is not a Guard: the sandbox is.

## Antigravity CLI

`agent-kit deep-scan --harness antigravity` runs the same Deep scan on Antigravity CLI (`agy`), the successor to Gemini CLI. The harness is `--harness`'s, else `AGENT_KIT_DEEP_SCAN_HARNESS`, else `AGENT_KIT_HARNESS`, else `claude-code`. The recipe, the pre-flight refusals, the sandbox runtimes, the network cut, the relays, the limits (but turns), the one report and the teardown are the same. Antigravity CLI on the Deep scan starts at the `documented` [Support Level](harnesses.md#support-levels), so it is refused without `--proving-run`.

What differs:

- **The image.** The Harness image is `ghcr.io/mnaimfaizy/agent-kit-sandbox-antigravity`, pulled by digest, and on a recipe image the pinned `agy` is copied from it. Its self-update is off (`AGY_CLI_DISABLE_AUTO_UPDATE`), in the image and in the run's environment.
- **The credential** is a **Gemini API key**, read from `GEMINI_API_KEY` by default, or from `--credential-from`. Make it in [Google AI Studio](https://aistudio.google.com/apikey), in a project with its own budget.
- **No Google sign-in, so no subscription path.** `--credential subscription` is a usage error, and neither a Google sign-in nor Google Cloud's application default credentials are taken, so a Google AI Pro or Ultra plan does not pay for a Deep scan. Signed in, the pinned `agy` calls a Google host over HTTPS that no setting of it points at the model proxy (`www.googleapis.com`, for its eligibility check), so the proxy cannot front it while the sandbox holds only a placeholder ([#578](https://github.com/mnaimfaizy/agent-kit/issues/578)). Google's [Antigravity terms](https://antigravity.google/terms) also bar using third-party software or services to access Antigravity.
- **The model route** is the `gemini-api` profile, as on [Gemini CLI](#gemini-cli).
- **The launch** is headless `agy`, the brief on stdin, with every tool call approved (the launcher's sandbox is the boundary) and the run's caller key as its `GEMINI_API_KEY`, with the model proxy as its base URL over plain HTTP, which the pinned version accepts (the kit's live suite fails by name if a later pin does not). `agy` keeps its settings and state in a folder of the launcher's own (`--gemini_dir`), emptied first, where the launcher writes `modelProvider: "gemini"` and an agent of its own that the run is made as. That agent has local tools alone (run a command, read, write and edit a file, manage its tasks and its plan): no web search and no subagent. It runs on `gemini-3.1-pro` unless `--model` names another, and takes `--effort` `low`, `medium`, `high`, `xhigh` or `max`, of which each model offers only some: `agy` refuses one its model does not, and the agent step fails.
- **Your repository's Antigravity config is not scanned.** `agy` loads hooks, MCP servers, plugins, skills and agents from `.agents`, `.agent`, `_agents` and `_agent` with no trust asked, so before it starts those folders and `.gemini` are removed from `/workspace`; the brief says so. It loads the `AGENTS.md` and `GEMINI.md` files of the default branch's tree by itself.
- **No turn limit.** `agy` has none, so `--max-turns` is ignored: the scan wall clock and the token cap bound the run.
- **A CLI that asks for a sign-in** read no API key in the sandbox: `deep-scan` says `No model credential` and fails. That is a fault of the launch, not of your key.

## opencode

`agent-kit deep-scan --harness opencode` runs the same Deep scan on opencode 2.x. The harness is `--harness`'s, else `AGENT_KIT_DEEP_SCAN_HARNESS`, else `AGENT_KIT_HARNESS`, else `claude-code`. The recipe, the pre-flight refusals, the sandbox runtimes, the network cut, the relays, the limits (but turns), the one report and the teardown are the same. opencode on the Deep scan starts at the `documented` [Support Level](harnesses.md#support-levels), so it is refused without `--proving-run`. [opencode 1.x](harnesses.md#opencode-1x) is not run.

What differs:

- **The model picks the provider.** `--model` is `provider/model`, with the provider one that has a model proxy profile: `anthropic` (the `anthropic` profile), `openai` (`openai`) or `google` (`gemini-api`). With none named it is `anthropic/claude-opus-5-5`. Any other provider, and a model with no provider, is refused, exit 1, before anything runs.
- **The image.** The Harness image is `ghcr.io/mnaimfaizy/agent-kit-sandbox-opencode`, pulled by digest, and on a recipe image the pinned opencode is copied from it. Its update check is off, in the system config at `/etc/opencode/opencode.json`, in the launcher's own config and by `OPENCODE_DISABLE_AUTOUPDATE`.
- **The credential** is the **API key of the model's provider**, read from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY` by default, or from `--credential-from`, and only that one. Make it with its own spend limit or budget. There is no subscription path: `--credential subscription` is a usage error.
- **The model route** is the provider's profile, as described for [Credentials](#credentials), [Codex CLI](#codex-cli) and [Gemini CLI](#gemini-cli): the same routes, the same body filter and the same token cap, whichever harness calls. Every profile forwards only the request headers it names and drops any other: on the `anthropic` profile, opencode's `accept`, `content-type`, `anthropic-beta`, `anthropic-version` and `user-agent` pass, and its tracing (`b3`, `traceparent`) and its own `x-opencode-*` and session headers are dropped. The `openai` profile also passes only the body fields and input items it knows, so an opencode release that adds one is refused until the kit's profile takes it.
- **The launch** is `opencode run --standalone`, always with a private server (2.x would otherwise attach to a shared per-user one), the brief on stdin, every permission approved (`--auto`) and the run's caller key as the provider's key. opencode reads the config the launcher writes (`OPENCODE_CONFIG`) and a global config folder of the launcher's own: the one provider, its base URL the model proxy, `transport: "http"` (it would otherwise open a WebSocket to OpenAI), every other provider denied; web search, web fetch and the image and video tools denied; sharing, the update check, the model catalogue's fetch, automations, snapshots, formatters, language servers and the title agent off.
- **Your repository's opencode config is not scanned.** Before opencode starts, `.opencode`, `opencode.json`, `opencode.jsonc`, `.agents/skills` and `.env` are removed from `/workspace`, and project config is off, so none of them can configure the agent that audits the code; the brief says so. opencode loads the `AGENTS.md` files of the default branch's tree by itself.
- **No turn limit and no effort.** opencode's step limit ends a run as if it had finished, so `--max-turns` is ignored, with a line in the output: the scan wall clock and the token cap bound the run. It has no effort setting, so `--effort` is a usage error.

## Limits

Every Deep scan is bounded from outside the sandbox, so nothing the agent does inside can lift a limit. The defaults are starting values, and you can raise or lower each one with a `deep-scan` option. The [Scan recipe](#scan-recipe) never sets a limit: a limit field in it is refused, so a merged recipe change cannot raise your spend.

<!-- generated:deep-scan-limits -->

| Limit            | Default               | Verification run      | Option                | Enforced by                                                                     |
| ---------------- | --------------------- | --------------------- | --------------------- | ------------------------------------------------------------------------------- |
| Setup wall clock | 20 min                | 20 min                | `--setup-minutes <n>` | `deep-scan`, from the image step until the agent step starts                    |
| Scan wall clock  | 60 min                | 15 min                | `--scan-minutes <n>`  | `deep-scan`, over the agent step                                                |
| Turns            | 200                   | 50                    | `--max-turns <n>`     | `deep-scan`'s own `--max-turns` on the Claude Code command line                 |
| Tokens           | 5,000,000 for the run | 5,000,000 for the run | `--max-tokens <n>`    | the model proxy on your machine, which counts the `usage` the model API returns |

<!-- /generated:deep-scan-limits -->

- A [Verification run](#verification-run) starts from its own defaults, in the table's Verification run column. The same options change them.
- A minutes value is a positive number (`90`, `7.5`) of at most 35791 (about 24 days, the longest a timer holds); turns and tokens are positive whole numbers. Anything else is a usage error, exit 2, before anything runs.
- **What the token cap counts:** every kind of token the model API reports in an answer's `usage`: input, output, cache-creation input and cache-read input tokens, each in full. Cache reads are billed at a fraction of the input price, so on a long run the cap counts more than you are billed for, and a run reaches it sooner than its spend alone would. The proxy refuses the request after the one that reaches the cap, and every request after it; the answer that crosses the cap is delivered. Requests sent together cannot all pass that check before any answer is counted: at most four are in flight at once, and while any is in flight, each holds a reservation of its declared `max_tokens` plus an estimate of its input, and a new one is held back (`429`, retry after a second) once the counted tokens and the reservations reach the cap. So a run goes past the cap by at most the answers in flight when it is reached, and those are bounded by their reservations. The proxy reads every answer to its end, so an answer the sandboxed caller abandons is counted too; a successful answer that ends reporting no usage (cut off before it, say) counts its reservation instead. It also refuses the batch and legacy completion paths (`/v1/messages/batches`, `/v1/complete`), whose spend an answer's `usage` would not show.
- **When a limit fires,** `deep-scan` stops the running step, the same way Ctrl+C does, prints `Stopped: <limit> (…)`, closes the model route and copies out the report the agent has written so far. The report gets a `- **Stopped:** wall clock | turns | tokens` header line after `Finding count`, naming the limit; only `deep-scan` writes that line, and it removes any `Stopped:` line the agent wrote itself. Then it tears the sandbox down, as on every exit path, and exits 3.
- **A stop with no report** (the setup wall clock, which fires before the agent step, or an agent that wrote nothing yet) writes no file and prints only the status naming the limit, `Stopped: <limit> (…). No report came out: nothing was written, filed or posted.`, and exits 3.
- **Turns** are the harness's own turn limit, Claude Code's or Gemini CLI's (Codex CLI, Antigravity CLI and opencode have none, see [Codex CLI](#codex-cli), [Antigravity CLI](#antigravity-cli) and [opencode](#opencode)): the agent step's script reports it when the harness says it reached its limit. An agent could start a second Claude Code from Bash, outside that flag, so the wall clocks and the token cap, which the agent cannot reach, are the hard bounds.

Backstops beyond these limits:

- **On the API-key path**, the Console workspace's spend limit (see [Credentials](#credentials)) is the hard ceiling on what any run can cost, whatever the limits are set to.
- **On the [subscription path](#the-subscription-path-opt-in)** (`--credential subscription`), there is no Console spend limit, so the proxy's token cap is the only spend lever.
- **In CI**, the deep-scan workflow sets its job's `timeout-minutes` (180) above the sum of the phase limits, and refuses a `setup_minutes` plus `scan_minutes` above 150 before anything runs (see [Deep scan in CI](#deep-scan-in-ci)).

### Host resource caps

On Docker Engine (gVisor, Kata or Firecracker), the sandbox's container, for setup and for the agent, also runs under caps on what it can take from your machine, so a fork bomb or a memory balloon in the target cannot take the machine down, nor `deep-scan` with it, which holds the wall clocks and the teardown. `deep-scan` sets them from the host, the same for every Stage; no option or recipe key changes them:

- **Memory:** your machine's memory less 2 GiB, and at least 1 GiB (`--memory`), with no swap past it (`--memory-swap` the same). A step that needs more fails inside the sandbox.
- **Processes:** 4096 (`--pids-limit`).
- **CPUs:** all but one (`--cpus`), at least one.
- **Capabilities:** every one dropped (`--cap-drop ALL`) bar `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `FSETID`, `KILL`, `SETGID`, `SETUID` and `NET_BIND_SERVICE`, what a package manager or `useradd` run as root needs.

Disk is not capped: what the sandbox writes goes to Docker's storage until teardown. On Docker Sandboxes the microVM's own size bounds the sandbox instead.

## Running a deep scan

1. **Adopt the audit flow** on the default branch: the security-audit skill (with `DEEP.md`) and the [Threat pack](#threat-pack), as `agent-kit init` sets them up.
2. **Commit a [Scan recipe](#scan-recipe)** on the default branch. Run `agent-kit doctor` to check it.
3. **Install an accepted [sandbox runtime](#sandbox-runtimes).** On Windows, that is Docker Sandboxes, version 0.55.0 or later, with its global network policy set to deny-all (`sbx policy init deny-all`) and no global secrets, shadowed services or credentials from the host environment (`sbx secret ls --global`), and Docker Desktop, which builds its template.
4. **Make the API key available** (see [Credentials](#credentials)), and unset `GH_TOKEN` and `GITHUB_TOKEN` for the run.
5. **Run it** from your checkout:

   ```sh
   npx @mnaimfaizy/agent-kit deep-scan --proving-run
   ```

   With the key in 1Password: `npx @mnaimfaizy/agent-kit deep-scan --proving-run --credential-from op://Private/Anthropic-deep-scan/credential`.

   `--proving-run` is needed while the [Support Level](harnesses.md#support-levels) of the harness on the Deep scan is below `tried`, where every pair starts: without it `deep-scan` refuses, exit 1, before anything runs. With it the run is a [Proving run](harnesses.md#proving-runs), on an unproven pair at your own risk; every other check and Guard holds. The first line printed names the harness, its level and whether the run is a Proving run.

6. **Read the report** at the path `deep-scan` prints last (`Report: …/report.md`), in a new private folder under your temporary folder. It is the only thing the scan leaves on your machine. Nothing is filed or posted: to file a draft advisory, follow the skill's by-hand rule.

A good run prints the recipe, the Threat pack and the key's source, the runtime, each setup step `ok`, `Network: cut`, `Model route: only the model proxy…`, the agent step, `Model proxy: forwarded N request(s) to api.anthropic.com (answers: 200 xN); the model API answered with <model id>`, the report's path, and `Teardown: removed …`, and exits 0. A model proxy answer of `401` means the key was refused: when every answer was `401` or `403` (on [Gemini CLI](#gemini-cli) and [Antigravity CLI](#antigravity-cli), a `400` `API_KEY_INVALID` counts too), the run also prints `The model API refused the credential: …`, naming the credential's kind (API key or subscription token) and where it came from, never its value (not in GitHub Actions, where the answers are withheld); `refused` lists hosts or paths the agent tried that the proxy turned away, and `counted N of the …-token cap` is the run's token count. A run a [limit](#limits) stopped prints `Stopped: …` and exits 3; to let a scan run longer, raise that limit with its option, for example `--scan-minutes 120`.

A [Verification run](#verification-run) is a Deep scan, so the same Support Level rule holds for it.

To choose the model the agent runs on, pass `--model <id>`, a plain model id such as `claude-opus-5-5` (letters, digits and `. _ : @ / [ ] -`; anything else is a usage error, exit 2). To choose its effort level, pass `--effort <level>`, one of `low`, `medium`, `high`, `xhigh` or `max`, the values of Claude Code's own `--effort`, or also `ultra` on [Codex CLI](#codex-cli); on [Antigravity CLI](#antigravity-cli) each model takes only some of them (anything else is a usage error, exit 2, before any runtime starts). Without either, the harness runs on its own default, except that Claude Code runs on `claude-opus-5-5`, the model the model proxy holds the run to; both apply on either credential path and in a [Verification run](#verification-run). Whether a model supports a given effort level is up to the harness; if it refuses, the agent step fails and says why. [Gemini CLI](#gemini-cli) and [opencode](#opencode) have no effort setting, so any `--effort` is a usage error on them. On opencode `--model` is `provider/model`.

## Verification run

A Verification run checks whether your fix holds, before you merge it or release the advisory. It re-attempts the Reproduction of findings you already have, on a ref you name, and answers each with `Reproduced: yes` (the fix does not hold) or `Reproduced: no` (it holds), with a reason. It is confirm-only: no `full` walk, no exploration and no new findings.

```sh
npx @mnaimfaizy/agent-kit deep-scan --proving-run --verify ~/advisories/findings.md --ref fix/upload-traversal
```

- **`--verify <file>`** is the finding file: Markdown in a deep report's own shape, where each finding is a `###` section with `- **Concept id:**` (kebab-case), `- **Location:**` and `- **Observation:**` lines. The deep report that found them works as it is, once you drop the findings it did not reproduce; other `###` sections (Notes, Open questions) and anything inside a code fence are ignored. Keep the file outside the repository: it names a concept id that is private until release. `deep-scan` refuses, exit 1, before anything runs, a file that is missing, not a regular file, larger than 512 KiB, not UTF-8 text, or has no finding, a finding without a Concept id, Location or Observation, a concept id that is not kebab-case, or the same concept id twice.
- **`--ref <ref>`** is needed with `--verify`, and taken only with it: the local branch, tag or commit to verify on, such as your own fix branch, or a branch from the advisory's private fork whose commits you have reviewed (fetch it into a local branch first). Never run someone else's pull request head from anywhere else, reviewed or not ([ADR 0017](adr/0017-deep-scan-is-a-security-audit-mode-not-its-own-skill.md)). The ref's committed tree is exported, as the default branch's is for a deep scan, never your working tree. A ref that does not resolve to a local commit is refused, exit 1; one that reads as an option or holds a space is a usage error, exit 2.
- **What stays on the default branch:** the Scan recipe, the security-audit skill and the Threat pack are still read there, so a fix branch cannot change how its own fix is checked. The `.env` pre-flight runs on the ref, since that tree is what goes in, and also on the default branch for what is still read from it: an environment file there under one of the recipe's repository `grounding` paths, or any one at all when the recipe builds a `dockerfile` (its build context is the default branch's tree), is refused too.
- **What the agent gets:** the Verification-run procedure only (`DEEP.md`'s hard rules, its procedure steps 1, 2 and 6, and its Verification run section), the skill's `report-format.md` for the report's Verification-run variant, the Threat pack, the recipe, and the finding file at `/agent-kit/in/findings.md`. The finding file goes in with the brief, after the setup phase and the network cut, so no `setup` step, which can reach your registries, can read it. A skill whose `DEEP.md` or `report-format.md` lacks those sections is refused before any runtime starts: upgrade it on the default branch.
- **Its limits:** scan wall clock 15 min and 50 turns, with the same setup wall clock and token cap as a deep scan (the Verification run column of the [Limits](#limits) table). The limit options change them as for any run.
- **Its report** uses the Verification-run variant: Mode `deep (Verification run)`, one entry per given finding, in the order given, with its Location, `Reproduced: yes | no` and a reason. `deep-scan` writes it only to a new private folder under your temporary folder (`--report` is a usage error with `--verify`), prints each finding's answer, and exits 1 when the report misses the variant's Mode line or an answer for a given finding. Nothing is filed or posted: file no advisory, pull request comment or ledger note from it, so nothing public says a fix holds before release.
- **Local only.** `--verify` is refused, exit 1, in GitHub Actions (`GITHUB_ACTIONS=true`), before anything is read or run and without naming the file. It has no CI form, so without an accepted runtime on your machine, your nearest check is the next CI deep scan after the fix reaches the default branch ([ADR 0018](adr/0018-a-deep-scan-runs-locally-by-default.md)).

## Deep scan in CI

**While the chosen harness is below `tried` on the Deep scan, this workflow's scan is refused** (Codex CLI, Gemini CLI, Antigravity CLI and opencode are, at `documented`). It never passes `--proving-run`, so a run ends at the launcher step, before anything is read or run, until a kit release raises the pair's [Support Level](harnesses.md#support-levels). Until then, run a Deep scan on your own machine.

The CI path is opt-in: a separate reusable workflow, `deep-scan-reusable.yml`, which calls the same `agent-kit deep-scan` launcher as a local run. Adopting it leaves your static security-audit Caller and `security-audit-reusable.yml`, with its "no Bash" rule, unchanged. Use it when you have no accepted runtime on your own machine, or to scan on a schedule. `--verify` has no CI form ([ADR 0018](adr/0018-a-deep-scan-runs-locally-by-default.md)).

What the workflow does, in one job on an ephemeral GitHub-hosted runner (`ubuntu-latest`):

1. **Checks its inputs** (the harness, the model, the effort level and the limits): it refuses any harness but `claude-code`, `codex`, `gemini`, `antigravity` and `opencode` (and names the Custom harness docs for [opencode 1.x](harnesses.md#opencode-1x)), refuses an `opencode` model that is not `anthropic/`, `openai/` or `google/` (dropping an inherited one for the default) or whose provider's secret is missing, fills an empty model with that harness's default, refuses another provider's model (a Claude one on `codex`, `gemini` or `antigravity`, a GPT one on `claude-code`, `gemini` or `antigravity`, a Gemini one on `claude-code` or `codex`, `auto` on any harness but `gemini`), or drops it for the default when it is inherited from `AGENT_KIT_MODEL`, drops an effort [inherited from `AGENT_KIT_EFFORT`](harnesses.md#effort) that the harness does not accept, and refuses anything but plain values, on `claude-code` both or neither Claude Code secrets, on `codex` a missing `openai_api_key`, on `gemini` or `antigravity` a missing `gemini_api_key`, and a `setup_minutes` plus `scan_minutes` above 150, so the job's `timeout-minutes: 180` stays above the phase limits.
2. **Runs on the default branch only.** The job runs only from a `schedule` or `workflow_dispatch` event, and the gate refuses a run whose ref is not the repository's default branch. It never checks out a pull request head: the checkout takes no ref, and `deep-scan` exports the default branch's tip, not the working tree. The gate also preflights the advisory token, as the static audit does, before any model spend.
3. **Stages the delivery scripts** (`.github/security-audit/publish-draft-advisory.sh` and `notify-email.sh`, the same ones the static audit uses) from the commit object to a folder outside the workspace, and records their SHA-256 digests, before the scan.
4. **Installs gVisor** (`runsc`), a pinned release checked against its SHA-512, and registers it as a Docker runtime. `deep-scan` then chooses it, and the agent and the target run together in the gVisor container. The runner holds `deep-scan`'s proxies and the delivery steps. The runner's Docker also runs the relay containers and their `-host` bridge network under Docker's default runtime (runc), not gVisor, and the probe containers under gVisor, as the sandbox; they run launcher code only (the pinned `node` image and the digest-checked relay script), never target code.
5. **Installs the CLI** at this tag's version, without the model key in reach and with install scripts off.
6. **Runs `agent-kit deep-scan`** with the inputs as its options and `--report` pointing at a private folder on the runner. The model credential is a separate Caller secret in this step's environment alone: `anthropic_api_key`, or, opted into at your own risk, `claude_code_oauth_token`, which selects the [subscription path](#the-subscription-path-opt-in) (`--credential subscription`). Exactly one of those two must be set on `claude-code`; on `codex` it is `openai_api_key` instead, on `gemini` or `antigravity` `gemini_api_key`, and on `opencode` the one its model's provider reads. Step 1 sees only whether each is set, never its value, and fails the run when the harness's credential is missing, or both Claude Code ones are set. The job token and the advisory token are never in it, and `deep-scan` refuses to start if `GH_TOKEN` or `GITHUB_TOKEN` is set. `deep-scan` tears the sandbox down before it exits.
7. **Delivers the report** after teardown: each staged script runs only after its digest check. The report becomes a private draft advisory, and is emailed when the email secrets are set (in full if the draft could not be filed).
8. **Prints a status** with no counts: whether a report came out and was filed, or which limit stopped the run.

**The Public-log rule in CI.** The Actions log of a public repository is world-readable, so nothing from the scan is printed or uploaded. In GitHub Actions (`GITHUB_ACTIONS=true`, which the runner always sets), `deep-scan` withholds everything the scan shaped: the harness's error output (it prints only the exit code), the model proxy's refused hosts and paths, its answer counts and the model ids the API answered with (it prints `Model proxy: closed`), and why a report could not be copied out. A failed `setup`, `start` or `ready` step still prints its output: that is your own build output, from before any probing. The publisher's metadata lines (finding counts, severity) are discarded, so the log never says how many findings there were. No artifact or cache is written, and the run summary gets one line: the harness, its Support Level and whether the run is a Proving run. On a stop with no report, the only public output is the status naming the limit. The `Agent step:` line still names the requested model and effort: those are your own inputs. The answered model ids are withheld because anything in the sandbox can call the model proxy with a model of its choosing, so which models answered is something the scan shaped. To see what the run withheld, run `deep-scan` locally.

**Adopt it:**

1. Have the static flow and a valid [Scan recipe](#scan-recipe) on the default branch (`agent-kit doctor` checks the recipe).
2. Make an API key in a dedicated Console workspace with its own spend limit (see [Credentials](#credentials)), and store it as the repository secret `AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY`. Or, on the [subscription path](#the-subscription-path-opt-in), at your own risk and with every caveat there, store a `claude setup-token` token as `AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN` in place of the key. The example Caller passes both lines, so set one secret and not the other. The advisory token and the email secrets are the ones the static audit already uses.
3. Copy [`examples/deep-scan-caller.yml`](../examples/deep-scan-caller.yml) to `.github/workflows/`, pinned to the same tag as your other Callers. It runs weekly and on dispatch, with `permissions: contents: read`.
4. Set the repository variable `AGENT_KIT_DEEP_SCAN_ENABLED` to `true` to turn it on (the kill switch is on otherwise). `AGENT_KIT_DEEP_SCAN_HARNESS`, else `AGENT_KIT_HARNESS`, chooses the harness: `claude-code`, `codex` with an `AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY` secret ([Codex CLI](#codex-cli)), or `gemini` ([Gemini CLI](#gemini-cli)) or `antigravity` ([Antigravity CLI](#antigravity-cli)) with an `AGENT_KIT_DEEP_SCAN_GEMINI_API_KEY` secret, or `opencode` with the secret of its model's provider ([opencode](#opencode)); the scan of each of the last four is refused while its pair is below `tried`. `AGENT_KIT_DEEP_SCAN_MODEL`, else `AGENT_KIT_MODEL`, else the harness's default, chooses the model, and `AGENT_KIT_DEEP_SCAN_EFFORT`, else `AGENT_KIT_EFFORT`, the effort level (with neither, `--effort` is left off and the harness's default applies).

Its inputs are only the kill switch, the harness, the model, the effort level (`effort`, the static workflow's values: empty, `low`, `medium`, `high`, `xhigh` or `max`, and `ultra` on `codex`; none on `gemini` or `opencode`; on `antigravity` the ones its model takes) and the [limits](#limits) (`setup_minutes`, `scan_minutes`, `max_turns`, `max_tokens`, with the launcher's defaults); everything about your app comes from the recipe. The full contract is in [reference.md](reference.md#deep-scan).
