# Agent-kit: agent instructions

How to work on Agent-kit itself: see [CONTRIBUTING.md](CONTRIBUTING.md). Vocabulary: [GLOSSARY.md](GLOSSARY.md).

## Commits

Use the [commit-change skill](.agents/skills/commit-change/SKILL.md); see [contribution instructions](CONTRIBUTING.md).

## Pull requests

Open and update them only through the Kit-owned runner: [Opening a pull request](CONTRIBUTING.md#opening-a-pull-request).

## Agent skills

### Code comments

Write only Reason comments: [Code comments](CONTRIBUTING.md#code-comments).

### Issue tracker

Issues live in GitHub Issues for `mnaimfaizy/agent-kit`, driven with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage roles, each label equal to its role name (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Docs map

Doc pages for each code area. See `docs/agents/docs-map.md`.

### Explainer pages

Explainer Pages live in `docs/explainers/`. They are gated by `node scripts/check-explainer.mjs <path>`. See `docs/agents/explainer.md`.

### Antigravity permissions

Repository `PreToolUse` command policy (`.agents/hooks.json`, `.agents/command-policy.mjs`) and native Antigravity permission template (`.agents/permissions.example.json`). See `docs/agents/antigravity-permissions.md`.
