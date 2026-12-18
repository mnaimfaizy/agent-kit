# The Factory's plan Stage

The plan Stage turns a claimed `factory:planning` task into a **Verified plan** with a **Plan header**, and the Dispatcher moves a valid plan to `factory:planned`. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0026](../adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md), [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md). The Dispatcher itself is in [dispatcher.md](dispatcher.md); vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

## How a plan is made

1. The Dispatcher claims the task, moves it to `factory:planning` and starts the `factory-plan` Caller with `issue`, `attempt` and `claim`.
2. The Caller wraps today's plan reusable, `agent-plan-reusable.yml`, with `factory: true`. The planner runs in a Launcher sandbox that holds no GitHub token (the same [Launcher path](../harnesses.md#which-harness-runs-each-stage) as every other run). It writes its plan, and a Plan header as one fenced `agent-kit-plan` block of JSON, to the Stage result.
3. The publish job, where no agent ran, runs the Kit-owned step, `node .github/agent-factory/sweep.mjs plan-publish`: the same bundle as the sweep. It checks the header, applies the risk rules, and posts the comment itself, as `github-actions[bot]`.
4. The next sweep reads the comment. A valid plan moves the task to `factory:planned`, and the Claim is released by editing its marker with `released=done`.

With `factory` off (the default) the reusable behaves exactly as before: the same steps, the same `<!-- agent-kit-plan -->` comment, the same contract tests. The three new inputs are `factory`, `factory_claim` and `factory_attempt`.

## The spec context

A task that is a native sub-issue of a **Spec issue** is planned with the spec beside it: the plan brief adds the parent's title and body after the task's own issue text, so the spec's design decisions and its out-of-scope list shape the plan. The brief tells the planner that this block is context and not the task: the sub-issue is what it plans, and its acceptance criteria are the ones the `test_plan` covers.

- The parent is a Spec issue when it carries `factory:spec`, or when the Factory has written no Claim on it. A parent that is a task of its own adds nothing. The block holds the parent's title and body, never its comments.
- The parent's text is untrusted. It sits in its own `<untrusted_spec_context>` block, and every `<` in it is escaped, so it cannot close the block or pose as a marker.
- A task with no Spec issue parent gets the brief without the block. So does a plan with `factory` off.
- A parent that cannot be read stops the Stage before the planner starts, so no sub-issue is planned without its spec.

Both engines do this: the brief step of `agent-plan-reusable.yml` on the Workflow engine, and `buildPlannerBrief` in `cli/src/factory/run/pipelines.mjs` on the Orchestrate engine.

## The plan comment

````text
<!-- agent-kit-plan plan=2 claim=<nonce> -->**Plan 2 · Approval required**
**Next action** — Review `.github/workflows/x.yml` and reply `/agent approve 2` to resume.
**Outcome** · **Scope** · **Risk tier** · **Recovery** · **Verification**   (one line each)
<progress line>

<details> Plan header: ```agent-kit-plan { the Plan header, as JSON } ``` </details>
<details> Plan, diagnosis and alternatives: the planner's prose </details>
<details> Earlier revisions: one line per earlier plan </details>
````

- It is the existing planner marker plus `plan=<n>`, and `claim=<nonce>` ties it to the Attempt that made it.
- `n` is one above the highest `n` among the `github-actions[bot]` plan comments on the issue. Only the highest `n` is read, and a comment by anyone else is no plan.
- A new plan supersedes the previous comment: its first line becomes `<!-- agent-kit-plan plan=1 claim=… superseded_by=2 -->[Superseded by plan 2](<link>)`, and its header gains `superseded_by`. Marking the old comment is best effort; the new plan stands first.

## The issue summary

Both paths lead the plan comment with one **current summary**, from `cli/src/plan/summary.mjs`, over the answer of the shared evaluator. The first lines are what a maintainer decides on, readable without expanding anything: the heading (`Plan <n> · <outcome>`), **Next action**, **Outcome**, **Scope**, **Risk tier**, **Recovery** and **Verification**, then any **Decisions** (sensitive paths, questions, proposed sub-issues) and a link to the run. The Plan header, the planner's prose (diagnosis, alternatives, acceptance mapping) and a line per earlier revision are folded below.

