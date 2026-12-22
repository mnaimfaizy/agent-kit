# Public advisory compatibility fixtures

These fixtures hold today's public result of a security audit and a Deep scan for a Consumer who has not opted in to Confidential delivery ([ADR 0075](../../../docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md)). A change to any of these results must show up as a failing test (#1122).

Everything here is synthetic: made-up findings, `owner/repo`, fake tokens and placeholder secrets. Add no real report, transcript, advisory, token, run log or repository.

## What is here

| File                                                    | What it holds                                                                                                                                                                    |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<name>.md`                                             | A complete report in one mode, with every line and section `skills/security-audit/report-format.md` gives for that mode.                                                         |
| `<name>.json`                                           | The results that report gives on every path that exists for its mode, and the marks on it (below).                                                                               |
| `refused.json`, `no-report.json`, `publish-failed.json` | The cases of a run refused before the agent, a run that leaves no report, and a draft that cannot be filed, on every path where each exists.                                     |
| `index.json`                                            | The fixture and case lists, the Git blob id of each parser they were recorded against, and the paths that do not exist.                                                          |
| `workflow-call-surface.json`                            | The `workflow_call` surface of `security-audit-reusable.yml` and `deep-scan-reusable.yml`: each input's type, `required` and default, each secret's `required`, and the outputs. |

## Reading a record

The report fixtures cover these modes:

- `full`: `full-clean`, `full-medium` and `full-high-critical`.
- `pr`: `pr-clean`, `pr-introduced` and `pr-pre-existing`.
- `deep`: `deep-not-reproduced`.

Each record has `mode` and `publisher`, which holds the summary and severity of the advisory request that `.github/security-audit/publish-draft-advisory.sh` sends, and the lines it writes to its output file. The publisher runs under a fake `gh`, with a stub `date` that always says `2026-12-04`. `publisher_stderr` is its standard error when run directly: by design the script prints the count, the severity and the advisory id on its standard output, which every step that calls it drops, so standard error is all of it that is public.

A `full` record also has `workflow.full`: the log of each step the Workflow engine runs once the report exists, and what it left in `GITHUB_ENV`, `GITHUB_STEP_SUMMARY` and `GITHUB_PATH`.

A `pr` record also has:

- `workflow.with_verdict` and `workflow.without_verdict`: the result on the Workflow engine, with the trusted verdict staged and with its three files absent from the trusted commit. Each holds the bare `result`, the status comment, the step that holds the merge (`null` when it does not run), the Stage check that the `factory-security` Caller's `check` job writes with that job's log, and the step logs and command files as for `full`. The logs include "Consume trigger label", run with the `agent:audit` label that the dogfood Caller passes on a pull request; a Consumer's Callers pass no label, and the step is skipped.
- `orchestrate.advisoryPayload`: the summary and severity that `cli/src/factory/security/audit.mjs` gives with a fixed `now`.
- `orchestrate.with_verdict` and `orchestrate.without_verdict`: what the Orchestrate engine's security Stage files, the Stage check it writes, its release arguments, its outcome and its log lines.

A `deep` record has `deep_scan.completed` and `deep_scan.stopped`. `deep_scan.completed` is the Deep scan's publish, email and `Status` steps after the launcher exits 0, with no email secrets, and in `publisher` the summary and severity of the advisory request its publish step sends. `deep_scan.stopped` is the same after it exits 3, with the report marked as `withStopped` in `cli/src/deep-scan/limits.mjs` marks it.

The three case files hold the same kinds of record, keyed by case or by mode, and `fixture` names the report a case runs:

- `refused.json`: each refusal of `docs/factory/security.md`, "What may appear in public", on a Factory `pr` audit, and `probe-inconclusive`, an audit that cannot run for a reason outside the list. On the Workflow engine `refused` is the word the refusing step writes, and `probes` is how many advisory calls the run made: each must be the Gate's empty write probe, so a refused run files no draft. A refusal at the harness and credential check or the Gate is the same run outside the Factory, where it stops before the status comment is posted; the Threat pack check runs only in the Factory. The Orchestrate engine files its draft with its own token, so it has no separate advisories token to be missing.
- `no-report.json`: a run that ends without a report. On the Workflow engine, `pr` and `full`, with the summary and severity of the failed-run draft in `publisher`; the Deep scan's record is deep-scan's exit 1, "refused or a step failed" (`cli/src/deep-scan.mjs`).
- `publish-failed.json`: `publisher` is the script run directly with every `gh` call failing and a stub `sleep`; the other records have only the advisory create failing.

Every run plants a marker of its own, `MARKER-<case>-report`, added to each finding's Evidence line (or, in a clean report, to its Notes), and `MARKER-<case>-transcript` in the transcript. The Deep scan's delivery reads no transcript. Each public surface is compared with its exact record, and a test also checks that none carries a marker, a finding title, a count, a severity, an advisory id or a placeholder secret. The records replace the values that change from run to run: a temporary path with `<tmp>`, a byte size with `<n>`, and the id of the trusted commit a test makes with `<sha>`.

`marks` holds the notes on a record, each with a quote from its public source that a test checks is still there (a quote from a code comment is read without its comment markers): `gap` for a known gap, `source` for the rule a result follows, and `rule` for a decided rule that is not built yet and would change a result. The record keeps today's result.

## Which suite runs which path

| Path                                                                          | Suite                                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| The publisher, run directly                                                   | `scripts/security-audit-contract.test.py`                         |
| Standalone `full` and `pr` audits, Factory `pr` audit, on the Workflow engine | `scripts/security-audit-contract.test.py` (`run_audit`)           |
| Factory `pr` audit on the Orchestrate engine                                  | `scripts/factory-engine-security.int.test.mjs` (`advisoryRun`)    |
| Deep scan                                                                     | `scripts/deep-scan-workflow-contract.test.py` (`run_delivery`)    |
| Refusal on the Workflow engine                                                | `scripts/security-audit-contract.test.py` (`run_refused`)         |
| Refusal on the Orchestrate engine                                             | `scripts/factory-engine-security.int.test.mjs` (`advisoryRun`)    |
| Missing output and failed publication on the Workflow engine                  | `scripts/security-audit-contract.test.py` (`run_audit`)           |
| Missing output and failed publication on the Orchestrate engine               | `scripts/factory-engine-security.int.test.mjs` (`advisoryRun`)    |
| Missing output and failed publication in the Deep scan                        | `scripts/deep-scan-workflow-contract.test.py` (`run_delivery`)    |
| Each step condition and env value the Workflow engine harnesses set by hand   | `scripts/security-audit-contract.test.py` (`AUDIT_WIRING`)        |
| Each step condition and env value the Deep scan harness sets by hand          | `scripts/deep-scan-workflow-contract.test.py` (`DELIVERY_WIRING`) |

The paths that do not exist are listed under `none` in `index.json`, and no fixture covers them. A local `agent-kit stage audit` or `agent-kit deep-scan` writes nothing to GitHub, so it is out of scope.

## Updating them

- **A parser changed.** `index.json` records the blob id of `publish-draft-advisory.sh` and `audit.mjs` that every fixture was recorded against, and a test fails when either file's bytes change. Run the suites above. For each result that changed, update the record and say why in the pull request. Then set the new id from `git hash-object <file>`. Nothing changes silently.
- **A reusable workflow's surface changed.** Update `workflow-call-surface.json` in the same pull request, and say why: every Consumer's Caller passes these keys.
- **Adding to a report.** Add text, such as a marker, to a copy of the report in the test. Never remove or replace a line the format requires: each fixture stays a complete report.
