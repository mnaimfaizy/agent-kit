---
status: accepted
---

# The QA Stage posts the report as the engine, and holds what it did not run

The Factory's QA Stage posts the QA Report itself, as the engine, with no agent: a trusted job decides and a trusted step posts. "No manual QA needed" is the engine's decision under a maintainer's path rule, never an agent's word alone, and a **held report** is how QA asks for a person.

Decided for [#646](https://github.com/mnaimfaizy/agent-kit/issues/646), after the analysis in the orchestrate run for #635 and #637 weighed three options: **A**, a trusted policy job with no agent (this ADR); **B**, a headless `qa-plan` that plans and a person runs; **C**, a headless `manual-qa` on a QA Stack. The maintainer chose A on 2026-12-04; B and C are later slices that replace A's decision and nothing else.

Why now: [ADR 0033](0033-qa-report-summary-is-the-post-with-a-strict-header.md) made the QA Report a comment with a strict header and [ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md) made `factory/qa` a status read from it, but the report was always a person's comment. The `factory-qa` Caller's `check` job reads only a report the engine's identity wrote, so nothing could ever pass `checking`: every head got `error`.

- **Who posts.** The engine's identity (`github-actions[bot]` on the Workflow engine), from one job of a new reusable, `factory-qa-reusable.yml`, called by `factory-qa` between `start` and `check`. The job runs the Kit-owned bundle from the default branch, holds `contents: read`, `issues: read` and `pull-requests: write`, takes no secret and runs no agent. `release` keeps `tokens=0`; no Launcher stage is added.
- **The decision.** A pure function of three inputs: the `qa` sentence of the latest valid engine-authored plan comment, the paths of the pull request's final diff, and the path rule `qa.app_paths` of the factory config on the default branch (a Guarded path). The report says `QA Report: no manual QA needed; commit=<head>` **only** when the plan says `qa: none` and the rule finds no app path. A plan that asks for QA, an app path, a missing or malformed rule, a missing config, or no valid plan: each gives a held report. A missing rule fails closed.
- **A held report.** `QA Report: result=passed; commit=<head>; left-for-person=1; deferred=0` and one `[local]` item, `Review, for a person: <the plan's qa sentence>`. `check` reads it as `success`, `passed; held 1`, so the task reaches `ready-to-merge` and the merge gate routes it to a human merge ([ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md)). The step never posts `failed`, and never `passed` with nothing left for a person: it did not run QA, so it cannot say QA passed, only that nothing failed and a person must look.
- **One writer, two readers.** A single renderer writes the header, and a test parses its output with both `checks/qa.mjs` and the `manual-qa` skill's `report.mjs`.
- **The seam.** The decision's output is a verdict (`none-needed`, or `held` with its text); the renderer, the post and the Caller read only the verdict. B or C replace the decision, not the report, the post or the Caller.

## Considered Options

- **B, a headless `qa-plan`.** Deferred. It would add an agent and a Launcher stage with its limits, and QA would still need a person to run the plan. The held report asks for that person now.
- **C, a headless `manual-qa` on a QA Stack.** Deferred. It needs a QA Stack for every Consumer, the Stage's token cap and the report's evidence upload, which are their own tickets.
- **Let the planner's `qa: none` stand alone.** Rejected. The plan is an agent's word, and "no manual QA needed" lets a change merge with no person's look at it. A maintainer's path rule, in a Guarded file the pull request cannot change, is the second key.
- **Post `no manual QA needed` when the rule is missing.** Rejected. An unreadable rule must not be read as "nothing is an app path"; a held report costs a person's look, and a wrong "none" costs a merge nobody checked.
- **Post `passed` with `left-for-person=0` for everything else.** Rejected. It states QA ran.
- **Post `failed` for an app path.** Rejected. A required status in `failure` blocks the human merge the held item is asking for ([ADR 0035](0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md), held QA items).

## Consequences

- Every task passes `checking` on QA, and a task whose plan or diff asks for QA is held for a person at the merge gate. Agent-kit's gate holds a merge for a person today anyway; the rule narrows what needs one once a Consumer sets `qa.app_paths`. A new Consumer starts with `["**"]`, so every report is held until the maintainers narrow it.
- The path rule is part of the factory config, so `factory doctor` and `init` know the key, and Agent-kit's own rule (the orchestrate pages) is written in its rollout page for the setup that creates its config (#643).
- A pull request that changes the QA code is judged by the default branch's bundle, as every trusted step is: its change reaches the Factory only after a person merges it.
- The Orchestrate engine's QA pipeline has no declare step yet, so on that engine `check` still finds no report; adding it is a follow-up.
- A head that moves between `qa-target` and the report, or a diff GitHub cut short, posts nothing, so `check` writes `error` and QA starts again under the Claim rules.
