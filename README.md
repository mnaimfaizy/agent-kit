<div align="center">
  <h1><img src="docs/assets/symloy.svg" width="212" height="220" alt="Symloy"></h1>
  <p>The orchestrated software factory</p>
</div>

<p align="center">
  <a href="https://github.com/mnaimfaizy/agent-kit/actions/workflows/ci.yml"><img src="https://github.com/mnaimfaizy/agent-kit/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/mnaimfaizy/agent-kit/actions/workflows/links.yml"><img src="https://github.com/mnaimfaizy/agent-kit/actions/workflows/links.yml/badge.svg" alt="External links"></a>
  <a href="https://github.com/mnaimfaizy/agent-kit/commits/main"><img src="https://img.shields.io/github/last-commit/mnaimfaizy/agent-kit" alt="Last commit"></a>
  <br>
  <a href="https://github.com/mnaimfaizy/agent-kit/releases"><img src="https://img.shields.io/github/v/release/mnaimfaizy/agent-kit?include_prereleases&sort=semver&label=release" alt="Release"></a>
  <a href="https://www.npmjs.com/package/@mnaimfaizy/agent-kit"><img src="https://img.shields.io/npm/v/%40mnaimfaizy%2Fagent-kit?label=npm%20cli" alt="npm"></a>
  <a href="cli/package.json"><img src="https://img.shields.io/node/v/%40mnaimfaizy%2Fagent-kit?label=node" alt="Node.js"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <br>
  <a href="https://www.conventionalcommits.org/"><img src="https://img.shields.io/badge/Conventional%20Commits-1.0.0-fe5196?logo=conventionalcommits&logoColor=white" alt="Conventional Commits"></a>
  <a href="https://docs.anthropic.com/en/docs/claude-code"><img src="https://img.shields.io/badge/runs-Claude%20Code-d97757" alt="Runs Claude Code"></a>
</p>

Symloy coordinates coding agents and GitHub Actions in your repository. You can start with a single pull request review or automate the path from an issue to a tested pull request. You decide which steps need human approval.

## Why Symloy?

**Symloy** (pronounced **SIM-loy**) combines **sym** from _symphony_ and **loy** from _alloy_.

A symphony gives each section its cue. That’s how Symloy coordinates the work, from planning an issue to reviewing the resulting pull request. An alloy combines elements to give a material new properties. In Symloy, agents bring their skills, your tests check the result, and your team sets the rules for what can merge.