- **Outcome** and **Recovery** are the planner's own lines (`Outcome:` or `Recovery:` / `Rollback:`) in its prose; with none, Outcome is the prose's first paragraph and Recovery says it was not stated, for a person to assess at review.
- **Next action** follows the outcome: apply `agent:implement` (eligible), review the sensitive paths and reply `/agent approve <n>` (approval or split), answer the questions and apply `agent:plan` again, or revise and plan again. Parsing `/agent approve` is separate work ([ADR 0064](../adr/0064-implementation-approval-resumes-one-plan-revision.md)); until it lands the command is shown but not read.
- **Progress** is one line, `Plan · Approval · Implementation · Verification · Evidence · Review · Merge`, each `pending`, `waiting`, `running`, `done`, `failed` or `not needed`, with an optional GitHub link. A later Stage sets one with `node .github/agent-runtime/plan-comment.mjs progress --issue <n> --marker <marker> --stage <stage> --state <state> [--url <github url>]`; the line is kept to merge and starts again for a new plan revision.
- **One summary.** On the Factory path each revision is its own numbered comment and the previous one becomes a link ("Superseded by plan n"), with its line kept under Earlier revisions. On the normal path a rerun edits the current comment in place; a questions result after a plan, or a plan after questions, is a new comment, because Implement reads the last one, and the plan it replaces becomes a link. A new questions-only result therefore blocks every older plan.
- The normal path runs the evaluator from `.github/agent-runtime/plan-evaluate.mjs`, a file generated from the same modules (`node cli/src/factory/bundle.mjs`), so one plan gets one answer on both paths. The normal planner is asked for the Plan header by `.github/agent-pipeline/planner-header-prompt.md`; a plan with no header shows as not eligible and is planned again.
- Triage labels follow the outcome on the normal path: [triage labels](../agents/triage-labels.md). The Factory sets none of them: its labels are the lifecycle labels ([labels](labels.md)).

## The Plan header

The planner writes `plan_version` (1), `risk`, `risk_reason`, `allowed_paths` (not empty), `size` (`s`, `m` or `l`), `qa`, a `test_plan` entry for every acceptance criterion of the issue, and optionally `questions` and `split`. `cli/src/factory/checks/plan-header.mjs` is a pure check: it refuses any key it does not name, at every level, including `risk_raised_by` and `superseded_by`, which only the trusted step adds.

