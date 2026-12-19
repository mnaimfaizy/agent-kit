# Risk and recovery from the diff

A pull request's **Risk tier** is reassessed on the paths the change really touches, not left at the plan's estimate. The plan's tier is a proposal ([the risk rules](plan.md#the-risk-rules)); the assessment in `cli/src/plan/risk-assessment.mjs` is the answer a reviewer reads under `## Merge risk` ([ADR 0063](../adr/0063-pull-requests-show-change-specific-risk-and-evidence.md)). It is a pure function. The shared pull request runner calls it on the real diff when it opens, updates or [refreshes](build.md#refreshing-the-text) a pull request, and [the merge gate](merge-gate.md#what-the-pull-request-says) holds on the tier it gives. A caller hands it the rules file (read from the base branch), the changed paths and the findings, and it spends no tokens. A separate model run is not part of it.

## What it combines

| Input                              | What it can do                                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The plan's proposed tier           | Sets the starting point. It is never final.                                                                                                                                |
| Repository floors                  | The risk rules that match the real paths, a Guarded path, a missing or unreadable rules file, an unreadable diff. Each gives a tier the result cannot sit below.           |
| Failure modes                      | Findings of kind `behaviour`, `compatibility`, `security`, `data`, `operations`, `reach`, `recovery` or `test-gap`, each with a tier, a reason and an optional mitigation. |
| Persistence and irreversible cases | A persistent effect, or a case under `irreversible:` in [`pull-request.yml`](../../.github/agent-kit/pull-request.yml), makes the change `**Reversible:** no`.             |

The three tiers (`low`, `medium`, `high`) and the irreversible criteria are unchanged. A mitigation is shown beside its failure mode and never lowers the tier.

## Rules can only raise it

The result is the highest of the proposal, the floors and the failure modes. Every source above the proposal is named in `raises` with its reason, and the rendered Merge risk says "Raised to high by `workflows`: …", so an increase is never silent. A malformed failure mode, a tier that is not `low`, `medium` or `high`, or a diff that cannot be read counts as `high`: the assessment fails closed. `high` needs a person to approve the merge, as it does at the [merge gate](merge-gate.md#the-decision).

## Recovery is judged apart from the tier

A high-risk change can be fully reversible, and a low-risk change can leave something a revert does not undo. So `**Reversible:**` comes from recovery alone:

- A persistent effect (rows written, a published tag) or a hit on an `irreversible:` case gives `no`, whatever the author claimed. Without a stated repair, a person must still assess it.
- `yes` needs a stated reason. A missing or unclear recovery is **unknown**: the Merge risk reads `**Reversible:** no — unknown: …, so a person must assess it before merging`, and the merge waits for that person. It is never shown as an acceptable default.

## Who can lower it

Anyone may raise a tier, with a recorded reason. Only a maintainer a trusted step has found authorised may lower it, and only with a recorded reason; without both, the correction is refused and the result says why. A correction never takes the tier below a floor: a maintainer who asks for `low` on a change under a `high` rule gets `high`, with `clampedTo` and the rules named. Review stays mandatory whenever a floor applies, whatever the correction. Only an authorised maintainer's recovery assessment (with a reason) resolves an unknown recovery.

## Tests

`scripts/plan-risk-assessment.static.test.mjs` runs one case per file in `scripts/fixtures/risk/`: a high-risk reversible change, a low-risk persistent effect, unknown recovery, a rule raising, a failure mode raising, a refused lowering, and a correction held at its floor. Each case's Merge risk must also pass the pull request body check ([ADR 0050](../adr/0050-pull-requests-go-through-one-kit-owned-runner.md)).
