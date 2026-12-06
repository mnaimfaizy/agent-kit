---
status: accepted
---

# Portable skills live in `skills/` and Maintainer skills live in `.agents/skills/`

Portable skills' source moves from `.claude/skills/<name>/` to a root `skills/<name>/` directory, and Maintainer skills live as real directories under `.agents/skills/<name>/` marked with `metadata.internal: true`. In this repository, `.agents/skills/<name>` symlinks to `../../skills/<name>` for every Portable skill, and `.claude/skills` is a single directory symlink to `../.agents/skills`.

Previously, every folder under `.claude/skills/` was treated as a shipped Portable skill by `skills-list-contract.test.py`, `kit-owned-paths.txt`, and `scripts/release-snapshot-manifest.txt`. That left Agent-kit with nowhere to keep skills it uses only on its own repository (such as its PR and commit pipelines) without shipping them to Consumers, and it coupled the kit's source layout to a single harness's directory.

- **Source vs. Consumer destination.** `skills/<name>/` is the source tree in Agent-kit. `kit-owned-paths.txt` maps each `skills/<name>/` source to the Consumer's `.claude/skills/<name>/` destination (`skills/<name>/ -> .claude/skills/<name>/`), so Consumer installs stay unchanged in this step. Because older versions of the `agent-kit` CLI only allow `.claude/skills/<name>/` in `ALLOWED_SHAPE`, this layout ships as a Major release. The manifest's first entry is a `format-2:` line: an older CLI refuses it and quotes it, so its own error tells the user to update the CLI first, and a CLI refuses a format newer than it reads the same way. Moving Consumer destinations to `.agents/skills/` is a separate follow-up.
- **Amends [ADR 0002](0002-offer-portable-skills-to-skill-installers-via-npx-skills.md) and the Portable skill glossary definition.** `npx skills add` scans both `skills/` and `.agents/skills/`. Marking Maintainer skills with `metadata.internal: true` hides them from Skill installers by default; a contract test verifies that `npx skills` lists only the folders in `skills/` (catching both leaked Maintainer skills and duplicate listings through the `.agents/skills/` symlinks).
- **Harness discovery.** Five of the six supported harnesses (Codex, Cursor, Gemini, OpenCode, Antigravity) already read `.agents/skills/`. Only Claude Code does not, so `.claude/skills` -> `../.agents/skills` covers it with one symlink and `.agents/skills.json` points at `.agents/skills`. No other harness mirrors are added.
- **Workflows and git object reads.** Reusable workflow defaults remain `.claude/skills/...` for Consumers. Because `git cat-file blob` returns a symlink's target rather than its content, and the review and audit restore step skips any path that resolves through a symlink, this repository's own dogfood callers and Factory Callers point directly at `skills/...`, guarded by a contract test. The review-response workflow gains a `skill_path` input for it, and the review and audit restore step restores each `skills/<name>` that a link in the base's `.agents/skills/` points at. It leaves the rest of a Consumer's own `skills/` folder alone.

## Considered Options

- **Keep Portable skills in `.claude/skills/` and add an allowlist for Maintainer skills.** Rejected. Keeps shipped source coupled to one harness folder and forces every contract test to distinguish shipped from repo-only skills inside the same directory.
- **Install Portable skills into `.agents/skills/` as real copies via `agent-kit upgrade` instead of symlinks.** Rejected. Every edit to a Portable skill would require a sync step and drift check; `init`/`upgrade` contract tests already exercise the Consumer copy path.
- **Mirror into `.codex/`, `.cursor/`, `.gemini/`, and `.antigravity/`.** Rejected. All five harnesses already discover `.agents/skills/` natively.

## Consequences

- `kit-owned-paths.txt`, `cli/src/kit-owned-paths.mjs`, `scripts/release-snapshot-manifest.txt`, and the skills-list/upgrade/doctor contract tests must support a source-to-destination mapping for Kit-owned paths.
- Contract tests enforce that every entry in `.agents/skills/` is either a symlink into `skills/` (Portable skill) or a real directory with `metadata.internal: true` (Maintainer skill), with no name in both, and that no workflow in this repository reads a skill through a symlink.
- Moving Portable skills out of `.claude/skills/` is a breaking change for older CLI versions and goes out as a Major release.
