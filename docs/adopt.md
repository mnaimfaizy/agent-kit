# Adopt Agent-kit

> First adoption? Follow [Getting started](getting-started.md) step by step, or run `npx @mnaimfaizy/agent-kit init --tag <tag>` ([Adopt with the CLI](getting-started.md#adopt-with-the-cli)), which copies the Kit-owned paths, writes the Callers and the Threat pack skeleton, and prints the GitHub-side steps. This page is the contract behind both.

Adopt follows a split contract:

- live-reference reusable workflows via `uses: ...@<semver-tag>`
- copy the **Kit-owned paths** from the same exact tag: the shipped skill folders in `.agents/skills/` (linked from `.claude/skills/` for Claude Code) and the runtime folders in `.github/`

Do not mix tags between workflow pins and copied skills.

## Companion library (not Agent-kit)

Procedure skills such as `implement`, `tdd`, and `wayfinder` are not vendored here. Adopt **[Matt Pocock's skills](https://github.com/mattpocock/skills)** separately — copy from that repo or use its Claude plugin. That library is outside this kit's Release line; there is no SemVer pin for it in Adopt docs.

## Tag-pinned workflow references

Pin reusable jobs to an immutable SemVer tag:

- `uses: <owner>/agent-kit/.github/workflows/security-audit-reusable.yml@v1.2.3`
- `uses: <owner>/agent-kit/.github/workflows/agent-plan-reusable.yml@v1.2.3`
- `uses: <owner>/agent-kit/.github/workflows/agent-implement-reusable.yml@v1.2.3`
- `uses: <owner>/agent-kit/.github/workflows/agent-review-reusable.yml@v1.2.3`
- `uses: <owner>/agent-kit/.github/workflows/agent-review-response-reusable.yml@v1.2.3`

No floating major tags (`@v1`) are part of the contract.

## Copy Kit-owned paths from the same tag

From the exact same tag used in `uses:`, copy each Kit-owned path. The source of truth is [`kit-owned-paths.txt`](../kit-owned-paths.txt) at the root of every tag from `v1.0.0-alpha.11`; the list below matches it, and a contract test keeps the two in step. Replace each path whole: delete it, then copy it fresh (the loop in [Getting started §3](getting-started.md#3-copy-the-runtime-files-from-the-same-tag) does this, and so do the CLI's `init` and `upgrade`). Never edit these paths. Your own skills next to the kit's in `.agents/skills/` and `.claude/skills/` are never touched. Each Portable skill is copied from its source in the tag, `skills/<name>/`, into the canonical `.agents/skills/<name>/` (the manifest's `skills/<name>/ -> .agents/skills/<name>/` lines, [ADR 0052](adr/0052-consumers-install-portable-skills-into-dot-agents-skills-and-link-each-harness.md)), which Codex, Cursor, Gemini CLI, OpenCode and Antigravity read as it is. In Agent-kit's own repository `.agents/skills/<name>` is a symlink, so never copy through it. That release's manifest starts with a `format-3:` line, which older CLIs refuse: update the CLI before you upgrade to it.

Claude Code reads only `.claude/skills/`, so if you use it, each skill also gets one relative link, `.claude/skills/<name>` -> `../../.agents/skills/<name>`, never a second copy. Commit the links with the rest. `agent-kit init --skills-for <harness,...>` picks the harnesses (by default `--harness` and every harness whose folder your repository has); `agent-kit upgrade --skills-for ...` changes the pick, and without it each harness keeps what it has. The links are the record of the pick: there is no settings file. By hand, run `ln -s ../../.agents/skills/<name> .claude/skills/<name>` for each skill. On Windows, links need Developer Mode and `git config core.symlinks true`; without them `init` and `upgrade` refuse to write the links, and `doctor` reports a link git checked out as a plain file.

Don't install a Kit-owned skill with `npx skills` in a Consumer: [Install individual skills](install-skills.md) is for Skill installers who don't adopt the kit. A project install writes its own copy into `.agents/skills/<name>/` and an absolute link (a junction on Windows) at `.claude/skills/<name>`, which `agent-kit doctor` reports. To undo it, remove that link, then run `agent-kit upgrade --tag <the tag your pins name> --force`: with the link gone its files show as deleted, and `--force` lets `upgrade` restore them (it discards changes in Kit-owned paths only).

- `.agents/skills/code-review/`
- `.agents/skills/security-audit/`
- `.agents/skills/security-finding-triage/`
- `.agents/skills/security-response/`
- `.agents/skills/explainer/` — a Kit-owned path copied with the rest. No First-class flow uses it; you use it by hand. Its per-repository settings in your own `docs/agents/explainer.md` (template: [`examples/explainer-config.md`](../examples/explainer-config.md)) are not Kit-owned and survive upgrades.
- `.agents/skills/instruction-drift-audit/` — a Kit-owned path copied with the rest. No First-class flow uses it; you run `/instruction-drift-audit` by hand. Its adapter, `instruction-drift-audit.config.yml` at your repository root (keys: [`ADAPTER.md`](../skills/instruction-drift-audit/ADAPTER.md)), is not Kit-owned and survives upgrades; a host that adopted the skill as `upstream-brief` keeps its `upstream-brief.config.*`, which is still read.
- `.agents/skills/qa-plan/` — a Kit-owned path copied with the rest. No First-class flow uses it; you run `/qa-plan` by hand on an open pull request (in a `go autonomous` [`orchestrate`](orchestrate.md#autonomous-runs) run on a `stack` or `url` target, a QA session follows it from its brief instead). Its config, `qa.config.yml` at your repository root (keys: [`ADAPTER.md`](../skills/qa-plan/ADAPTER.md)), and any Hazard packs it names are not Kit-owned and survive upgrades. Guide: [QA](qa.md).
- `.agents/skills/manual-qa/` — a Kit-owned path copied with the rest. No First-class flow uses it; you run `/manual-qa` by hand on a QA Plan, against a local QA Stack or a hosted test URL (in a `go autonomous` [`orchestrate`](orchestrate.md#autonomous-runs) run on a `stack` or `url` target, a QA session follows it from its brief instead). It reads the `run:` and `report:` sections of the same `qa.config.yml` (keys: [`ADAPTER.md`](../skills/manual-qa/ADAPTER.md)), which is not Kit-owned.
- `.agents/skills/plain-prose/` — a Kit-owned path copied with the rest. No First-class flow uses it; you run `/plain-prose` by hand on a file or pasted text a person will read. It has no config: it reads your glossary (`CONTEXT.md` or `GLOSSARY.md`) when one exists and leaves its terms alone.
- `.agents/skills/orchestrate/` — a Kit-owned path copied with the rest. No First-class flow uses it; you run `/orchestrate #<n> #<n>` by hand to have one session run a set of issues through other sessions, or `/orchestrate --spec <n> --team` for a Team Run, where each teammate runs the spec's tickets assigned to them. Its config, `orchestrate.config.yml` at your repository root (keys: [`CONFIG.md`](../skills/orchestrate/CONFIG.md)), is not Kit-owned and survives upgrades (template: [`examples/orchestrate.config.yml`](../examples/orchestrate.config.yml)); its run folders, and the Run Records in `<run_dir>/records/`, stay in the gitignored `run_dir` it names, and run folders are pruned only once you set `prune.after_days`. Guide: [Orchestrate](orchestrate.md).
- `.agents/skills/address-pr-review/` — a Kit-owned path copied with the rest. The [Review response](review-response.md) flow runs it unattended, reading it from your default branch; you can also run `/address-pr-review <n>` by hand to answer the review threads on an open pull request. It fixes in a worktree under a gitignored working directory, one commit per finding, and posts each reply and resolution only after you confirm. Its config, `address-pr-review.config.yml` at your repository root (keys: [`ADAPTER.md`](../skills/address-pr-review/ADAPTER.md)), is not Kit-owned and survives upgrades; without one, every key takes its default.
- `.github/agent-runtime/` — hooks and settings the jobs load from the Consumer checkout and run from a read-only copy under `$RUNNER_TEMP`:
  - `confine-reads-to-workspace.mjs`: PreToolUse hook that denies Read/Grep/Glob outside the workspace. Plan, implement, review, audit.
  - `read-confinement.settings.json`: settings that run the read hook. Plan, review (implement checks it too).
  - `security-audit.settings.json`: settings that run the read hook and write hook. Audit.
  - `implementer.settings.json`: settings that run the read hook, write hook, and push guard. Implement.
  - `confine-writes-to-worktree.mjs`: PreToolUse hook that keeps writes in the worktree and out of `.git/`, judged on the path with symlinks resolved. Implement, audit.
  - `guard-implementer-push.mjs`: PreToolUse hook that refuses any push except the expected one. Implement.
  - `plan-comment.mjs`: on the plan's Launcher path ([every harness but `claude-code`](harnesses.md#which-harness-runs-each-stage)), posts the plan comment from the Stage result, mentions and HTML comments neutralised, and the status comment. Review.
  - `review-response-publish.mjs`: the trusted push of the [Review response's Launcher path](review-response.md#the-responder-through-the-launcher): it checks the Stage result against the Work list, validates the bundle and pushes it. Review response.
  - `implement-branch.mjs` and `implement-publish.mjs`: the trusted scripts of the [implementer's Launcher path](plan-implement-review.md#the-implementer-through-the-launcher), which name the branch, validate the bundle, push it and open the draft pull request. The second imports the Review response script under `.github/agent-review-response/`. Implement.
  - `review-threads.mjs`: the review's trusted thread script: lists the reviewer's open threads with their Verdicts for its brief, checks that every Review report entry links a thread, and posts the reviewer's replies; on the review's Launcher path ([every harness but `claude-code`](harnesses.md#which-harness-runs-each-stage)) it posts the review and the Review report from the Stage result, and the status comment. Review.
  - `check-git-config.mjs`: allowlist check of the checkout's git config and hooks, run before and after the agent. Implement.
- `.github/security-audit/` (prompt, and the publish, email and `codex` status comment scripts the audit stages from a trusted commit)
- `.github/agent-pipeline/` (planner and implementer contracts, and the draft-PR fallback script)
- `.github/agent-review-response/` (the trusted script of the [Review response](review-response.md) flow, read from your default branch's tip rather than the tag your `uses:` pins, so merge it there before the first round)
- `.github/agent-factory/` (the Factory's sweep, bundled into one file that the `factory-dispatcher` workflow runs from your default branch's tip, see [the Dispatcher](factory/dispatcher.md); the implement stage's draft-PR fallback runs the same file, so copy it for plan and implement too)

The copied paths and workflow references should always move together on upgrade.

## Security-audit reusable job

1. Copy the Caller pattern from `examples/security-audit-caller.yml`.
2. Pin the reusable workflow reference to a release tag for stable adoption.
3. Supply Consumer-owned Threat pack paths and secrets.

## Deep-scan reusable job (opt-in)

1. Copy the Caller pattern from `examples/deep-scan-caller.yml`; your security-audit Caller stays as it is.
2. Pin `uses: <owner>/agent-kit/.github/workflows/deep-scan-reusable.yml@<tag>` to the same tag as your other Callers.
3. Commit a Scan recipe on the default branch, set the Caller's `AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY` secret (passed as `anthropic_api_key`: an API key from a dedicated Console workspace with its own spend limit; with the harness set to `codex`, set `AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY` instead, passed as `openai_api_key`: an API key from an OpenAI project with its own budget; with `gemini` or `antigravity`, set `AGENT_KIT_DEEP_SCAN_GEMINI_API_KEY` instead, passed as `gemini_api_key`: a Gemini API key from a project with its own budget; with `opencode`, set the one of those three API keys that your model's provider reads), and turn it on with the `AGENT_KIT_DEEP_SCAN_ENABLED` repository variable.

On `codex` the model credential is `openai_api_key`, and the workflow's scan is refused while that pair is below the `tried` Support Level ([Codex CLI](security-audit.md#codex-cli)). On `gemini` and `antigravity` it is `gemini_api_key`, refused the same way while the pair is below `tried` ([Gemini CLI](security-audit.md#gemini-cli), [Antigravity CLI](security-audit.md#antigravity-cli); Antigravity CLI takes no Google sign-in). On `opencode` it is the key of the provider the model names (`anthropic/`, `openai/` or `google/`), refused the same way ([opencode](security-audit.md#opencode)). On `claude-code` it is one of two Caller secrets, never both. `anthropic_api_key` is the supported path. `claude_code_oauth_token`, a Claude subscription token from `claude setup-token`, is an opt-in at your own risk (`deep-scan --credential subscription` locally): it relies on undocumented behaviour and may break with any Claude Code release, it has no refresh, so you rotate it by hand, it leaves the terms question to you, and the proxy's token cap is the only spend lever (`max_tokens`). See [the subscription path](security-audit.md#the-subscription-path-opt-in).

It runs on the default branch only, from a schedule or `workflow_dispatch`, and delivers privately like the static audit. What it does and what stays out of the log: [Deep scan in CI](security-audit.md#deep-scan-in-ci).

## Consumer-owned contract surface

- Caller workflow triggers and allowlist policy
- Kill switch (the examples read the `AGENT_KIT_SECURITY_AUDIT_ENABLED` repository variable)
- advisory token for draft GHSA creation (`advisories_token`)
- optional Dependabot alerts token (`dependabot_alerts_token`)
- optional scanner command
- optional email notification secrets

The job token is not a secret input: reusable workflows use `github.token`, limited by the Caller's `permissions:`. The Caller must grant at least the permissions each reusable workflow lists in [reference.md](reference.md).

The Agent-kit reusable workflow provides the job body; the Consumer controls policy and repository-specific inputs.

## Plan-implement-review reusable jobs

1. Copy the Caller pattern from `examples/plan-implement-review-caller.yml`.
2. Pin reusable workflow `uses:` references to a release tag for stable adoption.
3. Set your label names, allowlist, and Kill switch policy in the Caller (the example reads the `AGENT_KIT_AGENT_FLOW_ENABLED` master switch and one Stage switch per job; see [getting-started §8](getting-started.md#8-turn-the-flows-on-kill-switch-variables)).
4. Provide your own verify commands in the implement caller input.

### Plan-implement-review caller-owned contract surface

- trigger labels (for example `agent:plan`, `agent:implement`, `agent:review`)
- allowlist policy and kill switch
- branch policy and merge policy
- verify commands (lint, tests, typecheck, etc.)
- optional workflow-dispatch controls

## Dependabot for stable workflow pins

Enable Dependabot for `github-actions` and keep updates on stable tags only.
Pre-releases (`-alpha.N`, `-beta.N`, `-rc.N`) are intentionally not auto-bumped.

Example configuration:

```yaml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: "/"
    schedule:
      interval: weekly
    ignore:
      - dependency-name: "*"
        versions:
          - "*-alpha.*"
          - "*-beta.*"
          - "*-rc.*"
```

## Check an adoption with doctor

`npx @mnaimfaizy/agent-kit doctor` checks a Consumer against the tag its Callers pin (CLI from `v1.0.0-alpha.12`; how to run it: [Getting started](getting-started.md#check-the-setup-with-doctor)). It is read-only: it runs git in your checkout without hooks or configured filter commands, writes nothing to it, and never changes GitHub settings. Kit files come from the git tag, not from the npm package, and tags without `kit-owned-paths.txt` (up to `v1.0.0-alpha.10`) are refused: adopt those by hand with that tag's `docs/adopt.md`.

| Check                        | Result when it does not hold | Runs in `--ci` | How                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uses:` pins agree           | fail                         | yes            | Every Agent-kit `uses:` in `.github/workflows/` names the same repository and Release-line tag. Pins of a fork or a GitHub Enterprise mirror pass with a note: the other checks then compare against that repository.                                                                                                                                                                                                                                                                                                                                                                         |
| Kit-owned paths match        | fail                         | yes            | Each destination in the tag's `kit-owned-paths.txt` has the same git tree hash in your working copy (tracked and untracked files, minus ignored ones) as its source at the tag (for a mapped skill, `skills/<name>/`). Paths marked skip-worktree (a sparse checkout, say) are compared as committed at HEAD, and skipped only if HEAD has no copy.                                                                                                                                                                                                                                           |
| Scan recipe                  | warn                         | yes            | Whether `.security/scan-recipe.yml` is in your working copy and, if so, valid ([format](security-audit.md#scan-recipe)). Having none passes: only a Deep scan needs one.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Secrets set                  | fail; warn if optional       | no             | Each `secrets.X` a Caller passes. Required or optional comes from the reusable workflow's `secrets:` block at the pinned tag. The model credentials are optional there, and the Stage credential check below asks for them. For a tag with no `cli/harnesses.json`, which predates harness choice, it checks the model credential itself: it fails when a Deep scan job has both of its Claude Code secrets set, and warns when a job passes, or has set, neither `claude-code` credential (`claude_code_oauth_token` or `anthropic_api_key`), asking for the API key first on the Deep scan. |
| Variables set                | fail                         | no             | Each `vars.X` a Caller reads, unless every read falls back with `\|\|` (the model variables), or it sets the Run Record sink or the Factory's daily token cap, which are optional however they are read. The Kill switch variables are required: set them to `true` or `false`.                                                                                                                                                                                                                                                                                                               |
| Trigger labels exist         | fail                         | no             | Each Caller's `trigger_label`, or the reusable workflow's default at the tag when the Caller leaves it out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Claude GitHub App installed  | fail                         | no             | Only while a Stage still runs on `claude-code-action` (its harness resolves to `claude-code`, or cannot be read, and the pinned workflow has the action step); otherwise skipped as not needed. Organization repositories only: GitHub does not show a personal account's app installations to a `gh` login, so there it is skipped.                                                                                                                                                                                                                                                          |
| Your GitHub App is set up    | fail; warn if unused         | no             | [Your own GitHub App](plan-implement-review.md#your-own-github-app-optional), optional: `AGENT_KIT_APP_ID` and `AGENT_KIT_APP_PRIVATE_KEY` are both set or neither, and a Caller job passing one input without the other fails. Warns when both are set and an implement or Review response job does not pass them, or its pinned tag takes none; an implement job on `claude-code-action`, which does not use your App, is only noted.                                                                                                                                                       |
| Your GitHub App is installed | fail                         | no             | Only with both set. Organization repositories only, as for the Claude App; an installation on selected repositories is skipped, as `gh` cannot see which.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| CI starts for agent pushes   | fail; warn if empty          | no             | For each implement (outside `claude-code-action`) and Review response job that passes no App: `ci_workflow` names a workflow in your checkout with a `pull_request` trigger. Empty warns that CI needs a manual approval; an expression is skipped.                                                                                                                                                                                                                                                                                                                                           |
| Default branch `update` rule | warn                         | no             | [Repository hardening §1](repository-hardening.md#1-default-branch-an-update-rule). Each ruleset check also warns when any GitHub App (yours included), the Write role or another role below Maintain is on the bypass list.                                                                                                                                                                                                                                                                                                                                                                  |
| Branch `creation` rule       | warn                         | no             | [Repository hardening §2](repository-hardening.md#2-release-branches-a-creation-rule). Matters only if you cut releases from branches.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `v*` tag ruleset             | warn                         | no             | [Repository hardening §3](repository-hardening.md#3-release-tags-a-v-tag-ruleset): creation, update and deletion blocked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Release tag pushes           | warn                         | no             | On a personal account, a workflow that pushes tags with `GITHUB_TOKEN`; see [Personal-account repositories](repository-hardening.md#personal-account-repositories-pushing-release-tags).                                                                                                                                                                                                                                                                                                                                                                                                      |
| Stage harness                | fail                         | no             | For each Stage job a Caller runs, the harness, model and effort its `with:` resolves to from your repository and organization variables, each with its source. Fails on a harness name that no reusable workflow accepts (each workflow's `harness` input in the [reference](reference.md) lists the names). A setting written as an expression doctor cannot evaluate (anything but variables and quoted strings joined by `\|\|`) is reported as skipped.                                                                                                                                   |
| Stage credential             | fail                         | no             | At least one secret the Stage's harness accepts is both passed by the Caller job and set on the repository or organization, whether or not the Stage's Kill switch is on. Prints the `gh secret set` command. A Deep scan on `claude-code` with both of its credentials set fails, as every run would.                                                                                                                                                                                                                                                                                        |
| Stage effort                 | fail; warn if inherited      | no             | The rule a run's preflight applies: the Stage's own effort that its harness does not accept, or any of its own on a harness with no effort setting, fails; one inherited from `AGENT_KIT_EFFORT` is dropped at run time, so it warns.                                                                                                                                                                                                                                                                                                                                                         |
| Stage model                  | warn                         | no             | `AGENT_KIT_MODEL` reaching a Stage that runs on another harness than `AGENT_KIT_HARNESS` (or `claude-code`): set that Stage's `AGENT_KIT_<STAGE>_MODEL`.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Stage Support Level          | fail                         | no             | A security Stage on a pair below [`tried`](harnesses.md#support-levels), a harness the tag, or the Stage's reusable workflow at the tag, does not run, a pair with no level, and Cursor CLI on a Stage it is not offered for ([ADR 0025](adr/0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md)) fail. Any other pair at `documented` passes with a detail line. While the tag's security audit workflow still runs `anthropics/claude-code-action`, its `claude-code` run is not refused below `tried`, so that is a detail line too; a `codex` audit below `tried` fails.        |
| Harness variables            | warn                         | no             | Only for a tag with no `cli/harnesses.json`: each `AGENT_KIT_HARNESS` or `AGENT_KIT_<STAGE>_HARNESS` variable set, which the tag ignores. The five Stage checks above are then skipped.                                                                                                                                                                                                                                                                                                                                                                                                       |

The Stage checks read the pinned tag's `cli/harnesses.json` as data; doctor runs no code from the tag. A check it could not run (no admin `gh` login, `--ci`, a refused API call, a Caller `secrets:` block written as a flow mapping, anchor, alias or merge key, or, for the Stage checks, a `with:` block written that way, an input value that is an anchor or alias, or a job whose merge key may hold its `with:`) is reported as **skipped** and never counts as passed. The run exits 1 on any fail; `--strict` turns warnings into failures. Fix commands are printed for a POSIX shell, and only for names that pass a strict allowlist; anything else is shown escaped, to fix by hand. When the Kit-owned paths differ, the failure names the fix, `npx @mnaimfaizy/agent-kit@<version> upgrade --tag <tag>` (from the CLI's `v1.0.0-beta.1`), and also links this page's [copy step](#copy-kit-owned-paths-from-the-same-tag) at the tag, to re-copy the paths by hand instead.

## Adopting the Factory

To adopt the Factory (the Dispatcher, the Stage Callers and the merge gate's blueprint), run `agent-kit init --factory`, then `agent-kit factory setup`: see [Adopting the Factory](factory/setup.md). `init --factory` reads its blueprint from the tag's `examples/factory/` (`factory-config.json`, `risk-rules.json` and the `factory-*.yml` Callers), so a tag must carry them.

## Upgrading

Move the `uses:` pins and the copied files to the new tag in the same commit. Read the CHANGELOG between the two tags first; a Major bump means Caller changes. Step-by-step: [Getting started → Upgrading](getting-started.md#upgrading).

`npx @mnaimfaizy/agent-kit upgrade --tag <new-tag>` does both for you, from pins on `v1.0.0-alpha.11` or later. It replaces each Kit-owned path the new tag lists (delete, then copy), deletes paths only the old tag listed, rewrites only the `@<tag>` of the Agent-kit `uses:` pins, prints the `examples/` diff for you to apply to your Callers by hand, and finishes with the `doctor --ci` checks. It writes only local files, commits nothing, and refuses before changing anything if a path it would replace has uncommitted changes (unless `--force`).

## Further reading

- [Getting started](getting-started.md) — first adoption, step by step
- [Workflow reference](reference.md) — every input, secret, and permission
- [Releases](releases.md) — SemVer, pre-releases, changelog policy
- [Security model](security-model.md) — public-log rule, private delivery, gates
- [Security audit](security-audit.md) — `full` / `pr` Caller, and the opt-in [deep-scan Caller](security-audit.md#deep-scan-in-ci)
- [Plan → implement → review](plan-implement-review.md) — labels, Verified plan, draft PR
- [Copilot restore](copilot-restore.md) — inert archive, choose-one generation
- [Issuebridge reference Consumer](issuebridge.md) — target state + stand-up checklist (not an extract runbook)