- **Acceptance criteria** are the checklist items under the issue's `Acceptance criteria` heading. A `test_plan` entry covers one when its `criterion` has the same words, ignoring the checkbox, case and spacing. An issue with no checklist has none to cover.
- **Free text is untrusted.** Every text field is capped, control characters are removed, a mention gets a zero-width space so it cannot ping, and `<!--` is defused so text cannot pose as a marker. A path must be relative, with no `..`. Lists are capped. The header is published as JSON with backticks and `<` escaped, so it cannot close its own fence.
- **A Spec plan** is a plan for a `factory:spec` issue with no sub-issues ([split](split.md#a-spec-plan)). The trusted step and the sweep run the check with `specPlan` on: `split` is then required, holds at least `SPEC_SPLIT_MIN` entries (`cli/src/factory/checks/plan-header.mjs`), and every entry's `summary` holds an `## Acceptance criteria` heading on a line of its own (within the summary's cap, so the section is short). The issue's own acceptance criteria need no `test_plan` entry. Otherwise `split` stays optional, for an issue too big for one build.
- **`blocked_by`** in a `split` entry names sibling entries by `title`: a child does not exist yet to be named by number. The sweep makes them native blocking edges ([split](split.md)).
- **`qa`** is one short sentence on the QA the change needs, or `none` and why. The QA Stage reads it ([qa](qa.md#how-qa-is-declared)): `none` (alone, or followed by punctuation or a space and the reason) is the plan's half of "no manual QA needed", and the maintainers' path rule holds the other; any other sentence is carried into a held QA Report for a person.

## Implementation eligibility

The Plan header and its check are shared: the normal Plan and Implement path ([plan-implement-review.md](../plan-implement-review.md#implementation-eligibility)) and the Factory read the same versioned header and ask the same evaluator, `cli/src/plan/evaluate.mjs`, whether the plan can be implemented. The Factory's entry is `cli/src/factory/checks/eligibility.mjs`. Eligibility is not the Risk tier and not [merge eligibility](../../GLOSSARY.md): `risk` is carried beside the outcome and never changes it ([ADR 0062](../adr/0062-implementation-eligibility-is-separate-from-merge-eligibility.md)).

| Outcome                  | When                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ineligible`             | The header is malformed, an Allowed path is one no scope grants (`DEFAULT_FORBIDDEN_PATHS`, `PRIVILEGED_PATHS`), or the [scope mode](../plan-implement-review.md#scope-modes) cannot permit it: a sensitive path in `restricted` mode, a path outside a `custom` scope, or a workflow with no declared way to publish it. |
| `clarification_required` | The header holds unresolved `questions`.                                                                                                                                                                                                                                                                                  |
| `split_required`         | The header proposes a `split`.                                                                                                                                                                                                                                                                                            |
| `approval_required`      | `supervised` or `custom` mode, an Allowed path matches a sensitive path (`SENSITIVE_PATHS` and the policy's `approval_required_paths`) and no approval of this revision is held.                                                                                                                                          |
| `eligible`               | None of the above.                                                                                                                                                                                                                                                                                                        |

The first outcome that applies wins, in the order of the table. A wildcard in an Allowed path does not name a dotfile here: `docs/**` and `docs/*` are `eligible`, and only a plan that names `.env` or `.git` itself is `ineligible`. The trusted check of the files actually changed (#991) is what rejects a forbidden file. The mode and the lists are in [`cli/src/plan/scope-mode.mjs`](../../cli/src/plan/scope-mode.mjs), read from the Consumer's policy file on the default branch; with no file the mode is `restricted`. An evaluator handed no policy at all, as the Factory's plan check is, describes the plan as `supervised` would. The Factory publishes no sensitive path in any mode. A result also carries `replan`, `legacy`, `risk`, the sensitive and forbidden paths and its reasons.

A **legacy plan** predates the versioned header: it has no `agent-kit-plan` block, or a header with no `plan_version`. It is read without failing. A legacy header is read as version 1; a legacy plan that declared no scope, or names a sensitive path it never declared as sensitive, is `ineligible` with `replan: true`: a plan missing its sensitive scope is replanned, not run. A `plan_version` other than 1 is malformed, not guessed at.

## The risk rules

`risk-rules.json` is yours after the first copy: `examples/factory/risk-rules.json` is the blueprint, and the trusted step reads `.github/factory/risk-rules.json` **from the base branch**, never from a pull request. Each rule is `{ "id", "tier", "when" }`, where `when` holds exactly one of `paths` (globs), `size` (`s`, `m`, `l`) or `label` (issue labels).

The plan's Risk tier is the higher of the planner's and the rules'. `risk_raised_by` lists, in file order, the rules above the planner's tier, so a planner cannot talk a risky change down. A **missing** file makes the plan `high` with `risk_raised_by: ["risk-rules-missing"]`, and an **unreadable** one (not JSON, an unknown key, a duplicate id, an unknown tier) with `["risk-rules-unreadable"]`.

A rule's glob fires when it matches an Allowed path as written, or when an Allowed path ending in `**` covers the rule's folder (`.github/**` fires a rule for `.github/agent-factory/**`). An Allowed path with no trailing `**` may be a folder, so it counts for everything under it. A broad `src/**` does not fire a rule for `**/auth/**`: list narrow paths. The merge gate later measures the real diff.

How risk is reassessed on the actual diff: [risk.md](risk.md)

## A plan that fails

A result that is missing, too big, not UTF-8, without exactly one header block, or with a header the check refuses is **one failed Attempt**. The trusted step posts no plan; it posts a failure note, `<!-- factory:plan-failed claim=<nonce> -->`, with the refusals in the kit's own words (cut and defused), and exits 1. A Stage that fails before it makes a result records the same note. The next sweep releases the Claim `released=failed`, moves the task back to `factory:queued`, and plans again as the next Attempt. After `max_attempts` failed Attempts (expired Claims count too) the task goes to `factory:needs-decision`.

A plan that is valid for the Claim but written by anyone but `github-actions[bot]` is ignored.

## What the sweep does now

| The issue                                                                                        | The sweep                                                                                                                           |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `factory:planning`, a live Claim, a valid plan for its nonce                                     | Moves to `factory:planned`, then releases the Claim `done`.                                                                         |
| the same, with `questions`, held by `plan_approval`, or for an issue with no acceptance criteria | Posts one Decision Request, moves to `factory:needs-decision` and releases the Claim `question`: [Decision Requests](decisions.md). |
| the same, with a plan comment whose header the check refuses                                     | Releases the Claim `failed`, back to `factory:queued`: one failed Attempt.                                                          |
| the same, with a failure note for its nonce                                                      | The same.                                                                                                                           |
| the same, with a plan for an older Claim, or by another writer                                   | Waits. The Claim expires as before.                                                                                                 |
| `factory:planned` with a plan Claim still live                                                   | Releases it `done` (the release after the move did not land).                                                                       |

## Known limits of this slice

- Its limits (`limits.plan`) bound the planner from outside the sandbox, a fired one is one failed Attempt, and its release comment carries the proxy's tokens: [limits](limits.md).
- A valid plan with `questions`, or one held by `plan_approval`, goes to `factory:needs-decision` with a Decision Request: see [Decision Requests](decisions.md). A valid plan with a `split` is turned into queued sub-issues, and the parent's state is removed: see [a plan that splits](split.md).
- A plan that lands after its Claim expired does not rescue the Attempt: its nonce is no longer the live Claim's ([Attempts](attempts.md)).
- A plan comment edited by someone else is void ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)): the tracker read carries the editor, and the sweep reads such a plan as one it cannot read, one failed Attempt ([labels](labels.md#evidence-that-someone-else-edited-is-void)).
- The plan reusable exposes the same trusted `refused` output as the others (a missing credential, a harness not wired: [a Stage refused before it starts](pause.md#a-stage-refused-before-it-starts)). The plan Stage writes no Stage check, so the refusal travels in the engine's release comment instead ([dr16](pause.md#a-plan-or-build-stage-refused-before-it-starts)): the Caller's `release` job passes `--refused "$REFUSED"` to `stage-release`, which adds one `Refused: <value>` line to the release comment (and writes `tokens=0`: no Launcher ran). The sweep pauses a running plan Stage whose live Claim has such a comment from the engine's identity: one comment, `factory:paused`, the Claim released `paused`, no Attempt. A value outside the closed list is dropped, and a release without the line keeps today's rule (one failed Attempt on expiry).
- The Stage's own timeout is the Claim's expiry: a plan job that never reaches its publish job leaves no note, and the Claim expires (the Stage timeout plus 15 minutes) before planning runs again.
- The planner's risk proposal is checked for shape, not for sense: the rules and the gate carry the safety.

The Orchestrate engine reads the planner's header prompt, `.github/agent-factory/planner-header-prompt.md`, from the default branch's remote head, so `init --factory --engine orchestrate` writes it ([setup](setup.md)).

## Where it lives

| Part                             | File                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Plan header check                | `cli/src/factory/checks/plan-header.mjs`                                                                          |
| Risk rules                       | `cli/src/factory/plan/risk.mjs`, blueprint `examples/factory/risk-rules.json`                                     |
| Plan comment, supersede, failure | `cli/src/factory/plan/comment.mjs`                                                                                |
| The spec context                 | `.github/workflows/agent-plan-reusable.yml`, `cli/src/factory/run/pipelines.mjs`                                  |
| The trusted step                 | `cli/src/factory/plan/publish.mjs` and `command.mjs`, bundled into `.github/agent-factory/sweep.mjs`              |
| The issue summary, triage        | `cli/src/plan/summary.mjs`, `cli/src/plan/triage.mjs`; the normal path's `.github/agent-runtime/plan-comment.mjs` |
| The planner's header prompt      | `.github/agent-factory/planner-header-prompt.md`                                                                  |
| The sweep's move                 | `cli/src/factory/sweep/sweep-core.mjs`                                                                            |
| The Callers                      | `examples/factory/factory-plan.yml`, `.github/workflows/factory-plan.yml`                                         |

After you change a module, rebuild the bundles (`node cli/src/factory/bundle.mjs` writes `.github/agent-factory/sweep.mjs` and `.github/agent-runtime/plan-evaluate.mjs`); their freshness test fails until you do.
