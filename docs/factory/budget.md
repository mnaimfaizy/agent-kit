# The Daily cap

The Factory bounds spend per repository per UTC day in **tokens**, never money, with no ledger beyond the tracker ([ADR 0042](../adr/0042-the-daily-token-cap-is-a-reservation-summed-from-the-tracker.md), [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500)). Each sweep, on either engine, adds up what was spent today and what the running Stages may still spend, and starts a Stage only if its own cap fits in what is left. It is a throttle, not the Kill switch ([pausing](pause.md)). The dashboard also shows an [Estimated cost](prices.md) per run; it is display only and the cap never reads it.

## The rule

A sweep writes a Claim for a Stage only if:

```text
spent today + reserved by running Stages + this Stage's cap  <=  the effective cap
```

- **Spent today** is the sum of the `tokens` in the engine's [release comments](limits.md#the-claims-release-comment) posted since 00:00 UTC, on any issue, closed ones included. The sweep reads them with one REST read of the repository's issue comments since midnight (`readReleases` of the tracker adapter, which keeps the engine's release and Claim comments), not Run Records from the Sink.
- **Reserved** is the full per-run cap (`limits.<stage>.tokens`) of every Stage still running, once per Stage: each live, unexpired Claim that has no release comment yet (on an issue the sweep did not read too: a closed issue, or a split parent that lost its state label, since nothing watches that run), and each Stage check of a task in `factory:checking` that has not answered and holds no live Claim (QA and security, and review on a head the [security Stage pushed](security.md#when-the-audit-writes-a-fix) or a later one, whose checks are `pending` or not there yet; an `error` check reserves nothing, since the Stage starts again and is reserved when its new Claim is live). A `checking` task with no open pull request head starts nothing, so it reserves nothing. **QA counts 0**, in the reservation and in every count below, because it runs no agent and its release writes `tokens=0` (one function, `stageSpendsTokens`, decides which Stages spend tokens). A Stage the engine does not run reserves nothing (a run of it earlier today is still counted: a missing or edited total counts at its full cap): the Orchestrate engine lists its Stages (`engine.stages`); an engine with no list, the Workflow engine, reserves every Stage, since an uninstalled caller cannot be seen. A [resolve Stage](resolve.md)'s cap is `limits.resolve.tokens`, or the `s` build's when the config has no row for it. A build's cap is the one its **Task size** picks. The size is the latest plan's, raised by any `A<n>: size m` or `A<n>: size l` that follows it, written out or as [the number of such an option](decisions.md) of the Decision Request before it, whoever wrote it, so the reservation is never smaller than what `stage-limits` lets the run use.
- **A missing or edited total counts at its full cap.** A release whose `tokens` is `unknown`, that is malformed, or that was edited after it was written (its `updated_at` is later than its creation, or the read names an editor) counts the Stage's full cap. So does a Claim written today whose run left no release comment (not one released `lost-race`, which never ran), on any issue: one the sweep did not read counts the same, from the Claim comments the spend read keeps, and a Claim of the engine's edited by someone else is void, which only moves it from reserved to spent. The REST read names no editor, so the spend read asks GraphQL for the last editor of every Claim the engine wrote that was edited (a comment by anyone else is never read, so it cannot stop the read; its `updated_at` is after its `created_at`). A Claim someone else edited is void: it loses its `released` mark, its stage and nonce are not trusted, and it counts the largest Stage cap, on an issue the sweep reads or not (ADR 0038). A failed editor read stops new Claims, like any unreadable spend. A release comment typed by anyone but the engine's login is no evidence. Tampering can only cost budget, never save it ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)).
- **A run refused before the Launcher started spends 0.** A Stage the reusable (or the Orchestrate engine) refused before the Launcher started (a missing model credential or advisories token, a harness not wired: the closed list of [pause](pause.md#a-stage-refused-before-it-starts)), or that the security audit's Launcher refused by [Reporting eligibility](../design/reporting-eligibility.md) before any sandbox or model, spent no tokens, so the trusted release step writes its release as `tokens=0`, with the unchanged `v=1` marker and `outcome=failed`, and a `Refused:` line ([limits](limits.md)). It is an ordinary total: it adds 0, not the Stage's cap. Only a refusal lowers the charge; a release with no refusal and no usage file stays `tokens=unknown`, and a refused run whose Claim left no release counts at its full cap, as above. A `tokens=0` release typed by anyone but the engine's login is no evidence, refusal line or not. A Caller copied before this change does not pass `refused`, so its refused runs keep the full-cap charge until it is updated.
- A build with no readable Task size, a build Claim on an issue the sweep did not read, and a total that is unknown on such an issue count the largest build cap.

**One accepted case:** admitting one of a `factory:checking` task's two Stages (`admitCheckStage`) tests that Stage's cap against the other tasks' reservations with this task's whole holding removed, then puts back what the other Stage held (its live Claim's cap, or its check's while it has not answered: one cap, never two). So when both start in one sweep the test can be lax by up to one Stage cap. With QA at 0 that can only be security's own cap against QA's nothing, so the laxity is theoretical today. This is kept on purpose; the cap's other rules are unchanged.

The reservation is pessimistic: a busy day stops starting work before the tokens are spent, and a Stage that ended a moment ago counts at its full cap until its release comment is read.

## The Token split

The Daily cap counts one raw total per run. When the model proxy can attribute the entire total, the Launcher also records the run's **Token split** (ADR 0058). It gives the tokens by kind (input, cache write, cache read, output) for each answering model and the credential kind (`api-key` or `subscription`). The trusted release step reads the [Launcher's usage file](limits.md#the-claims-release-comment) and puts the [`factory:usage` marker](markers.md) on line 2, below the raw total in `factory:release v=1`.

- **The kinds add up to the total.** The total is the figure the Daily cap counts. A split whose kinds do not add up to a release's `tokens` is read as unreliable and never replaces it.
- **An OpenAI run has input and output only.** Its cached and reasoning tokens are parts of those.
- **Where there is no split, there is no line.** A run refused before the Launcher, a missing or malformed usage file, a run with any reported tokens that the proxy cannot attribute to a single answering model, and QA write no usage line, and neither does a Caller copied before this change. Their `tokens` is as before. A new Launcher (which writes a split) read by an older release step gives an unknown total, charged at its cap, so keep the Caller and Launcher pins on one tag (`doctor`'s pin check covers it).
- **It is evidence only from the engine's own, unedited release comment** (`todaysReleases` returns it as `usage`). An edited release counts at the Stage's full cap as above, and its usage line is ignored.

## Waiting, skipping ahead and the midnight reset

The sweep walks the queued tasks in the order of [slots](slots.md): oldest-queued first, after any task that fixes a confirmed incident. A task whose Stage does not fit **waits where it is** (a notice in the log, `daily-cap-wait`), keeps its state and spends no Attempt, and a later, smaller one that does fit may start before it. On an engine that runs the [review-respond Stage](review-respond.md), a failed review whose Response round does not fit (`limits.review_respond.tokens`) stays in `factory:reviewing` with nothing released yet, so the Attempt is counted when the round starts; a review that fails alone in `factory:checking` waits the same way. A review held by declined Blocking threads starts no round and no build, so it never waits on the cap: it asks a person at once. On an engine without the Stage, a failed review whose next build does not fit waits for the build as before, and the Attempt is counted once, when the build starts.

At 00:00 UTC what was spent is no longer today's: the same walk starts the first task in that order.

**At 100%** (spent at or above the cap) nothing fits, so there are no new Claims until 00:00 UTC. Running Stages finish inside their reservations, a Claim already written is carried on, and the [merge gate](merge-gate.md) still merges, since a merge spends no tokens.

## The effective cap

| Source                                                                  | When it applies                                                  |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `AGENT_KIT_FACTORY_DAILY_TOKENS`, a repository variable                 | Set: it wins, at once, with no commit. A whole number of tokens. |
| `budget.daily_tokens` in `.github/factory/config.json` (a Guarded path) | Else. Changing it takes an approved pull request.                |
| none                                                                    | Neither is set: no Daily cap, as before this ticket.             |

Only a user-owned repository's owner, or an organization repository's admin, can set the variable, the same people who hold the Kill switch. Per-run caps and sizes change only by pull request.

Where the override comes from: the Workflow engine's dispatcher passes `vars.AGENT_KIT_FACTORY_DAILY_TOKENS` in as the reusable's `daily_tokens` input (empty when it is not set). An engine that runs the sweep itself (`agent-kit factory run`, `agent-kit factory sweep`) reads the environment's `AGENT_KIT_FACTORY_DAILY_TOKENS`, else the repository variable, so both engines decide alike.

A value that cannot be read never loosens the cap. These stop new Claims, with a line in the log, until the next sweep reads them:

- an override that is not a whole number (or a variable that cannot be read at all);
- a `budget.daily_tokens`, `budget.notify` or `limits` value that is wrong, or a config read that failed;
- tokens spent today that could not be read.

A config file that is not a JSON object names no cap, and no Stage runs on it either: `stage-limits` refuses it ([limits](limits.md)).

## The notices

At 80% and at 100% of the cap, the sweep posts one comment on the pinned **Factory control issue**:

```text
<!-- factory:budget-notice v=1 day=2026-12-02 threshold=80 -->
Factory Daily cap: 80% reached on 2026-12-02 (UTC). 4000000 of 5000000 tokens are spent today. The cap is 5000000 tokens, set by `budget.daily_tokens` in the factory config.
The Factory takes no new Claim once the cap is reached, and starts again at 00:00 UTC.
@alice @bob
```

- It mentions every login in `budget.notify` and names the cap and its source (`budget.daily_tokens` in the factory config, or the variable).
- **At most one per threshold per UTC day.** The sweep posts the highest threshold crossed that the engine's comments on the control issue do not already show for today. A jump past 80% posts the 100% notice alone, and the 80% notice is never posted after it. A notice another person edited, or wrote, does not count as the engine's.
- No control issue (`factory setup` makes it) means no notice, and one line in the log.

## Where it lives

| Part                                                | File                                                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The arithmetic, pure                                | `cli/src/factory/budget/budget.mjs`                                                                   |
| The reservation (`budgetOf()`, pure) and the notice | `cli/src/factory/sweep/sweep-core.mjs`                                                                |
| The reads and the notice write                      | `cli/src/factory/sweep/shell.mjs`, `cli/src/factory/tracker/github.mjs` (`readReleases`)              |
| The override and the config                         | `cli/src/factory/sweep/run.mjs`, `.github/workflows/factory-dispatcher-reusable.yml`                  |
| Tests                                               | `scripts/factory-budget.static.test.mjs`, the fixtures `scripts/fixtures/factory/sweep/budget-*.json` |

## Known limits of this slice

- A Stage that ends before its trusted step runs leaves no release comment: its Claim counts at its full cap for the rest of the day.
- A security run whose total is unknown also pauses the task with a [Usage hold](pause.md#a-security-hold) until a person restarts or withdraws it; the hold changes nothing in `spent`. A run ended on purpose (`paused`, `stopped`, `question`) is charged its full cap and starts no hold.
- A Claim whose run left no release comment counts at its full cap only when it was written today; one written before midnight is not counted. The sweep cannot see a Claim on a Workflow-engine QA or security caller that is not installed: it reserves its cap until the Claim expires.
- The variable is read at repository level: an organization-level variable is not seen by a local engine (the dispatcher passes the value in, whatever its level).
- QA counts 0 (reserved and spent) while it runs no agent, because its release writes `tokens=0`. When the QA Launcher run lands, `stageSpendsTokens` (`cli/src/factory/limits/limits.mjs`) returns true for QA and it reserves `limits.qa.tokens` again.
- A day's release and Claim comments are read with one paginated REST read, plus one batched GraphQL read of the last editor of every edited Claim, made only when one exists; a repository with a very large number of comments in a day makes that read slow, not wrong.
- `doctor`'s `factory-caps` check fails a per-run token cap above `budget.daily_tokens` ([doctor](doctor.md)); it does not read the `AGENT_KIT_FACTORY_DAILY_TOKENS` override. `factory setup` creates the control issue ([setup](setup.md)).

## CI recovery

[CI recovery](../design/ci-recovery.md) spends tokens from a repository-wide daily recovery cap of its own, on the same rule as above ([ADR 0073](../adr/0073-ci-recovery-reserves-tokens-before-starting-work.md)). Nothing reads it yet: no installation changes, and no automation starts, until a later ticket wires it in and a maintainer opts in.

- **Reserve, then reconcile.** Before a model-assisted run starts, the whole maximum of its operation (the operations and their values are `RECOVERY_LIMITS` in `cli/src/ci-recovery/budget.mjs`, the table of ADR 0073) is reserved: `spent today + reserved + this run's maximum <= the cap`, decided by `budgetFits()` in `cli/src/factory/budget/budget.mjs`, the same rule as the Daily cap. A run owned by the Factory must also fit the Factory's own Daily cap, and either budget can refuse it.
- **One winner for the last capacity.** A reservation is written only if the ledger is unchanged since it was read. The loser reads again, sees the winner and is refused.
- **Measured usage replaces the reservation.** A run that reports no usage (an error, or a cancellation after it started) is charged its full reservation and counted as unknown. A run that never started is charged nothing. Measured usage above the reservation is charged as measured and flagged. Settling twice charges once.
- **A lock a killed writer left behind.** The file store's lock records its writer's pid and time and is broken once it is older than 30 seconds. A refusal `ledger-locked` means a live writer holds it. If it persists, check the writer, then delete `<ledger>.lock` by hand.
- **A UTC day.** A reservation belongs to the day it was made; the next UTC day starts empty.
- **On exhaustion the model does not start.** The refusal names the budget that was out (`recovery-cap-exhausted`, `factory-budget-exhausted`, or an unreadable cap or ledger, a ledger lock another writer holds (`ledger-locked`) or a ledger that stayed contended (`ledger-contended`), none of which loosens the limit) and says deterministic monitoring, incident tracking and notifications continue. Reconsider after the day resets or a maintainer raises the cap.
- **Every decision leaves an audit record**, even one that ran no model (`cli/src/ci-recovery/budget-audit.mjs`). It copies only allowlisted fields and withholds a value that is long, multi-line or shaped like a credential. Raw logs, evidence and finding bodies are never copied; the record lists only the names of the fields it dropped.
- **Money is informational.** The estimate sits beside the measured tokens, is computed only in `budget-audit.mjs`, and says "no price" for a model the [Price list](prices.md) does not know. Enforcement never imports it.

| Part                                 | File                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Reservation and reconciliation, pure | `cli/src/ci-recovery/budget.mjs`                                                                                        |
| The ledger store and its one rule    | `cli/src/ci-recovery/budget-store.mjs` (file, memory, and `refStore` over the git-ref store)                            |
| Audit record and estimated price     | `cli/src/ci-recovery/budget-audit.mjs`                                                                                  |
| Tests                                | `scripts/ci-recovery-budget.test.mjs`, `.int.test.mjs`, `.static.test.mjs`, `scripts/ci-recovery-budget-audit.test.mjs` |

To revert this slice, delete those files and this section. Nothing else imports them (`scripts/ci-recovery-budget.static.test.mjs` holds that), so the Factory's Daily cap, its limits and every installation are as before.
