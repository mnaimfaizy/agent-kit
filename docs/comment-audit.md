# Weekly comment audit

Once a week, a workflow runs the [`comment-audit`](../skills/comment-audit/SKILL.md) skill over your default branch and opens one issue per area of flagged comments, for you to triage. It runs no agent and no model, takes no secret, and its token can only read the repository and write issues.

It enforces your rules and nothing else: with no `comment-audit.config.yml` it opens no issue.

## Set it up

1. Have the skill in your repository, at `.agents/skills/comment-audit/`. `agent-kit init` and `agent-kit upgrade` copy it with the other Kit-owned paths.
2. Write `comment-audit.config.yml` and turn on at least one rule ([keys](../skills/comment-audit/ADAPTER.md)).
3. Copy [the example Caller](../examples/comment-audit-caller.yml) to `.github/workflows/comment-audit.yml`, pinned to the same tag.
4. Make sure your triage label exists. It is `needs-triage` unless you pass `needs_triage_label`:

   ```bash
   gh label create "needs-triage" --description "Maintainer needs to evaluate this issue"
   ```

5. Turn it on. Unset, or anything but `true`, is the Kill switch:

   ```bash
   gh variable set AGENT_KIT_COMMENT_AUDIT_ENABLED --body true
   ```

It then runs on the Caller's schedule. To run it now:

```bash
gh workflow run comment-audit.yml
```

Every input is in the [workflow reference](reference.md#comment-audit).

## What it opens

An **area** is a folder's own files, without its subfolders. A folder with more than 10 flagged files, or more than 300 flagged lines, is cut into parts. A single file past 300 lines is a part of its own.

Each issue:

- is titled `Comment audit: <folder>`, with ` (part N)` when the folder was cut;
- is labelled `comment-audit` (created if missing) and your triage label;
- lists each flagged comment as `path:line`, the rule, and whether it is a finding or a candidate;
- states the Reason-comment rule, the ledger commands and the only paths its fix may change;
- asks for one pull request.

It does not quote the comments themselves.

## Limits and duplicates

- A run opens at most `max_tickets_per_run` issues (default 5), the areas with the most flagged lines first, candidates not counted. The rest wait for a later run.
- The workflow opens no issue about a [Kit-owned path](adopt.md#copy-kit-owned-paths-from-the-same-tag): an upgrade replaces it, so a cleanup there would be lost. The comment gate still reads one, so you may want those paths in your config's `exclude` too.
- An area with an open issue gets no second one. The run looks at open issues that `github-actions` opened and compares titles exactly. Renaming an issue makes the next run open the area again.
- Closing an issue does not dismiss its comments. If they are still flagged, a later run opens the area again. To keep a comment, [record it in the ledger](../skills/comment-audit/LEDGER.md); to leave a folder out, add it to the config's `exclude`.

## Handing a ticket to an agent

The audit never adds `ready-for-agent` or `factory:queued`. When you want an agent or the [Factory](factory/setup.md) to take a ticket, move it there yourself.
