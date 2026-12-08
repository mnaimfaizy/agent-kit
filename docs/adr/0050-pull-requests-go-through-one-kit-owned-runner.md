---
status: accepted
---

# Pull requests go through one Kit-owned runner

Every automated and agent-assisted pull request path in Agent-kit — the Factory's `build-pr`, the Orchestrate engine's build Stage, the non-Factory `open-draft-pr` path, Orchestrate's `routes.pull_request`, and standalone sessions — opens and updates pull requests through a single Kit-owned Node runner (`cli/src/pull-request/`), exposed as `sweep.mjs open-pr` for workflows and the Factory and as `agent-kit pr open` for local sessions.

This amends [ADR 0012](0012-pattern-guides-are-docs-a-consumer-adapts.md) for the pull request pipeline pattern. ADR 0012 kept pattern pipelines as documentation plus skeletons a Consumer copies and edits. In practice, pull requests in Agent-kit itself were opened four different ways (Orchestrate, standalone sessions, `open-draft-pr.sh`, and `build-pr`), none of which enforced the shipped pattern's checks: a merge-base proof from the real branch diff, a required `**Reversible:**` line, an allowlist of labels, and no unrequested reviewers.

- **One implementation, two entry points.** The runner lives in `cli/src/pull-request/` and is bundled into `.github/agent-factory/sweep.mjs` like the rest of the Factory. Workflows and the Factory call `sweep.mjs open-pr` with the App token; Orchestrate and standalone sessions call `agent-kit pr open` with the user's `gh` login. The Orchestrate engine, which is the CLI itself, calls the runner's function from its host.
- **One body shape.** Every pull request uses the same sections in order: `## Why`, `## Summary` (human-readable "show me" overview), `## Changes`, `## Issues` (`Closes #<n>` lines), `## Decisions` (optional: Orchestrate rulings and human answers, or Factory rulings), `## Test plan`, and `## Merge risk` ending with `**Reversible:** yes|no — <reason>`. The runner refuses any body that omits required sections, breaks order, or lacks a valid `**Reversible:**` line.
- **Per-repository configuration.** Allowed labels and irreversible-change criteria live in `.github/agent-kit/pull-request.yml` (`labels:` and `irreversible:`). When the file is absent, the runner fails closed on labels (allowing none) while still enforcing the body shape and `**Reversible:**` line.
- **No per-harness drafter agent.** Because the runner itself enforces the merge-base proof, body structure, `**Reversible:**` line, and label allowlist, drafting instructions live directly inside the Maintainer skill rather than in harness-specific subagent files (`.claude/agents/`, etc.).
- **Pattern guide stays for custom setups.** `docs/patterns/pr-pipeline.md` and `examples/patterns/pr-pipeline/` remain available for Consumers who want a standalone shell runner and custom drafter outside the kit.

## Paths not yet on the runner

Some writers still open their pull request themselves, and a later change may move them:

- The implementer's Launcher path outside the Factory: the `draft-pr` job runs `.github/agent-runtime/implement-publish.mjs open-pr`, with that script's own body.
- The `claude-code-action` implementer, which opens its own draft with the GitHub MCP tool. `open-draft-pr.sh`, the fallback when it opens none, is on the runner.
- This repository's release preparation (`scripts/release.py --open-pr`) and its monthly Harness image refresh workflow.

## Considered Options

- **Adopt the shell `pr-runner.sh` skeleton only in this repository and leave Factory/workflows on their own PR builders.** Rejected. Leaves four diverging PR formats and keeps the Factory and reusable workflows outside the merge-base, reversibility, and label checks.
- **Keep a separate read-only `pr-drafter` subagent file.** Rejected. Each harness uses a different agent-file format, and the safety guarantees live in the runner rather than the drafter prompt.

## Consequences

- Factory and workflow pull requests in Consumer repositories adopt the shared runner and unified body shape; this is a Consumer-visible change and requires a `CHANGELOG.md` entry.
- `open-draft-pr.sh` and `build-pr` become thin callers of the shared runner instead of assembling bespoke PR bodies. `open-draft-pr.sh` therefore needs `.github/agent-factory/` from the same tag, and its job a checkout with history.
- The kit's own automation never judges a diff, so its pull requests say `**Reversible:** no — not assessed`.
- Agent-kit's own `.github/pull_request_template.md`, `orchestrate.config.yml`, and `CONTRIBUTING.md` align to the same body shape and runner.
