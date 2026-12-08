---
status: accepted
---

# Agent-kit commits use a Kit-owned runner

Agent-kit adopts the commit pipeline described in [ADR 0012](0012-pattern-guides-are-docs-a-consumer-adapts.md) for its own commits. Its Node CLI owns `agent-kit commit`, so the same process boundary, argument parsing and cross-platform test infrastructure serve the repository and the published command. A Maintainer skill drafts from the staged diff and invokes it; the runner refuses secret-looking paths, absent hooks and invalid messages before it commits.

This amends ADR 0012 for this repository's adoption. The shell skeleton remains an example for Consumers to adapt to their own policies; it is not installed or overwritten by the kit. Raw Git commits and automated workflow commits remain outside this runner's enforcement.
