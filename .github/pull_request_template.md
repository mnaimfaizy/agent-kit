<!--
Open pull requests with `node cli/bin/agent-kit.mjs pr open` (CONTRIBUTING.md,
"Opening a pull request"). It refuses a body without these sections, in this
order.
-->

## Why

<!-- The problem, in one to three sentences. -->

## Summary

<!-- Show the change to someone who has not read the code: before and after, an example, a small table. -->

## Changes

<!-- Grouped by area, written from the diff. -->

## Evidence

<!-- Compare behaviour before and after the change, each at its own revision: command output, a failing and passing reproduction, comparable measurements, an excerpt for docs. Say why a comparison is unavailable or does not apply. -->

### Before

<!-- The base revision (short SHA) and what it showed. -->

### After

<!-- The head revision (short SHA) and what it showed. -->

## Issues

<!-- Closes #123 for complete work. Partial, blocked or failed work: `Related to #123`, no closing keyword, and what is still outstanding. -->

## Decisions

<!-- Optional: Rulings and human answers. Delete the whole section when there are none. -->

## Test plan

- [ ] `uv run pytest` and `npm test` pass locally
- [ ] `uv run pre-commit run --all-files` is clean
- [ ] Caller-facing change (inputs, secrets, permissions)? Examples and docs updated, and CHANGELOG `[Unreleased]` notes it
- [ ] Removed or renamed something? Added to the Deprecation register (`docs/deprecations.yml`)
- [ ] New shipped path? Added to `scripts/release-snapshot-manifest.txt`
- [ ] New doc page, Kit-owned path, CLI command or release stage? `README.md` says so (`scripts/readme-freshness-contract.test.py` checks)
- [ ] Security-relevant? Checked against `docs/security-model.md` (Public-log rule, Verified plan, read confinement)

## Merge risk

<!-- What breaks if this is wrong. The last line is read by the runner; a revert does not undo what `irreversible:` in .github/agent-kit/pull-request.yml lists. -->

**Reversible:** yes|no — <reason>
