# Tracker markers and their format versions

The Factory keeps its state on the tracker, in comments and in the control issue's body. Each piece it writes starts with an HTML comment, a **marker**, that the sweep finds again ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md), [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500)). Every marker carries a **format version**, so an upgrade needs no drain: a sweep of the new Kit reads what the previous Kit left on the tracker.

## The rule

- A marker names its version right after its own name: `<!-- factory:claim v=1 engine=... -->`.
- The version this Kit writes is `1`.
- A marker with no `v` is the **previous version**, written before versions existed. A reader reads it with the same fields. Markers that were born versioned have no earlier form.
- A reader that meets a version it does not know reads **no marker at all**: the comment is not a Claim, a lease or a plan to it. A later Kit that changes a marker bumps the version, keeps reading this one, and an older sweep ignores what it cannot read rather than guess.
- Only the engine's own comments count for any marker, as before (anyone can type a marker). That includes the Engine lease and the control issue: an Engine lease counts only from the engine's own identity, where that identity is known (`factory run`), and only from a comment nobody else has edited; a lease in anyone else's comment is nothing. The control issue is the oldest open issue holding the `factory:control` marker that a person with write or admin access to the repository opened; it need not be opened by the engine's identity, and a marker issue opened by anyone without that access is nothing. `doctor` shows only leases whose author has write access, and lists each lease's author. `factory setup` also **locks the control issue** to collaborators, so on a public repository nobody without write access can add comments to it at all; reads still ignore their comments, and `doctor` warns when the issue is unlocked.

## The markers

| Marker                                     | Written by                    | Current form                                                                                         | Reader                                                     |
| ------------------------------------------ | ----------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `factory:claim`                            | the sweep                     | `<!-- factory:claim v=1 engine=<e> claim=<n> stage=<s> attempt=<n> run=<id> expires=<ISO> -->`       | `parseClaim` (the Claim release adds ` released=<reason>`) |
| `factory:release`                          | the Stage's release step      | `<!-- factory:release v=1 claim=<n> stage=<s> attempt=<n> outcome=<o> tokens=<n or unknown> -->`     | `parseReleaseComment`                                      |
| `factory:engine`                           | the Orchestrate engine        | `<!-- factory:engine v=1 id=<uuid> host=<name> expires=<ISO> [released=1] -->`, on the control issue | `parseLease`                                               |
| `factory:control`                          | `factory setup`               | `<!-- factory:control v=1 -->` in the control issue's body                                           | `isControlBody`                                            |
| `factory:decision-request`                 | the sweep and the build Stage | `<!-- factory:decision-request v=1 attempt=<n> -->`                                                  | `parseDecisionRequest`                                     |
| `factory:decision-request ... wider-paths` | the build Stage               | `<!-- factory:decision-request v=1 kind=wider-paths claim=<n> -->`                                   | `widerPathsRequestFor`                                     |
| `factory:decision-context`                 | with each Decision Request    | `<!-- factory:decision-context v=1 plan=<p> kinds=<...> -->`                                         | `parseDecisionRequest`                                     |
| `factory:build-questions`                  | the build Stage               | `<!-- factory:build-questions v=1 claim=<n> -->`, second line of a Decision Request                  | `buildQuestionsFor`                                        |
| `factory:build-failed`                     | the build Stage               | `<!-- factory:build-failed v=1 claim=<n> -->`                                                        | `buildFailureFor`                                          |
| `factory:plan-failed`                      | the plan Stage                | `<!-- factory:plan-failed v=1 claim=<n> -->`                                                         | `planFailureFor`                                           |
| `agent-kit-plan`                           | the plan Stage                | `<!-- agent-kit-plan v=1 plan=<n> claim=<n> [superseded_by=<n>] -->`, the verified plan's first line | `parsePlanComment`                                         |
| `factory:check-failed`                     | the sweep                     | `<!-- factory:check-failed v=1 stage=<qa or security> head=<sha> -->`                                | the sweep's failed-check count                             |
| `factory:review-findings`                  | the sweep                     | `<!-- factory:review-findings v=1 head=<sha> -->`                                                    | the sweep                                                  |
| `factory:ci-failed`                        | the sweep                     | `<!-- factory:ci-failed v=1 head=<sha> -->`, then the failed checks' names and a link to the checks  | the sweep (once per head), `earlierFindings`               |
| `factory:note`                             | the sweep                     | `<!-- factory:note v=1 reason=<reason> ... -->`, with the reasons below                              | `hasNote`, and label evidence                              |
| `factory:revert`                           | label reconciliation          | `<!-- factory:revert v=1 label=<l> count=<n> actor=<login> at=<ISO> -->`                             | `parseRevert`                                              |
| `factory:restart`                          | label reconciliation          | `<!-- factory:restart v=1 at=<ISO> kind=<move> actor=<login> -->`                                    | `restartsOf`                                               |
| `factory:trigger-refused`                  | label reconciliation          | `<!-- factory:trigger-refused v=1 -->`                                                               | `isTriggerRefused`                                         |
| `factory:gate`                             | the merge gate                | `<!-- factory:gate v=1 head=<sha> [updating=1] [carried-from=<sha>] -->`                             | `parseGateComment`                                         |
| `factory:trip`                             | the merge gate                | `<!-- factory:trip v=1 at=<ISO> state=<tripped or cleared> -->`, on the control issue                | `parseTripComment`                                         |
| `factory:budget-notice`                    | the Daily cap                 | `<!-- factory:budget-notice v=1 day=<date> threshold=<80 or 100> -->`                                | `parseBudgetNotice`                                        |
| `factory:rulings`                          | the Orchestrate engine        | `<!-- factory:rulings v=1 count=<n> -->` ... `<!-- /factory:rulings -->`, in a pull request body     | `parseRulingsBlock`                                        |

