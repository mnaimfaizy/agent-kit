---
name: commit-change
description: Commit changes in Agent-kit using its commit runner.
metadata:
  internal: true
---

# Commit a change

1. Inspect `git status --short` and `git diff`. Stage only the intended paths by name. If nothing is staged or the index mixes unrelated changes, ask how to proceed.
2. Read `git diff --cached` and draft one Conventional Commit message for the staged change. Use fix, feat, docs, test, chore, refactor, style or ci. For a fix add `Introduced by #<n>` or `Introduced by unknown: <why>`. Preserve any harness-provided `Co-Authored-By` trailer.
3. Write the message to a file and run `node cli/bin/agent-kit.mjs commit --message-file <path>`.
4. If it refuses, use its `reason:` and `hint:`: stage intended paths for `empty-index`; unstage secret paths for `secret`; install hooks for `hooks-not-installed`; correct the subject for `message`; add provenance for `origin`; fix and restage formatter changes for `format`; fix the reported checks for `lint` or `hook`; inspect Git's output for `unknown`. Repeat the runner after the cause is fixed.
