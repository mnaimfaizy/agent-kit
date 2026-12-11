# Getting started

A complete first adoption of Agent-kit in a Consumer repository, in order. Budget about 30 minutes. Terms in **bold** are defined in [GLOSSARY.md](../GLOSSARY.md).

You will:

1. [Check prerequisites](#1-prerequisites)
2. [Pick a tag](#2-pick-a-tag)
3. [Copy the runtime files](#3-copy-the-runtime-files-from-the-same-tag)
4. [Add secrets](#4-add-secrets)
5. [Add the Caller workflows](#5-add-the-caller-workflows)
6. [Create trigger labels](#6-create-trigger-labels)
7. [Prepare the security audit](#7-prepare-the-security-audit)
8. [Turn the flows on](#8-turn-the-flows-on-kill-switch-variables)
9. [Do a first run](#9-first-run)

Prefer a command? [Adopt with the CLI](#adopt-with-the-cli) does steps 3, 5 and 7 and prints steps 4, 6 and 8 as `gh` commands. Along the way, settle the [decisions you'll make](#decisions-youll-make). Then [check the setup with `doctor`](#check-the-setup-with-doctor), and see [Troubleshooting](#troubleshooting) and [Upgrading](#upgrading).

## Decisions you'll make

None of these blocks the first run, but each comes up during setup. Settle them on purpose rather than by default:

- [ ] **Vocabulary clashes.** The kit's docs, prompts and logs use the terms in [GLOSSARY.md](../GLOSSARY.md), such as **Allowlist**, **Kill switch** and **Threat pack**. If your repository already uses one of these words for something else, decide how your own docs tell the two apart; the kit's terms are not renamed per Consumer.
- [ ] **Branch prefix strategy.** The implementer's branches start with `branch_prefix` (default `{{harness}}/`: `claude/` on `claude-code`, `codex/` on `codex`, and so on for each harness). It is an ordinary input, so it can be an expression over the issue's labels. For example, `fix/` for issues labelled `bug` and `feat/` for the rest:

  ```yaml
  branch_prefix: ${{ contains(github.event.issue.labels.*.name, 'bug') && 'fix/' || 'feat/' }}
  ```

  A `workflow_dispatch` run has no issue in its event, so it gets `feat/`. The prefix is checked before the agent runs (valid branch-name start, at most 24 characters); see [`branch_prefix`](reference.md) and `branch_name_template` in the workflow reference.

- [ ] **Where the Threat pack lives.** The audit Caller defaults to `.security/threat-model.md` and `.security/findings-ledger.md` (step 7). Keep it out of any folder you publish, such as a `docs/` site: the threat model maps your attack paths.
- [ ] **How much `verify_commands` covers.** After implement succeeds, a separate verify job runs them on the agent's branch after `setup_commands`; through the Launcher ([every harness but `claude-code`](harnesses.md#which-harness-runs-each-stage)) a failure also opens no pull request. Keep them to fast checks (lint, typecheck, unit tests); slow suites stay in your PR CI, which runs on the draft PR anyway. If a check needs a toolchain, use a [setup preset](../examples/setup-presets/).
- [ ] **Merge policy.** Nothing in the kit merges, but a GitHub App (the Claude App, or [your own](plan-implement-review.md#your-own-github-app-optional)) can merge its own pull request unless a ruleset stops it. Decide who merges once your default branch has the `update` rule: see [Repository hardening](repository-hardening.md).
- [ ] **Whether `trusted_spec_authors` is set.** Empty (the default), review checks the Spec axis only against a Verified plan. Listing logins lets their `<!-- agent-kit-brief -->` issue comment stand in as the spec when there is no plan; see [Plan → implement → review](plan-implement-review.md).

## Adopt with the CLI

The CLI (from `v1.0.0-beta.1`) writes the files for steps 3, 5 and 7, then prints steps 4, 6 and 8 as `gh` commands to run yourself. Run it from a clean checkout of your repository:

```bash
npx @mnaimfaizy/agent-kit init --tag <tag>
```

On a terminal it asks for the flows (`pipeline` for plan → implement → review, `audit` for the security audit, `review-response` for the [Review response](review-response.md), or several), the logins for `allowlist_actors`, the default branch, `verify_commands`, a [setup preset](../examples/setup-presets/), where the Threat pack goes and the harness. Each answer is also a flag (`--flows`, `--actors`, `--default-branch`, `--verify`, `--preset`, `--threat-pack-dir`, `--harness`), and `--yes` asks nothing, for scripts and CI. It then:

- copies every Kit-owned path from the tag (step 3);
- writes `.github/workflows/agent-pipeline.yml`, `.github/workflows/security-audit.yml` and/or `.github/workflows/agent-review-response.yml` from the tag's `examples/`, with your logins, the tag, your default branch, your `verify_commands` and the preset filled in (step 5). It refuses a tag whose example does not have the placeholders it expects, rather than write a half-filled Caller;
- writes the Threat pack skeleton to `.security/threat-model.md` and `.security/findings-ledger.md`, or to `--threat-pack-dir`, and points the audit Caller there (step 7). Fill in the threat model before the first audit;
- creates `.github/dependabot.yml` with the `github-actions` block if you have none; otherwise it prints the block for you to merge;
- prints the secrets, labels, Claude GitHub App, rulesets and Kill switch steps as `gh` commands, with your own GitHub App's steps as optional, and runs the `doctor --ci` checks.

**Skills for each harness.** The Portable skills land once, in `.agents/skills/`, which Codex, Cursor, Gemini CLI, OpenCode and Antigravity read as it is. Claude Code reads only `.claude/skills/`, so when it is picked `init` also writes one relative link per skill there, `.claude/skills/<name>` -> `../../.agents/skills/<name>`, never a second copy ([ADR 0052](adr/0052-consumers-install-portable-skills-into-dot-agents-skills-and-link-each-harness.md)). `--skills-for <harness,...>` picks the harnesses, by the ids `npx skills` uses (`claude-code`, `codex`, `cursor`, `gemini-cli`, `opencode`, `antigravity`); by default it is `--harness` plus every harness whose folder your repository has (`.claude/`, `.cursor/` and so on). Commit the links. `upgrade --skills-for` changes the pick later; without it, each harness keeps what it has. On Windows, links need Developer Mode and `git config core.symlinks true`: without them `init` refuses to write the links and says so, and `--skills-for` without `claude-code` needs none.

**Harness.** `init` also asks which [harness](harnesses.md) runs every Stage (`--harness <name>`, default `claude-code`), and writes nothing about it into the Callers: it only changes the printed steps, taken from the tag's [`cli/harnesses.json`](harnesses.md#harnessesjson). For another harness it prints `gh variable set AGENT_KIT_HARNESS`, and, for each Stage of your flows that the harness cannot run there (the tag's kit does not run that Stage on it yet, it has no [Support Level](harnesses.md#support-levels) for it, or the static security audit is below `tried`), `gh variable set AGENT_KIT_<STAGE>_HARNESS --body claude-code` with the reason. The secrets step then lists, for each harness a Stage runs on, the preferred credential with where to get it, and the alternatives. `AGENT_KIT_HARNESS` applies to every Stage of every Caller, the Deep scan and flows you add later included, and the pins cover only the flows of that run: set any other Stage's variable yourself. Per-Stage choices are yours to make with the [harness variables](#8-turn-the-flows-on-kill-switch-variables). A tag from before `v1.0.0-beta.14` has no `harnesses.json`, so `init` accepts only `claude-code` with it. `init` refuses `custom:<name>`: a Custom harness is a file you write deliberately ([ADR 0027](adr/0027-a-harness-adapter-returns-a-launch-plan-as-data.md)), not something `init` sets up.

It writes only local files, commits nothing and changes no GitHub setting. It refuses, before writing anything, to overwrite an existing Caller or Kit-owned path (`--force` overwrites, and lists any uncommitted changes it would discard first), and never overwrites an existing Threat pack file. Kit-owned paths that already match the tag are left alone, so to add the other flow later, run `init` again with just that flow. To move an existing adoption to another tag, use [`upgrade`](#upgrading). Review `git diff`, commit, then work through the printed steps and the [first run](#9-first-run).

The steps below are the same adoption by hand.

## 1. Prerequisites

- A GitHub repository where you are an admin (you will add secrets, variables, and labels).
- A Claude subscription that works with Claude Code, and the `claude` CLI installed locally (for `claude setup-token`); or an Anthropic API key.
- `gh` CLI, authenticated (`gh auth status`), for the label and settings commands below. The web UI works too.
- For **plan → implement → review**: the [Claude GitHub App](https://github.com/apps/claude) installed on the repository. The implementer opens its draft PR as the App, because GitHub does not start CI for PRs opened with the job token. Through the Launcher ([every harness but `claude-code`](harnesses.md#which-harness-runs-each-stage)) it needs no App: [a trusted job opens the pull request](plan-implement-review.md#the-implementer-through-the-launcher) and starts your `ci_workflow` run. [A GitHub App of your own](plan-implement-review.md#your-own-github-app-optional) is optional: skip it, or use it so CI starts on agent pushes with no approval.

## 2. Pick a tag

Use the newest tag from [Releases](https://github.com/mnaimfaizy/agent-kit/releases), for example `v1.0.0-beta.19`. Every file you copy and every `uses:` pin must be the **same exact tag** — see [Adopt](adopt.md).

> Do not use `v1.0.0-alpha.1` or `v1.0.0-alpha.2`: GitHub rejects their reusable workflows ("Invalid workflow file").

## 3. Copy the runtime files from the same tag

The reusable workflows run in _your_ checkout and load prompts, the read-confinement hook, and skills from it. These are the **Kit-owned paths**, listed in [`kit-owned-paths.txt`](../kit-owned-paths.txt) in every tag from `v1.0.0-alpha.11`. Copy them; the loop deletes each path, then copies it fresh, and leaves your own skills in `.agents/skills/` and `.claude/skills/` alone. The Portable skills land once, in `.agents/skills/`; if you use Claude Code, link each one from `.claude/skills/` as [Adopt](adopt.md#copy-kit-owned-paths-from-the-same-tag) shows (`agent-kit init` and `upgrade` do this for you):

```bash
TAG=v1.0.0-beta.19
rm -rf /tmp/agent-kit
git clone --depth 1 --branch "$TAG" https://github.com/mnaimfaizy/agent-kit.git /tmp/agent-kit &&
grep -v -e '^#' -e '^$' -e '^format-' /tmp/agent-kit/kit-owned-paths.txt | while read -r src _ dest; do
  src="${src%/}"
  path="${dest%/}"
  path="${path:-$src}"
  rm -rf "./$path"
  mkdir -p "$(dirname "$path")"
  cp -R "/tmp/agent-kit/$src" "./$path" || { echo "copy of $path failed" >&2; exit 1; }
done
rm -rf /tmp/agent-kit
```

Tags up to `v1.0.0-alpha.10` have no `kit-owned-paths.txt`; for those, copy the paths [Adopt](adopt.md#copy-kit-owned-paths-from-the-same-tag) lists.

| Copied path                      | Needed by                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.agents/skills/*/`              | review (`code-review`), audit (`security-audit`); triage, response, `explainer`, `instruction-drift-audit`, `qa-plan`, `manual-qa`, `plain-prose`, `orchestrate` (alone, or as a Team Run with `--spec <n> --team`), `address-pr-review` and `resolve-merge-conflicts` by hand; the conflict resolution flow and the Factory run `resolve-merge-conflicts` too |
| `.github/agent-runtime/`         | plan, implement, review, audit, conflict resolution (hook that confines file reads to the workspace; the `pr` audit's `security-fix.mjs`, `security-push.mjs` and `implement-publish.mjs`)                                                                                                                                                                     |
| `.github/agent-pipeline/`        | plan, implement (prompts, draft-PR fallback)                                                                                                                                                                                                                                                                                                                   |
| `.github/security-audit/`        | audit (prompt, advisory publisher, status comment, email notifier)                                                                                                                                                                                                                                                                                             |
| `.github/agent-review-response/` | Review response (trusted script) and conflict resolution. Read from your default branch, so merge it there before the first round. The `pr` audit's verdict imports its `review-response.mjs`                                                                                                                                                                  |
| `.github/agent-factory/`         | the Factory (`factory: true` implement runs): the sweep bundle and the planner and builder prompts; the bundle also opens implement's fallback draft PR and its Launcher path's draft PR. Read from your default branch                                                                                                                                        |

For Plan, make sure `.github/agent-runtime/plan-comment.mjs` from the pinned tag is on your default branch before the first run. Both publishing routes use it.

Commit these files. Do **not** copy `.github/workflows/*-reusable.yml`; you reference those remotely.

## 4. Add secrets

Settings → Secrets and variables → Actions → **New repository secret**, or `gh secret set NAME`.

| Secret                                        | Used by                                                                | How to get it                                                                                                                                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE_CODE_OAUTH_TOKEN`                     | all flows but the deep scan                                            | Run `claude setup-token` locally and paste the token.                                                                                                                                                                                                                             |
| `ANTHROPIC_API_KEY`                           | all flows but the deep scan                                            | Instead of the token: an Anthropic API key. With both set, the token is used.                                                                                                                                                                                                     |
| `AGENT_KIT_APP_PRIVATE_KEY`                   | implement and review response, optional; conflict resolution, required | The private key of [your own GitHub App](plan-implement-review.md#your-own-github-app-optional), set with the variable `AGENT_KIT_APP_ID`.                                                                                                                                        |
| `AGENT_KIT_ADVISORIES_TOKEN`                  | audit                                                                  | Fine-grained PAT, this repository only, **Repository security advisories: Read and write**. Set an expiry you will track.                                                                                                                                                         |
| `AGENT_KIT_SECURITY_FIX_TOKEN`                | audit of a pull request                                                | Fine-grained PAT, this repository only, **Contents: Read and write**. The audit [pushes its fix](security-audit.md#delivering-the-patch) with it, and where the Fix pass is on, refuses a same-repository pull request without it.                                                |
| `AGENT_KIT_DEPENDABOT_ALERTS_TOKEN`           | audit, optional                                                        | Fine-grained PAT, this repository only, **Dependabot alerts: Read-only**. Lets `full` mode ground on open alerts; skipped when unset.                                                                                                                                             |
| `AGENT_KIT_NOTIFY_*`                          | audit, optional                                                        | SMTP settings for the optional email notice (counts only; the full report only if publishing fails). See [examples/security-audit-caller.yml](../examples/security-audit-caller.yml).                                                                                             |
| `AGENT_KIT_DEEP_SCAN_ANTHROPIC_API_KEY`       | deep scan, opt-in                                                      | An Anthropic API key, from a Console workspace with its own spend limit. Set this or the next one, not both. See [Deep scan in CI](security-audit.md#deep-scan-in-ci).                                                                                                            |
| `AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN` | deep scan, opt-in                                                      | Instead of the key: a subscription token from `claude setup-token`, an opt-in at your own risk ([the subscription path](security-audit.md#the-subscription-path-opt-in)).                                                                                                         |
| `AGENT_KIT_DEEP_SCAN_OPENAI_API_KEY`          | deep scan on Codex or opencode, opt-in                                 | An OpenAI API key, from a project with its own budget, when the Deep scan's harness is `codex` ([Codex CLI](security-audit.md#codex-cli)), or `opencode` on an `openai/` model. Otherwise leave it unset.                                                                         |
| `AGENT_KIT_DEEP_SCAN_GEMINI_API_KEY`          | deep scan on Gemini or opencode, opt-in                                | A Gemini API key, from a project with its own budget, when the Deep scan's harness is `gemini` or `antigravity` ([Gemini CLI](security-audit.md#gemini-cli), [Antigravity CLI](security-audit.md#antigravity-cli)), or `opencode` on a `google/` model. Otherwise leave it unset. |
| `AGENT_KIT_DEEP_SCAN_CURSOR_API_KEY`          | deep scan, never used                                                  | Leave unset: Cursor CLI is refused for the Deep scan.                                                                                                                                                                                                                             |

Each model secret is optional in the workflows: a run fails before the agent starts only when the chosen harness's credential is missing. The example Callers also pass `OPENAI_API_KEY`, `GEMINI_API_KEY` and `CURSOR_API_KEY` (the Deep scan Caller `AGENT_KIT_DEEP_SCAN_` names for each), so that changing harness later needs no Caller edit. A Stage reads only the key of the harness it runs on ([which harness runs each Stage](harnesses.md#which-harness-runs-each-stage)): the OpenAI key with `codex`, the Gemini key with `gemini` or `antigravity`, the Cursor key with `cursor` (its key sits in the sandbox: [Cursor CLI](harnesses.md#cursor-cli)), and with `opencode` the key of its model's provider (`anthropic/`, `openai/` or `google/`): leave the others unset ([ADR 0030](adr/0030-harness-facts-are-published-per-tag-as-data.md)).

The job token (`GITHUB_TOKEN`) is **not** passed as a secret; the reusable workflows use `github.token`, limited by your Caller's `permissions:`.

## 5. Add the Caller workflows

Copy the templates for the flows you want into `.github/workflows/`:

- [`examples/security-audit-caller.yml`](../examples/security-audit-caller.yml)
- [`examples/plan-implement-review-caller.yml`](../examples/plan-implement-review-caller.yml)
- [`examples/review-response-caller.yml`](../examples/review-response-caller.yml)
- [`examples/resolve-conflicts-caller.yml`](../examples/resolve-conflicts-caller.yml), which `init` does not write: [Resolve conflicts](resolve-conflicts.md#set-it-up)
- [`examples/deep-scan-caller.yml`](../examples/deep-scan-caller.yml), opt-in: it needs a Scan recipe and its own secret (step 4), and its scan is refused while its harness is below the `tried` [Support Level](harnesses.md#support-levels). See [Deep scan in CI](security-audit.md#deep-scan-in-ci).

Then edit:

1. **Pin:** every `uses: mnaimfaizy/agent-kit/...@<tag>` equals the tag from step 2.
2. **Allowlist:** replace `your-github-login` in `allowlist_actors` with the logins allowed to trigger runs (JSON array).
3. **Audit paths:** point `threat_model_path` and `findings_ledger_path` at your **Threat pack** (step 7).
4. **Implement:** set `verify_commands` (your lint/test/typecheck), and if needed `setup_commands` (toolchain install) and `extra_allowed_tools` (e.g. `Bash(npm test:*)`). `setup_commands` run twice, once for the agent and once in the verify job before `verify_commands`, so they should install what both need and be safe to repeat. On every harness but `claude-code` ([which](harnesses.md#which-harness-runs-each-stage)) the implementer runs [through the Launcher](plan-implement-review.md#the-implementer-through-the-launcher): `setup_commands` and `verify_commands` run [in the sandbox](plan-implement-review.md#the-sandbox-image-and-setup), shaped by `sandbox_image` and `setup_registries`, `extra_allowed_tools` does not apply, set `ci_workflow` so your CI starts on the pull request (or use [your own GitHub App](plan-implement-review.md#your-own-github-app-optional)), and turn on "Allow GitHub Actions to create and approve pull requests". The Caller's implement job grants `actions: write` and `packages: read` on every harness.
   - `setup_commands` run as one plain `bash` step, so actions such as `actions/setup-python` or `actions/setup-node` can't be used inside them. Through the Launcher the implementer and `verify_commands` run in the [sandbox](plan-implement-review.md#the-sandbox-image-and-setup), after `setup_commands` ran there: name the toolchain with `sandbox_image` (empty is the kit's image, with Node.js and Python 3) and the hosts setup may reach with `setup_registries` (empty is no network). Setup runs in a container of its own: the implementer and `verify_commands` get only the workspace, with the dependency folders setup left in it, and the absolute paths `setup_paths` names, so a system-wide install (`apt-get`, `npm install -g`, `pip install` without `--user`) does not reach them. A toolchain preset in [`examples/setup-presets/`](../examples/setup-presets/) is these values, which `init --preset` writes into the implement job; the copy is yours: [`python.sh`](../examples/setup-presets/python.sh), [`node.sh`](../examples/setup-presets/node.sh), [`mixed.sh`](../examples/setup-presets/mixed.sh) (Python and Node.js). The Python ones install with `pip install --user` and name `/root/.local/lib` in `setup_paths`; their console scripts do not cross, so call Python tools as modules: `python -m pytest`, not `pytest`. The sandbox has no Docker, so a service goes into your `sandbox_image` and starts in `setup_commands`.
   - Don't copy your CI test environment into `verify_commands` or `setup_commands`: a password variable such as `DATABASE_PASSWORD` set in the Caller, even to a throwaway test value, sets off secret scanners like GitGuardian on the PR that adds it. Export non-secret settings only and let the app's defaults cover the rest.
   - An `extra_allowed_tools` entry that runs repository code gives the agent the Claude GitHub App token. Before you add one, protect your default branch and your release tags with rulesets that the App cannot bypass: see [Repository hardening](repository-hardening.md).
   - Permission rules and hooks in a committed `.claude/settings.json` also apply to every agent in CI, on top of the reviewed grants. Keep developer conveniences in the uncommitted `.claude/settings.local.json`.
5. **Review response:** set `verify_commands` (the checks the agent runs before each fix commit) and, if needed, `setup_commands`, as for the implementer (through the Launcher the script runs in a setup container of its own, in `sandbox_image`, reaching `setup_registries` alone, and only the workspace and `setup_paths` reach the agent; on `claude-code-action` it runs on the runner; a preset pins no toolchain version, so name yours in the image); and `ci_workflow` if your CI should start on the commits a round pushes (ignored with [your own GitHub App](plan-implement-review.md#your-own-github-app-optional)). Auto mode needs two lines in the review Caller too: see [Review response](review-response.md#auto-mode).
6. **Permissions:** keep the `permissions:` blocks, including the review job's own (`actions: write` among them, for the Review response handoff, even if you never turn auto mode on). A Caller must grant at least what the reusable workflow requests — see [reference.md](reference.md).

Every input and secret is listed in the [workflow reference](reference.md).

## 6. Create trigger labels

These are the labels `agent-kit init` prints, for the flows you choose:

<!-- generated:trigger-labels -->

```bash
gh label create "agent:plan"           --color 1D76DB --description "Agent-kit: plan this issue"
gh label create "agent:implement"      --color 0E8A16 --description "Agent-kit: implement the Verified plan"
gh label create "agent:review"         --color 5319E7 --description "Agent-kit: review this PR"
gh label create "agent:address-review" --color FBCA04 --description "Agent-kit: answer the review on this PR"
```

<!-- /generated:trigger-labels -->

Each run removes its label when it finishes, so adding it again re-runs the stage. For [conflict resolution](resolve-conflicts.md), which `init` does not set up, create its label too (its run removes it when it starts):

```bash
gh label create "agent:resolve-conflicts" --color D93F0B --description "Agent-kit: resolve this PR's merge conflicts"
```

If you use Plan, set up the triage labels named in the [Plan workflow inputs](reference.md#plan). Use the defaults, pass your own label names, or pass empty inputs to disable the roles you do not use.

## 7. Prepare the security audit

Skip if you only use plan → implement → review.

1. **Threat pack.** Create the two files your Caller points at (defaults: `.security/threat-model.md`, `.security/findings-ledger.md`). Start from the skeletons in [`examples/threat-pack/`](../examples/threat-pack/) (`init` copies them for you). The threat model lists assets, trust boundaries, and attack paths; the ledger holds only fingerprints (concept id, status, dates) of known findings, never details. This repository's own [threat model](../security/threat-model.md) and [ledger](../security/findings-ledger.md) are working examples.
2. **Advisories on.** Private repositories: Settings → Code security → make sure security advisories are available. Delivery is a draft GitHub Security Advisory. The one exception is a failed publish with `notify_email` on, which emails the full report instead of losing it (see [security-audit.md](security-audit.md)).
3. **Hold the merge** (recommended). The example Caller audits every pull request, and the audit's check fails when the pull request introduced a finding. It also fails, whatever the change, when the login that opened, reopened or pushed to the pull request is not in `allowlist_actors`, so first list there every login that does. Then add a branch protection rule, or a ruleset, on your default branch that requires the status check `audit / Security audit`, so such a pull request cannot merge until a clean head: see [Holding the merge](security-audit.md#holding-the-merge).

## 8. Turn the flows on (Kill switch variables)

Callers read every Stage setting from repository variables named `AGENT_KIT_<STAGE>_<SETTING>`, with the Stage tokens `PLAN`, `IMPLEMENT`, `REVIEW`, `REVIEW_RESPONSE`, `RESOLVE`, `SECURITY_AUDIT` and `DEEP_SCAN` ([ADR 0009](adr/0009-stage-settings-resolve-in-the-caller.md), [ADR 0022](adr/0022-stage-settings-are-named-for-the-kit-not-the-harness.md)). Settings that configure Claude Code itself (`CLAUDE_CODE_VERSION`, the `CLAUDE_CODE_*` environment) keep their names.

**Upgrading from `v1.0.0-beta.13` or earlier.** These variables started with `CLAUDE_` before. The new example Callers read only the new names, with no fallback, so copying one turns its flow off until you set the new switch (`AGENT_KIT_AGENT_FLOW_ENABLED` for plan, implement and review), and every model and effort you set under an old name is ignored. Set each new variable to the old one's value, then delete the old one; `agent-kit doctor` names every one still set. A Caller you have not replaced keeps reading the old names against the new tag.

Each Stage's **Kill switch** variables keep it off until every condition in its row holds:

<!-- generated:stage-kill-switches -->

| Stage           | Runs when                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------- |
| deep scan       | `AGENT_KIT_DEEP_SCAN_ENABLED` is `true`                                                   |
| plan            | `AGENT_KIT_AGENT_FLOW_ENABLED` is `true` and `AGENT_KIT_PLAN_ENABLED` is not `false`      |
| implement       | `AGENT_KIT_AGENT_FLOW_ENABLED` is `true` and `AGENT_KIT_IMPLEMENT_ENABLED` is not `false` |
| review          | `AGENT_KIT_AGENT_FLOW_ENABLED` is `true` and `AGENT_KIT_REVIEW_ENABLED` is not `false`    |
| resolve         | `AGENT_KIT_RESOLVE_ENABLED` is `true`                                                     |
| Review response | `AGENT_KIT_REVIEW_RESPONSE_ENABLED` is `true`                                             |
| security audit  | `AGENT_KIT_SECURITY_AUDIT_ENABLED` is `true`                                              |

<!-- /generated:stage-kill-switches -->

```bash
gh variable set AGENT_KIT_AGENT_FLOW_ENABLED --body true
gh variable set AGENT_KIT_SECURITY_AUDIT_ENABLED --body true
gh variable set AGENT_KIT_REVIEW_RESPONSE_ENABLED --body true
```

The Agent flow's master switch is `AGENT_KIT_AGENT_FLOW_ENABLED`, and each of its Stages also has its own switch, as the table shows; Review response is not under the master switch. Unset counts as on; only `false` turns that Stage off (GitHub compares these values without regard to case, so `False` does too, and `TRUE` counts as `true` for a flow's switch). For example, to keep plan and review but have a person write the code:

```bash
gh variable set AGENT_KIT_IMPLEMENT_ENABLED --body false
```

`AGENT_KIT_REVIEW_RESPONSE_MODE` (optional) set to exactly `auto` lets a finished review start a Review response round on its own; unset, a person applies the label. See [Review response](review-response.md#manual-and-auto-mode).

Set a flow's switch to anything but `true` (or delete it) to stop it instantly without a commit.

**Harness, model and effort (optional).** Each Stage reads its own variable first, then the shared one, then the default in the last row. The harness is `claude-code`, `codex`, `gemini`, `antigravity`, `opencode`, `cursor` or `custom:<name>`; each Stage runs on [the harnesses wired for it](harnesses.md#which-harness-runs-each-stage) (a security Stage through the Launcher is refused while its pair is below [`tried`](harnesses.md#what-a-level-allows)), and any other value fails the run before the agent starts, naming why. A [Custom harness](harnesses.md#custom-harness) runs only through `agent-kit deep-scan` or `agent-kit stage`, not yet through a reusable workflow. A model left empty is filled in by the reusable workflow with the harness's default. With no effort set, `--effort` is left off and the model's own default applies. Change any of them at any time, with no commit needed:

<!-- generated:stage-harness-model-and-effort -->

| Stage           | Harness                             | Model                                                                                                                                                                                          | Effort                             |
| --------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| deep scan       | `AGENT_KIT_DEEP_SCAN_HARNESS`       | `AGENT_KIT_DEEP_SCAN_MODEL`                                                                                                                                                                    | `AGENT_KIT_DEEP_SCAN_EFFORT`       |
| plan            | `AGENT_KIT_PLAN_HARNESS`            | `AGENT_KIT_PLAN_MODEL`                                                                                                                                                                         | `AGENT_KIT_PLAN_EFFORT`            |
| implement       | `AGENT_KIT_IMPLEMENT_HARNESS`       | `AGENT_KIT_IMPLEMENT_MODEL`                                                                                                                                                                    | `AGENT_KIT_IMPLEMENT_EFFORT`       |
| review          | `AGENT_KIT_REVIEW_HARNESS`          | `AGENT_KIT_REVIEW_MODEL`                                                                                                                                                                       | `AGENT_KIT_REVIEW_EFFORT`          |
| resolve         | `AGENT_KIT_RESOLVE_HARNESS`         | `AGENT_KIT_RESOLVE_MODEL`                                                                                                                                                                      | `AGENT_KIT_RESOLVE_EFFORT`         |
| Review response | `AGENT_KIT_REVIEW_RESPONSE_HARNESS` | `AGENT_KIT_REVIEW_RESPONSE_MODEL`                                                                                                                                                              | `AGENT_KIT_REVIEW_RESPONSE_EFFORT` |
| security audit  | `AGENT_KIT_SECURITY_AUDIT_HARNESS`  | `AGENT_KIT_SECURITY_AUDIT_MODEL`                                                                                                                                                               | `AGENT_KIT_SECURITY_AUDIT_EFFORT`  |
| any Stage above | `AGENT_KIT_HARNESS`                 | `AGENT_KIT_MODEL`                                                                                                                                                                              | `AGENT_KIT_EFFORT`                 |
| neither set     | `claude-code`                       | the harness's default (`claude-code`: `claude-opus-5-5`; `codex`: `gpt-6.2-sol`; `gemini`: `auto`; `antigravity`: `gemini-3.1-pro`; `opencode`: `anthropic/claude-opus-5-5`; `cursor`: `auto`) | none                               |

<!-- /generated:stage-harness-model-and-effort -->

```bash
gh variable set AGENT_KIT_MODEL --body claude-opus-5-5
gh variable set AGENT_KIT_SECURITY_AUDIT_MODEL --body claude-fable-5-2
gh variable set AGENT_KIT_PLAN_EFFORT --body low
```

Effort is one of `low`, `medium`, `high`, `xhigh` or `max` on `claude-code` (the Deep scan, the security audit, the plan and the review on `codex` also take `ultra`, on `gemini` and `opencode` there is no effort setting, and on `antigravity` each model takes only some of them), and a model is a plain model id in the harness's own words (on `opencode`, `provider/model`). A model that is anything else, or a Stage's own effort that is, fails the run before the agent starts, and the error names the input. An effort inherited from `AGENT_KIT_EFFORT` that the Stage's harness does not accept is dropped instead, with a log line ([Effort](harnesses.md#effort)). Whether a model supports a given effort level is up to the harness; if it refuses, the workflow log says why. Delete a Stage's variable to fall back to the shared one, and delete that to fall back to the default.

Each harness and Stage pair has a **Support Level**, and the run summary names it: [Harnesses and Support Levels](harnesses.md).

## 9. First run

**Security audit:** Actions → your audit Caller → **Run workflow** (mode `full`). On success, the log shows only validated metadata (counts, severity); the full report is in Security → Advisories as a draft.

**Plan → implement → review:**

1. Open an issue describing a small change and add `agent:plan`. The planner publishes a **Verified plan** or posts questions. If it asks questions, update the issue description with the answers and run Plan again. See [Plan outcomes](plan-implement-review.md#plan-outcomes).
2. Read the plan. If you agree, add `agent:implement`. The implementer works only from the Verified plan and opens a **draft** PR (or comments the exact error and a compare link).
3. On the PR, add `agent:review`. The reviewer comments a three-axis review. It never pushes, approves, or merges.

**Review response:** after a review has left findings on a pull request, add `agent:address-review` to it. One round fixes, addresses or declines each finding, pushes the fixes, replies on every thread, resolves the ones its fixes touched, and posts a summary. It never merges or starts a review.

**Conflict resolution:** add `agent:resolve-conflicts` to a pull request that conflicts with its base. It pushes one merge commit, or asks you to choose: [Resolve conflicts](resolve-conflicts.md).

## Check the setup with doctor

From `v1.0.0-alpha.12`, the `@mnaimfaizy/agent-kit` CLI ([cli/](../cli/README.md)) checks all of the above for you. It is read-only: it runs git in your checkout without hooks or configured filter commands, never changes files or GitHub settings, and prints a POSIX-shell `gh` command for anything to fix. Run it from a clone of your repository, logged in to `gh` as an admin:

```bash
npx @mnaimfaizy/agent-kit doctor
```

It reads the tag from your Callers' `uses:` pins and fetches that tag from GitHub. Each check reports **fail**, **warn** or **skipped**; the run exits 1 on any fail, and `--strict` turns warnings into failures too. A check it had no permission to run (for example the Claude GitHub App on a personal account, whose installations GitHub does not show to a `gh` login) is reported as skipped, never as passed. The full list of checks is in [Adopt](adopt.md#check-an-adoption-with-doctor).

For a tag that ships `cli/harnesses.json`, `doctor` also lists the [harness](harnesses.md), model and effort each Stage would run with, and where each comes from, then checks them the way the run's preflight does: the harness's credential, the effort, the [Support Level](harnesses.md#support-levels), and whether `AGENT_KIT_MODEL` reaches a Stage on another harness. Run it after you change a harness, model or effort variable.

`doctor --ci` runs only the checks that need no GitHub login: the Kit-owned paths match the pinned tag, every `uses:` pin agrees, and the [Scan recipe](security-audit.md#scan-recipe), if you have one, is valid. On a Linux runner it also reads the runner's `runsc --version` (when installed) and warns when it is older than the [gVisor minimum](security-audit.md#sandbox-runtimes), which `--strict` turns into a failure. It is also what `doctor` falls back to when your `gh` login is not an admin. Add it as a check on pull requests that touch the kit, so a pin bump without a re-copy fails before it merges:

```yaml
name: agent-kit doctor
on:
  pull_request:
    paths:
      - ".github/workflows/**"
      - ".github/agent-runtime/**"
      - ".github/agent-pipeline/**"
      - ".github/security-audit/**"
      - ".agents/skills/**"
      - ".claude/skills/**"
permissions:
  contents: read
jobs:
  doctor:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
      - run: npx --yes @mnaimfaizy/agent-kit@1.0.0-beta.19 doctor --ci
```

Pin the CLI version as you pin actions, and bump it with the tag. A CLI checks any tag from `v1.0.0-alpha.11` up to its own release; a tag whose `kit-owned-paths.txt` starts with a `format-2:` line (the first release after `1.0.0-beta.19`) needs a CLI from that release or later, and an older one refuses it, quoting that line. Tags before `v1.0.0-alpha.11` have no `kit-owned-paths.txt`, and the CLI refuses them: follow that tag's own `docs/adopt.md` instead.

## The Factory (optional)

Once the flows above run, the opt-in Agentic Software Factory can drive them from your issue tracker: `agent-kit init --factory`, then `agent-kit factory setup`, then the [rollout phases](factory/rollout.md), from an installed Factory with the Kill switch off to an opt-in merge gate. Read [the Factory's setup](factory/setup.md) first. Nothing in this guide turns it on.

## Troubleshooting

| Symptom                                                                                       | Cause and fix                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run fails in 0s: "This run likely failed because of a workflow file issue"                    | The pinned tag's reusable workflow is invalid (`v1.0.0-alpha.1`/`alpha.2`), or your Caller YAML is. Pin `v1.0.0-alpha.3`+ and run `actionlint` on the Caller.                                                                                                                                                                      |
| "The nested job … is requesting '…', but is only allowed '…'"                                 | Your Caller's `permissions:` grant less than the reusable workflow needs. Copy the block from the example or [reference.md](reference.md).                                                                                                                                                                                         |
| Jobs show as skipped                                                                          | The Kill switch is on: the variable is unset or not exactly `true`. Or the label name doesn't match the Caller's `if:`.                                                                                                                                                                                                            |
| "Actor is not allowlisted."                                                                   | The login that added the label (or dispatched the run, or opened, reopened or pushed to an audited pull request) is not in `allowlist_actors`. Scheduled runs use the last actor to edit the schedule.                                                                                                                             |
| Audit: "No security fix token"                                                                | The Fix pass is on and the pull request's branch is in your repository. Set `AGENT_KIT_SECURITY_FIX_TOKEN` and pass it as `security_fix_token` ([Delivering the patch](security-audit.md#delivering-the-patch)).                                                                                                                   |
| Audit: "This head is not clean"                                                               | The pull request introduced a finding, or one the audit could not place. Read the draft advisory; a pushed fix or a suggestion may be waiting ([Holding the merge](security-audit.md#holding-the-merge)).                                                                                                                          |
| Audit: "Security fix not delivered: GitHub rejected the push"                                 | The branch moved, or the fix token expired, lacks **Contents: write**, or a ruleset refuses its push.                                                                                                                                                                                                                              |
| Audit: "advisories token missing" / "rejected by GitHub"                                      | `AGENT_KIT_ADVISORIES_TOKEN` unset, expired, or revoked. Rotate it.                                                                                                                                                                                                                                                                |
| Audit: "advisories token lacks Repository security advisories: write"                         | The PAT is live but not scoped for advisories. Give it **Repository security advisories: Read and write** on this repository.                                                                                                                                                                                                      |
| Audit: "Publish failed after 3 attempts"                                                      | The token lost access mid-run, or GitHub was down. With `notify_email` on, the full report was emailed; fix the token and re-run.                                                                                                                                                                                                  |
| Audit: "Dependabot alerts fetch failed" / "not set"                                           | Informational. Add `AGENT_KIT_DEPENDABOT_ALERTS_TOKEN` if you want alert grounding.                                                                                                                                                                                                                                                |
| Implement: "No current Verified plan found."                                                  | The plan comment must start with `planner_marker`, come from `trusted_plan_author` (default `github-actions[bot]`), and follow any trusted questions. If the planner asked questions, update the issue description and rerun Plan.                                                                                                 |
| Implement: "Invalid base"                                                                     | Set `base_branch` to a valid branch name and retry.                                                                                                                                                                                                                                                                                |
| Implement: "Remote branch absent" / "No work pushed"                                          | On the Claude Code action path, inspect the implementer log, commit and push the intended work, and retry. A permission denial does not by itself establish why the push was missing.                                                                                                                                              |
| Implement: "Remote lookup failed"                                                             | On the Claude Code action path, check repository access and authentication, and ensure both the implementer's branch and `base_branch` exist on the remote, then retry.                                                                                                                                                            |
| Implement: PR opened but CI didn't start                                                      | On `claude-code-action`, the PR came from the job-token fallback, not the Claude App: install the [Claude GitHub App](https://github.com/apps/claude). Through the Launcher, set `ci_workflow` or [your own GitHub App](plan-implement-review.md#your-own-github-app-optional), or approve the run from the pull request's checks. |
| Review on a fork PR does nothing                                                              | By design: fork PRs get no secrets. Do not switch the Caller to `pull_request_target`.                                                                                                                                                                                                                                             |
| "… settings must run the hook(s) from \$RUNNER_TEMP/read-confinement/ and end in \|\| exit 2" | The copied `.github/agent-runtime/` is older than the workflow pin. Re-copy it from the same tag (step 3).                                                                                                                                                                                                                         |
| "The staged read-confinement hook did not refuse an out-of-tree read."                        | The hook copied from your checkout cannot run. Re-copy `.github/agent-runtime/` from the tag, and check that no `.gitattributes` rule rewrites `*.mjs` files.                                                                                                                                                                      |
| Implement: "The staged Bash guard did not refuse a commit that reads a file."                 | The push guard copied from your checkout is older than the workflow pin. Re-copy `.github/agent-runtime/` from the same tag.                                                                                                                                                                                                       |
| Implement: "The staged write-confinement hook did not refuse a write inside .git."            | The write hook copied from your checkout is missing or cannot run. Re-copy `.github/agent-runtime/` from the same tag as the workflow pin.                                                                                                                                                                                         |
| Implement: "The checkout's git configuration has keys or hooks outside the allowlist …"       | Something before the agent (a setup step, a custom checkout) wrote a git config key or hook the allowlist in `check-git-config.mjs` does not expect. The log names it; remove it before the agent runs.                                                                                                                            |
| `test -f …` fails in "Validate caller-owned paths exist"                                      | A Threat pack path, the audit prompt, or the copied skill is missing. Re-check steps 3 and 7.                                                                                                                                                                                                                                      |

## Upgrading

Read the [CHANGELOG](../CHANGELOG.md) entries between your tag and the new one first; Major bumps require Caller changes.

**With the CLI** (from the CLI's `v1.0.0-beta.1`; your current pins must be `v1.0.0-alpha.11` or later), on a branch with no uncommitted changes in the Kit-owned paths:

```bash
npx @mnaimfaizy/agent-kit upgrade --tag <new-tag>
```

It does steps 1 to 3 below for you and changes only local files: it replaces each Kit-owned path whole from the new tag, deletes any path the new tag no longer lists, and rewrites the `@<tag>` of every Agent-kit `uses:` pin (nothing else in your workflows). It then prints the `examples/` diff between the two tags, for step 4, and runs the [`doctor --ci`](#check-the-setup-with-doctor) file and pin checks. It refuses, before changing anything, when the pins disagree, when the old tag has no `kit-owned-paths.txt`, or when a path it would replace has uncommitted changes (`--force` discards them). Ignored files inside those paths are deleted with them; the plan lists them. It asks before writing; `--yes` skips the question, and is required when there is no terminal. Review `git diff`, then commit.

**By hand:**

1. Re-run step 3 with the new tag. It replaces each Kit-owned path whole, so files the kit removed are gone too.
2. Delete any Kit-owned path the old tag's `kit-owned-paths.txt` lists and the new one does not. Compare destinations: for a line with `->`, the path after it; for any other line, the line itself. So `skills/x/ -> .agents/skills/x/` in the new tag still lists `.agents/skills/x/`. Moving from a `format-2:` tag (skills in `.claude/skills/`) to a `format-3:` one, delete each old `.claude/skills/<name>/` copy; if you use Claude Code, link `.claude/skills/<name>` to `../../.agents/skills/<name>` in its place.
3. Bump every `uses: …@<tag>` to the new tag in the same commit.
4. Diff your Callers against the new `examples/` for new or renamed inputs and secrets.

Dependabot can open step 3's pin bumps for stable tags; see [Adopt](adopt.md#dependabot-for-stable-workflow-pins). It does not re-copy files, so the [`doctor --ci` check](#check-the-setup-with-doctor) fails on its pull request until the Kit-owned paths match the new tag. The failure names the command to run on that branch, `npx @mnaimfaizy/agent-kit@<version> upgrade --tag <tag>`: with the pins already on the new tag, it re-copies the Kit-owned paths and leaves the pins alone. Add `--from <previous-tag>` so it also deletes paths only the previous tag listed and prints the `examples/` diff; without it, upgrade cannot tell which tag the files came from.