The `factory:note` reasons: `not-ready` and `empty-answer` carry no more fields. `split` (the parent's list of sub-issues) adds `plan=<k> children=<a>,<b>,...`. `split-child` (the first line of a sub-issue's body) adds `parent=<n> plan=<k> index=<i>`. `split-done` (the parent closing once every sub-issue is merged) adds none. `refused-<stage>-<claim>` (the one comment a [refused Stage](pause.md#a-stage-refused-before-it-starts) gets) adds none: its Stage is `plan`, `build`, `review` or `security` and its claim is the Claim's nonce. `superseded-by-<n>` (the comment on an earlier Attempt's pull request that pull request #<n> replaced, once, so a person's reopen is not closed again) adds none. See [a plan that splits](split.md).

The `factory:release` marker line is the record the budget, the report and the Run Record read: the sentence under it, and the `Reason:` and `Run:` lines a release may add below ([limits](limits.md#the-claims-release-comment)), are for people and no reader parses them. The one other line a reader parses is `Refused: <value>` (a refused Stage's release, [pause](pause.md#a-stage-refused-before-it-starts)): `parseReleaseComment` returns it as `refused`, and for a plan or build Stage it decides a pause.

The `agent-kit-review` and `qa-report` markers are a Stage's own report on a pull request, not the Factory's tracker state; `agent-kit-review` has carried `v=1` from its start.

## Previous versions the sweep still reads

Every marker above that had no version before this Kit is read in both forms. The contract tests are `scripts/factory-markers.test.mjs` (each marker: the writer names `v=1`, the unversioned text reads back the same, an unknown version is not read; and a scan that fails when the Kit writes a marker the table does not name) and the sweep-core fixtures in `scripts/fixtures/factory/sweep/`, among them `claim-of-the-previous-unversioned-form-is-read.json` and `claim-of-an-unknown-version-is-ignored.json`.

The build workflow's fallback note for a build that left nothing (`.github/workflows/agent-implement-reusable.yml`, the step "Record how the build Stage ended") writes `<!-- factory:build-failed v=1 claim=<n> -->` too.

## Adding or changing a marker

A new marker is born at `v=1`: write ` v=1` after its name (`VERSION_TOKEN` in `cli/src/factory/sweep/marker-version.mjs`) and read it with `VERSION_PATTERN`. Changing a marker's fields means a new version: write the new one, keep reading the old, and add a fixture of the old form to the sweep-core suite.
