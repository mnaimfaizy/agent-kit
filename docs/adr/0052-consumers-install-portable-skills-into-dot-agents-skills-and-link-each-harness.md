---
status: accepted
---

# Consumers install Portable skills into `.agents/skills/` and link each other Harness to it

A Consumer's Portable skills now live in one canonical place, `.agents/skills/<name>/`, which Codex, Cursor, Gemini CLI, OpenCode and Antigravity read on their own. A Harness with its own skill folder gets one link per skill into that place, never a copy. Today that means only Claude Code, whose `.claude/skills/` is the only folder it reads. Agent-kit's skills are Harness-independent, so no Consumer should be tied to Claude Code's folder. There are few Consumers today, so now is the cheapest time to make the break. This amends [ADR 0049](0049-portable-skills-live-in-skills-and-maintainer-skills-in-dot-agents-skills.md), which kept the Consumer destination at `.claude/skills/`, and keeps [ADR 0002](0002-offer-portable-skills-to-skill-installers-via-npx-skills.md)'s rule that Consumers do not install through `npx skills`.

- **Agent-kit stays the installer.** `agent-kit init` and `upgrade` copy each Portable skill from the tag into `.agents/skills/<name>/` as a Kit-owned path. This is the folder layout `npx skills` uses, but the skills stay pinned to the same tag as the Consumer's workflows.
- **The Consumer picks the Harnesses.** `init --skills-for <harness,...>` starts with the CI Harness and any Harness found in the repository already selected. `upgrade --skills-for` changes the choice. Picking a Harness that reads `.agents/skills/` adds nothing.
- **The folders on disk record the choice.** No settings file records it. A Consumer whose `.claude/skills/` holds Agent-kit's links has picked Claude Code, the same way the Callers' pins are the record of which tag the Consumer is on.
- **One relative link per skill, committed.** For Claude Code, each skill gets `.claude/skills/<name>` -> `../../.agents/skills/<name>`. Each link is a Kit-owned path. The Consumer's own skills in `.claude/skills/` are never touched. On a Windows machine that cannot create symlinks, `init` and `upgrade` refuse and say how to enable them. `doctor` accepts only that exact link. It flags any other target (an absolute junction from `npx skills`, say), a copy where the link should be, a link checked out as a plain file, and a link whose target is missing.
- **Runtime readers switch with no fallback.** The reusable workflows' skill path defaults, the Factory's trusted skill reads and the Deep scan all read `.agents/skills/...`. `upgrade` across this change moves Kit-owned skills into `.agents/skills/` and keeps Claude Code picked for every existing Consumer, so no Consumer on the new tag lacks the canonical folder.
- **Format 3, Major release.** `kit-owned-paths.txt` maps `skills/<name>/ -> .agents/skills/<name>/`. The CLI derives each Harness link from those lines and its own table of Harness skill folders, so the manifest lists no links. An older CLI refuses the `format-3:` line and quotes it, the same way it refuses format 2.

## Considered Options

- **Copy each skill into every picked Harness's folder.** Rejected: the same text in two places, the duplication ADR 0049 already rejected for this repository.
- **Delegate installs to `npx skills add ... -a ...`.** Rejected: its links are absolute junctions on Windows, which break once committed. Its record is `skills-lock.json`, which the tag pins do not cover. ADR 0002's ban stays for Consumers. Skill installers still use `npx skills`.
- **Link the whole `.claude/skills` folder, as this repository does.** Rejected: it would capture, or delete, a Consumer's own Claude Code skills.
- **Defer until Claude Code reads `.agents/skills/` natively.** Rejected: it leaves every Consumer tied to one Harness's folder until then. When Claude Code adds that support, the Claude Code link becomes optional and nothing else changes.

## Consequences

- For every built-in Harness, the Launcher removes the branch's `.agents/skills` at any depth from `agent-kit stage` workspaces. These Stages get skill text through trusted reads from the default branch. Deep scan uses a separate copy path; Claude Code's Deep scan keeps the branch's `.agents/skills`. Claude Code's Kit skill links are not placed in the copy; a Consumer's real `.claude/skills/` instruction files are placed from the trusted commit.
  - Note (2026-12-09, [#749](https://github.com/mnaimfaizy/agent-kit/issues/749)): the copy now places a trusted `.claude/skills` link as the trusted commit's files of the folder it names, so the last sentence above no longer holds for the links.