The woven logo draws on the [Jacquard loom](https://www.cooperhewitt.org/2018/08/04/a-permutation-unfolding-2/), which used punched cards to control how threads crossed. In Symloy, your workflows define how agents, checks and human approvals fit together.

## How it works

Your repository (the **Consumer**) adopts Symloy by pinning reusable workflows and copying agent skills from the same release tag. You keep everything product-specific in your repository.

Symloy ships four **First-class flows**:

| Flow                          | What it does                                                                                                                                                                                                                                                                                                                            | Trigger (in your Caller)                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Security audit**            | Threat-led Medium+ audit of the whole repo (`full`) or a PR diff (`pr`). Finding text goes only to a private draft security advisory; on a PR, where the Fix pass is on, it can write a patch for what the PR introduced and push it to a same-repository pull request (or post it as suggestions), and the audit can run on each push. | Each pull request push (`pr`), manual dispatch, or a schedule you add (`full`) |
| **Plan → implement → review** | Plans an issue, implements the Verified plan as a draft PR, reviews PRs on three axes (Standards, Spec, Correctness). Nothing auto-merges outside the Factory's opt-in merge gate.                                                                                                                                                      | `agent:plan` / `agent:implement` issue labels, `agent:review` PR label         |
| **Review response**           | Answers a PR's code review: fixes, addresses or declines each unresolved review thread, one commit per fix, pushed and replied to by a job the agent cannot reach. Never merges or starts a review.                                                                                                                                     | `agent:address-review` PR label; or, in auto mode, a finished review           |
| **Conflict resolution**       | Resolves a conflicted PR's merge and pushes one merge commit, or asks you to choose. Never rebases or force-pushes.                                                                                                                                                                                                                     | `agent:resolve-conflicts` PR label                                             |

The opt-in **Agentic Software Factory** turns a ready issue into a planned, built, reviewed and checked pull request by a sweep over your tracker, with a human at the Guarded paths and an opt-in merge gate: start at [docs/factory/rollout.md](docs/factory/rollout.md).

Every flow is gated by a **Kill switch**, an **Allowlist**, and a consumed **Trigger label**, and treats issue/PR text as untrusted data. See [docs/security-model.md](docs/security-model.md).

> **Status:** pre-release (`1.0.0-beta`). `v1.0.0-alpha.1` and `v1.0.0-alpha.2` are **broken** (GitHub rejects their workflow files); use `v1.0.0-alpha.3` or later.

## Quickstart

Symloy was previously called Agent-kit. The GitHub repository and npm package still use `agent-kit`. Keep the workflow paths, CLI commands and `AGENT_KIT_` variable names as shown.

Full walkthrough, including prerequisites: **[docs/getting-started.md](docs/getting-started.md)**.

**With the CLI** (Node.js 22 or later and `git`), from a clean checkout of your repository:

```bash
npx @mnaimfaizy/agent-kit init --tag v1.0.0-beta.21
```

It copies the Kit-owned paths, writes the Caller workflows and a Threat pack skeleton, and prints the secrets, labels and Kill switch steps as `gh` commands for you to run. It writes only local files and commits nothing. See [The CLI](#the-cli).

**By hand**, the short version:

1. **Pick a tag.** Use the latest from [Releases](https://github.com/mnaimfaizy/agent-kit/releases), e.g. `v1.0.0-beta.21`.
2. **Copy the Kit-owned paths from that same tag** into your repository. The loop reads [`kit-owned-paths.txt`](kit-owned-paths.txt) from the tag, deletes each path, then copies it fresh, so files the kit removes don't linger after an upgrade. Your own skills in `.agents/skills/` and `.claude/skills/` are left alone. The Portable skills land once, in `.agents/skills/`, which Codex, Cursor, Gemini CLI, OpenCode and Antigravity read; for Claude Code, link each one from `.claude/skills/` (`ln -s ../../.agents/skills/<name> .claude/skills/<name>`, [Adopt](docs/adopt.md#copy-kit-owned-paths-from-the-same-tag)).

   ```bash
   TAG=v1.0.0-beta.21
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

   Tags up to `v1.0.0-alpha.10` have no `kit-owned-paths.txt`; for those, copy the paths [Adopt](docs/adopt.md#copy-kit-owned-paths-from-the-same-tag) lists.

3. **Add secrets:** `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`, plus `AGENT_KIT_ADVISORIES_TOKEN` for the audit and `AGENT_KIT_SECURITY_FIX_TOKEN` for it to push a fix to a pull request.
4. **Copy a Caller** from [`examples/`](examples) into `.github/workflows/`, set your login in `allowlist_actors`, and keep the `@<tag>` pin equal to step 1.
5. **Turn it on:** set the repository variable `AGENT_KIT_AGENT_FLOW_ENABLED`, `AGENT_KIT_SECURITY_AUDIT_ENABLED` and/or `AGENT_KIT_REVIEW_RESPONSE_ENABLED` to `true`.

## The CLI

[`@mnaimfaizy/agent-kit`](https://www.npmjs.com/package/@mnaimfaizy/agent-kit) adopts, checks and upgrades the kit in a Consumer, launches a Deep scan and runs CI Stages. The package holds only code: kit files are always read from the git tag your `uses:` pins name. Its version matches the Release line.

| Command                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init --tag <tag>`           | First adoption: copies the Kit-owned paths, writes the Callers and the Threat pack skeleton, prints the GitHub-side steps as `gh` commands.                                                                                                                                                                                                                                                                                                               |
| `doctor`                     | Read-only check of Kit-owned paths, pins, secrets, variables, labels, the GitHub Apps, `ci_workflow`, rulesets, the Review response mode, and each Stage's harness, credential, effort, model and Support Level. `--ci` checks only paths, pins, the Scan recipe, Docker in `setup_commands`, the gVisor version and the Factory files, for a PR check.                                                                                                   |
| `upgrade --tag <tag>`        | Replaces each Kit-owned path from the new tag and rewrites the `@<tag>` of every Symloy pin, then prints the `examples/` diff to apply by hand.                                                                                                                                                                                                                                                                                                           |
| `deep-scan`                  | The Deep scan launcher: a bounded Deep scan of the default branch, from its Scan recipe, in a sandbox on an accepted runtime, with a private report. `--verify --ref` is a Verification run.                                                                                                                                                                                                                                                              |
| `stage`                      | Runs one CI Stage through the Launcher, as the reusable workflows do: `stage audit`, the static security audit, `stage plan`, the plan of an issue, `stage review`, the pull request review, or `stage implement`, the implementer (`build`, the factory-mode Chief of Staff, is the Orchestrate engine's own and is not run from a shell), in the same sandbox behind the model proxy, writing the Stage result and the raw transcript to private files. |
| `init --factory`             | Adopts the Agentic Software Factory: writes the Factory blueprint (the Callers, the factory config, the risk rules, `CODEOWNERS` lines, a ruleset JSON, the starter Threat pack in `security/`) and the Kit-owned bundle, local files only. `--engine orchestrate` writes it for the Orchestrate engine. See [the Factory](docs/factory/rollout.md).                                                                                                      |
| `factory setup`              | The GitHub side of adopting the Factory, after `init --factory`: labels, the pinned and locked control issue, the App and its key, an optional Run Record sink (a private repository), and the ruleset. Asks before each write; never turns the Kill switch on.                                                                                                                                                                                           |
| `factory sweep`              | One sweep of the repository's factory issues, the same sweep the `factory-dispatcher` workflow runs. `--dry-run` writes nothing.                                                                                                                                                                                                                                                                                                                          |
| `factory report`             | How the Factory is doing, from the tracker alone: counts, cycle times, tokens and the Rollout phase. Reads only; `--json` and `--gate` add the stable JSON and the merge gate's shadow-to-on bar.                                                                                                                                                                                                                                                         |
| `factory dashboard`          | A read-only page on 127.0.0.1 for one repository, from the tracker alone and a read-only token: what the Factory is running now, the open specs with their sub-issues counted by state, today against the Daily cap, recent pauses, refusals and escalations, and the report's analytics. Posts nothing; `--once` writes one HTML file.                                                                                                                   |
| `factory stop`               | Stops the Factory at once: cancels its running workflow runs, and asks a local Orchestrate engine to drain.                                                                                                                                                                                                                                                                                                                                               |
| `factory run`                | The Orchestrate engine (preview): the same sweep in a loop on your own machine, with its own harnesses and keys. `--once`, `--drain`, `--poll` and `--upload-raw`. See [the engine](docs/factory/engine.md).                                                                                                                                                                                                                                              |     |
| `commit`                     | For Symloy maintainers: validate staged paths and the message, then commit with hooks. Consumers can adapt the [commit pipeline pattern](docs/patterns/commit-pipeline.md).                                                                                                                                                                                                                                                                               |
| `pr open`                    | Push the checked-out branch and open its pull request, or update the open one, with your `gh` login. Refuses a stale merge base, a body without the one section shape and its `**Reversible:**` line, and a label `.github/agent-kit/pull-request.yml` does not list ([example](examples/agent-kit/pull-request.yml)).                                                                                                                                    |
| `harness test custom:<name>` | Run the live probe suite on your own Custom harness file, the first half of a Proving run.                                                                                                                                                                                                                                                                                                                                                                |

Run each with `npx @mnaimfaizy/agent-kit <command>`. `init` and `upgrade` ask before writing, change only local files and commit nothing. Details: [cli/README.md](cli/README.md), [checking a setup with `doctor`](docs/getting-started.md#check-the-setup-with-doctor) and [upgrading](docs/getting-started.md#upgrading).

## What ships

| Path                                 | Purpose                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.github/workflows/*-reusable.yml`   | Reusable job bodies. Consumers reference these with `uses:`; never copy them.                                                                                                                                                                                                                                                                                                  |
| `.github/agent-runtime/`             | The trusted scripts that publish each Stage's result. Copy.                                                                                                                                                                                                                                                                                                                    |
| `.github/agent-pipeline/`            | Planner prompt. Copy.                                                                                                                                                                                                                                                                                                                                                          |
| `.github/security-audit/`            | Audit prompt, advisory publisher, PR status comment, optional email notifier. Copy.                                                                                                                                                                                                                                                                                            |
| `.github/agent-review-response/`     | Trusted script of the Review response flow: builds the Work list and brief, validates and pushes the round's commits, replies and resolves. Copy.                                                                                                                                                                                                                              |
| `.github/agent-factory/`             | The Factory's sweep, bundled in one file the `factory-dispatcher` workflow runs: claims queued issues and starts their Stages. The implementer's `draft-pr` job runs the same file. Copy.                                                                                                                                                                                      |
| `.agents/skills/`                    | **Portable skills**: `code-review`, `security-audit`, `security-finding-triage`, `security-response`, `explainer`, `instruction-drift-audit`, `comment-audit`, `qa-plan`, `manual-qa`, `plain-prose`, `orchestrate`, `address-pr-review`, `resolve-merge-conflicts`. Each is copied from its source in the tag's `skills/<name>/`; Claude Code reads them through links. Copy. |
| `kit-owned-paths.txt`                | The list of paths above that you copy from a tag and replace whole on upgrade.                                                                                                                                                                                                                                                                                                 |
| `examples/`                          | Caller templates, setup presets, Threat pack skeletons, QA config and Hazard pack templates, an `orchestrate` config, and Pattern guide skeletons to copy and edit.                                                                                                                                                                                                            |
| `cli/`                               | Source of the `@mnaimfaizy/agent-kit` npm CLI. Run with `npx`; never copy.                                                                                                                                                                                                                                                                                                     |
| `.github/workflows-archive/copilot/` | Inert **Copilot archive** — an alternative runner, never live alongside Claude.                                                                                                                                                                                                                                                                                                |

Not vendored: Consumer Threat pack (threat model + findings ledger), product playbooks, Companion skills (`implement`, `tdd`, `wayfinder`, …), subagent definitions. A [Pattern guide](#pattern-guides) skeleton holds a subagent definition, but only as an example you copy and edit; the kit never installs or upgrades it ([ADR 0012](docs/adr/0012-pattern-guides-are-docs-a-consumer-adapts.md)).

## Pattern guides

Guides to agent workflows you set up in your own repository: what goes wrong without the workflow, its parts, each rule and the failure it prevents, and how to adopt it. Each one comes with a skeleton under [`examples/patterns/`](examples/patterns) (a `SKILL.md`, a runner stub or decision core, and an agent body where the workflow has an agent; where every step is a Companion skill, only the templates passed between the steps) with placeholders where your repository's names go. They are documentation, not Kit-owned paths: `init` does not copy them and `upgrade` never overwrites your copy.

| Guide                                                                 | For                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [Commit pipeline](docs/patterns/commit-pipeline.md)                   | An agent commits only through a runner that always runs the hooks, refuses secret-looking paths, and labels each failure        |
| [Pull request pipeline](docs/patterns/pr-pipeline.md)                 | A drafter proves it read the branch, the body states merge risk, labels come from one allowlist, no unrequested reviewers       |
| [Tiered quality gates](docs/patterns/tiered-quality-gates.md)         | Checking depth chosen per change: mechanical, standard or full, one-shot specialists, and a retry cap that records an incident  |
| [Merge train](docs/patterns/merge-train.md)                           | A batch merges one at a time, each up to date and green on the exact head that lands, with no admin bypass; auto-merge optional |
| [Sub-agent sync](docs/patterns/sub-agent-sync.md)                     | Each sub-agent written once, every harness's copy generated with its own frontmatter and pinned model, drift failing a check    |
| [External skills registry](docs/patterns/external-skills-registry.md) | Others' skills installed at project scope and committed, a lock file and one approval list held in step by a check              |
| [Instruction layout](docs/patterns/instruction-layout.md)             | One always-on file, thin harness adapters, one skill tree, choosers not procedures, references opened on a trigger              |
| [Planning chain](docs/patterns/planning-chain.md)                     | Grill, PRD, vertical slices with tier, AFK/HITL and blocking edges; a slice closes only clean, the PRD gated once               |

## Use one skill without adopting the kit

Each Portable skill can be installed on its own, pinned to a release tag, with the `npx skills` CLI: `npx skills add mnaimfaizy/agent-kit#<tag> --skill <name>`. Which skills work from your own skills directory and which need a repository, and the exact command for each: **[Install individual skills](docs/install-skills.md)**. If you adopt the kit, skip it: adoption already copies every skill.

## Companion library

For procedure skills such as `implement`, `tdd`, and `wayfinder`, adopt **[Matt Pocock's skills](https://github.com/mattpocock/skills)** separately — copy from that repo or use its Claude plugin. That library is not on the Symloy Release line; this README does not pin a version for it.

## Documentation

| Doc                                                        | For                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Getting started](docs/getting-started.md)                 | Step-by-step first adoption, secrets, variables, labels, troubleshooting                 |
| [Adopt](docs/adopt.md)                                     | Split contract: tag-pinned `uses:` + same-tag file copy; upgrades; Dependabot            |
| [Install individual skills](docs/install-skills.md)        | One Portable skill at a time with `npx skills`, without adopting the kit                 |
| [Security audit](docs/security-audit.md)                   | `full` / `pr` / `deep` modes, private delivery, Threat pack, Scan recipe                 |
| [Harnesses and Support Levels](docs/harnesses.md)          | Which harness runs a Stage, its Support Level, Proving runs, effort, `harnesses.json`    |
| [Plan → implement → review](docs/plan-implement-review.md) | Labels, Verified plan, implementer and reviewer contracts                                |
| [Review response](docs/review-response.md)                 | `address-pr-review` run by you or in CI; manual and auto mode, refusals, resolution rule |
| [CI recovery design](docs/design/ci-recovery.md)           | Proposed monitoring, repair approvals and Factory rollout                                |
| [Resolve merge conflicts](docs/resolve-merge-conflicts.md) | `resolve-merge-conflicts`: merge the base into a branch, or ask when it can't choose     |
| [Resolve conflicts on a PR](docs/resolve-conflicts.md)     | `agent:resolve-conflicts`: a pull request's conflicts resolved in CI, or a question      |
| [Weekly comment audit](docs/comment-audit.md)              | Issues for the comments your rules flag, one per folder, with no agent                   |
| [QA](docs/qa.md)                                           | `qa-plan` → `manual-qa` handoff, `qa.config.yml`, host rule, QA Accounts, Hazard packs   |
| [Orchestrate](docs/orchestrate.md)                         | Run issues or a spec through other sessions, alone or as a Team Run; Run Records, boards |
| [Workflow reference](docs/reference.md)                    | Every input, secret, and required permission (generated)                                 |
| [Security model](docs/security-model.md)                   | Public-log rule, trust boundaries, runner controls                                       |
| [Repository hardening](docs/repository-hardening.md)       | Rulesets for the default branch, release branches and release tags                       |
| [CLI](cli/README.md)                                       | `init`, `doctor` and `upgrade` in full                                                   |
| [Releases](docs/releases.md)                               | Whole-kit SemVer, pre-release stages, changelog policy                                   |
| [Cutting releases](docs/cutting-releases.md)               | Maintainers: how to tag a release                                                        |
| [Copilot restore](docs/copilot-restore.md)                 | Swapping the runner to the inert Copilot archive                                         |
| [Issuebridge](docs/issuebridge.md)                         | Reference Consumer target state + stand-up checklist                                     |
| [Pattern guides](#pattern-guides)                          | Commit and PR pipelines, quality gates, a merge train, agent sync, a skills registry     |
| [Decision records](docs/adr/)                              | Why the CLI ships on npm, skills install with `npx skills`, and QA is two skills         |
| [GLOSSARY.md](GLOSSARY.md)                                 | Glossary of the terms used across these docs                                             |
| [CHANGELOG.md](CHANGELOG.md)                               | Release history                                                                          |

Distribution is tags only, including skill installs: no Marketplace listing, no binaries, and no skills zip.

## Contributing

Local setup, checks, dogfood flows, and release steps: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Security

Report kit vulnerabilities privately through GitHub Security Advisories. Do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
