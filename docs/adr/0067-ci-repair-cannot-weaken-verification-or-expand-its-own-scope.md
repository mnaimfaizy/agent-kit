---
status: accepted
---

# CI repair cannot weaken verification or expand its own scope

A passing check can hide a regression if the repair changes what the check proves. Every mode preserves verification and the original authority to change files. Manual invocation permits investigation and ordinary corrections within policy. It grants no exception to the safeguards below.

## Bound the change

Factory respects the plan's Allowed paths and Orchestrate respects the Delegation's scope fences. Wider changes go through the existing Decision Request or approval process. For an ordinary pull request without an approved plan, automatic repair is limited to files already changed by that pull request. A person must approve any expansion.

By default an automatic repair may change at most five files and 150 lines, counting additions and deletions together. It may create or delete no files. Consumers can configure these limits. A larger change requires a proposal and approval.

Consumers may add paths that CI recovery cannot change. They cannot remove mandatory restrictions on workflows, local actions, agent instructions or other files the existing publisher refuses. The agent may explain a problem and recommend a correction there. CI repair approval cannot override those restrictions. CI recovery cannot edit its own policy file, `ci-recovery.config.yml`.

Fork recovery is optional and off by default. When explicitly enabled, it permits only safe diagnosis and suggestions. Fork code receives no privileged credentials and recovery never pushes to a fork.

## Preserve what the checks prove

Reject attempts to hide failures by deleting or skipping tests, weakening assertions, lowering coverage thresholds, suppressing errors, excluding checks or adding retries to mask instability. Trusted validation rejects detectable violations and sends ambiguous cases for human review.

An agent may add a regression test in an existing test file within scope and size limits if it demonstrates failure before the correction and success afterwards, preserving existing assertions. A proposed change to an existing expectation needs supporting requirements, acceptance criteria or architectural decisions and human approval before publication. Snapshot and golden-file changes always need approval.

Dependency and lockfile changes also need approval. Route known vulnerabilities through the security response process.

## Publish only the reviewed change

Bind CI repair approval to the pull request, starting commit, patch and authorised scope. A change to any of them or to relevant policy invalidates approval. Only one writer may own the branch at a time. Reuse existing Claims where applicable, recheck the head immediately before publishing and never force-push.

Require fresh CI on the new commit. Evidence tied to the previous commit no longer verifies the new one. Existing review, QA and security rules determine which checks must run again. Recovery cannot waive them.
