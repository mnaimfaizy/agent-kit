---
name: comment-audit
description: Audit code comments against the repository's own rules, and decide which to cut and which to keep. Use when asked to audit, review or clean up comments, or when the comment gate flags one.
argument-hint: "[folder]"
metadata:
  agent-kit-scope: user
---

# Comment audit

A code comment earns its place when it is a **Reason comment**: it says why the code is as it is, or names a constraint the code cannot express, and no doc page already holds it. Anything else is an **Avoidable comment**.

Use this skill to audit a repository or a folder for Avoidable comments, to clean up the ones it finds, or to answer a failing comment gate.

Load [ADAPTER.md](ADAPTER.md) before writing or changing the config. Load [LEDGER.md](LEDGER.md) before keeping a flagged comment. Load [DESIGN.md](DESIGN.md) before changing this skill.

`<skill>` in a command below is the absolute path of the folder this file is in, written with forward slashes (`C:/Users/me/...` on Windows). Keep it inside double quotes. Every command runs from the root of the repository being audited, and needs Node 22 or later and `git`.

## Guardrails

- The rules are the repository's. With no `comment-audit.config.yml` nothing is flagged: report the suggestions and leave the code alone unless the user asks for a cleanup.
- Never add a rule to the config, or raise a severity, without the user's yes.
- A cleanup changes comments only. Code stays byte for byte.

## Workflow

### 1. Run the audit

```bash
node "<skill>/audit.mjs"
```

Add a folder to audit only that: `node "<skill>/audit.mjs" src/billing`. It prints flagged comments by folder with line counts, then candidates, then suggested rules. It reads the files git tracks, as they are in the working tree.

**Done when:** you have shown the user the folders and counts, or there is nothing flagged.

### 2. Judge each flagged comment

Read the comment with the code around it, and pick one:

- **Delete** it when the code already says it, when it records history (a ticket number, what the code used to do), or when a doc page holds it.
- **Rewrite** it when a reason is buried in it: keep the reason, drop the rest. A ticket number usually stands in for the reason, so write the reason.
- **Keep** it when it is a Reason comment that a rule flags anyway, and record that in the ledger (step 3).

A **candidate** is a rule's guess, not a finding. Delete it only when removing it loses nothing a reader of the next line would miss. A comment that adds a unit, a condition or a why stays as it is.

**Done when:** every comment in scope is deleted, rewritten or to be kept.

### 3. Record what you keep

```bash
node "<skill>/ledger.mjs" add src/billing/tax.mjs:42 --reason "The vendor requires this number in the source."
```

Name the file (from the repository root) and a line the comment is on, and say why it stays. Commit the ledger with the change. After deleting or rewriting comments, drop the entries that no longer match anything:

```bash
node "<skill>/ledger.mjs" prune
```

**Done when:** every kept comment has an entry with a reason, and `prune` has run.

## The gate

`gate.mjs` checks only added or changed lines, so existing comments never block anyone. It exits 1 on a `fail` rule, 0 otherwise.

```bash
node "<skill>/gate.mjs" --staged
```

`--staged` suits a pre-commit hook; `--base origin/main` suits CI, with the full history checked out. A hook or CI step needs the skill's folder inside the repository.

## Tickets

`tickets.mjs` runs the audit and opens one GitHub issue per area, at most `max_tickets_per_run` of them, skipping an area whose ticket is open. It needs `gh`, signed in as GitHub Actions: it is for a scheduled workflow, since it looks for the issues that bot opened.

```bash
node "<skill>/tickets.mjs" --needs-triage-label needs-triage
```

## Suggested rules

The audit lists built-in rules that are off with what they would flag, and comment openings that repeat (`TODO`, `HACK:`). Offer them to the user; [ADAPTER.md](ADAPTER.md) shows how to write each one.
