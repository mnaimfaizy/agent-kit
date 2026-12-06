# The Factory's security Stage

The security Stage audits every new head of a task's pull request, and its result becomes the `factory/security` commit status, the third **Stage check**. It runs on every tier. The audit's findings go only to a private draft advisory: the status says one of two things, and nothing public says more. Once `factory/qa` and `factory/security` both pass on the head, the Dispatcher moves `factory:checking` to `factory:ready-to-merge`, or back to `factory:building` when either fails. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0026](../adr/0026-every-github-write-is-a-trusted-step-working-from-the-stage-result.md), [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md). The review Stage, whose pattern this follows, is in [review.md](review.md), QA in [qa.md](qa.md); the audit itself is in [security-audit.md](../security-audit.md). Vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

## How a head is audited

1. The `factory-security` Caller has four jobs:
   - **`target`** finds the open pull request of the task's newest build Attempt (`factory/<issue>/attempt-<n>`, from this repository) and its head and base.
   - **`start`** writes `factory/security` as `pending` on that head.
   - **`security`** wraps today's audit, `security-audit-reusable.yml`, with `factory: true`, in `pr` mode on that pull request. The agent runs with no advisory token, as it always does, and a trusted step files the report as a **private draft advisory**.
   - **`check`** runs whatever `security` did. It writes the Stage check from two things only: the audit job's result, and the reusable's `result` output, one word, `clean` or `held`.
   - **The harness** must be one the Launcher runs for this audit: with `factory: true` the reusable refuses a harness on claude-code-action (`claude-code` outside Agent-kit's own repository) before the agent starts. Both engines read `AGENT_KIT_FACTORY_SECURITY_HARNESS` alone, and ignore `AGENT_KIT_SECURITY_AUDIT_HARNESS` and `AGENT_KIT_HARNESS`, including the `claude-code` value `init` may set. They default differently, on purpose. The Workflow engine's Caller defaults to `codex`, because its `claude-code` runs on claude-code-action, which cannot enforce the Launcher's limits. The Orchestrate engine defaults to `claude-code`, because it runs the audit through the Launcher whichever harness it is, and `claude-code` is at `tried` for the security audit. Set `AGENT_KIT_FACTORY_SECURITY_HARNESS` to change it: on the Orchestrate engine, set it in the environment of the machine running `factory run`. Only `claude-code` and `codex` run this audit; any other value is refused before the agent starts, and the message names `AGENT_KIT_FACTORY_SECURITY_HARNESS` ([which harness runs each Stage](../harnesses.md#which-harness-runs-each-stage)).
2. Every new head starts with no Stage check, because a status belongs to one commit. A fix push is audited again.

The jobs that write the status hold `statuses: write` and run no agent. The reusable gains no permission.

## What may appear in public

The description of a result is exactly one of two strings. A fixture holds it.

| Input                                                                                  | `factory/security`                 |
| -------------------------------------------------------------------------------------- | ---------------------------------- |
| the Stage has started                                                                  | `pending`, "security started"      |
| the audit job succeeded and its `result` is exactly `clean`                            | `success`, "passed"                |
| anything else: findings, a failed, cancelled or skipped audit, a missing or odd result | `failure`, "held for a maintainer" |

There is no count, severity or link in the text, and no input to it reaches the text: the function (`cli/src/factory/checks/security.mjs`) picks one of two constants. An audit that cannot run for a reason outside the refusal list below is held like one that found something, so the two cannot be told apart on the head: a hold is the safe side, and a person reads the advisory (or the failed run) to see which it was. A refused audit is the exception and writes `error`: a refusal before the Launcher starts, for a reason only a maintainer can fix (the harness's model credential missing, an advisories token that is missing or cannot write advisories, a Threat pack missing from the default branch, a harness not wired). The check then says so in a fixed description (`needs secret <name>`, `needs advisories token`, `needs threat pack`, `harness <name> not wired`), and the sweep [pauses the task](pause.md#a-stage-refused-before-it-starts) instead of retrying, with no Attempt. Its fixtures are `scripts/fixtures/factory/security/`.

With `factory: true` the reusable also keeps findings out of everything else that is public:

- It posts **no comment** with a count: neither the counts-only pull request comment nor the Launcher path's status comment.
- It prints **no report metadata** to the job log: not the finding count, the maximum severity, the final line the agent printed, nor the publisher script's own summary (its standard output goes to `/dev/null`; its outputs travel through `GITHUB_OUTPUT`).
- Its `result` output is a bare verdict. It is `clean` only when the agent completed, the report was filed as a private draft advisory, the finding count is exactly `0` and the report's header matched its headings. Anything else, a count it could not read included, is `held`. The count itself is never an output.
- An email notice, if the Consumer turns `notify_email` on, still goes by the audit's own rules, and the Caller leaves it off.

Everything else about the audit is as it was: the same instructions, hook and read confinement, and the same private delivery.

## The trusted steps

`cli/src/factory/security/command.mjs`, bundled into `.github/agent-factory/sweep.mjs`, holds the Caller's three trusted steps: `security-target`, `security-start` and `security-check`. They write through the shared writer in `cli/src/factory/checks/stage-check.mjs`, which refuses anything but a valid check, with the job's `GITHUB_TOKEN`, so the creator is the Workflow engine's identity (`github-actions[bot]`). `security-check` reads its inputs from the environment (`AUDIT_JOB_RESULT`, `AUDIT_RESULT`, and the reusable's `refused` output as `--refused`) and prints only `state=`.

## What the sweep does now

| The issue                                                                                     | The sweep                                                                                                                                                    |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `factory:checking`, the engine's `factory/qa` is `success` and `factory/security` is `passed` | Moves to `factory:ready-to-merge`.                                                                                                                           |
| the same, either check a `failure` by the engine                                              | Posts a note that names the Stage and no finding, writes a build Claim, moves to `factory:building` and starts `factory-build` with the next Attempt number. |
| the same, with the Attempts used up (`max_attempts`)                                          | Posts the note, then moves to `factory:needs-decision`.                                                                                                      |
| a Stage with no check, a `pending` or an `error` check, and no live Claim of its own          | Writes that Stage's Claim and starts `factory-qa` or `factory-security`, as below.                                                                           |
| the same, with the Stage's Claim live                                                         | Waits.                                                                                                                                                       |
| `factory:checking` with no open pull request on the newest build Attempt's branch             | Left alone, with a notice.                                                                                                                                   |

Both checks are read from the **pull request's current head**, and only when the engine created them (the same creator check as [the review Stage](review.md#what-the-sweep-does-now)). A pass on an older head, and a pass from anyone else, count for nothing: a head with no checks of its own has both Stages started. A security `success` counts only when its description is exactly `passed` (or `passed` with the carry-over suffix, ` (carried from <sha7>)`); QA's `passed; held <n>` is a pass too, and the held count is the merge gate's to read.

A failed check is one failed Attempt of the task, counted with the failed builds and reviews against `max_attempts`. The note carries a marker (`<!-- factory:check-failed stage=<qa|security> head=<sha> -->`), written once per head and Stage; the sweep counts the heads it names, so a check that keeps failing cannot send the task round again for ever. The security note says only that the Stage held the pull request, and that if it found anything, that is in the private draft advisory only: it does not say an advisory exists, because an audit that could not run filed none.

## Known limits of this slice

- Its limits (`limits.security`) come from the `target` job as `factory_flags`, a fired one is one failed Attempt, and its release comment carries the proxy's tokens (never a count or severity of findings): [limits](limits.md).
- **The sweep starts `factory-qa` and `factory-security` from `factory:checking`**, each under its own Claim (`limits.qa` and `limits.security` set its expiry; the read-back compares only Claims of the same Stage, so the two Claims made in one sweep do not race each other: [the Dispatcher](dispatcher.md)), unless a live Claim for that Stage stands or its check on the current head has answered. A new head starts both again. An expired Claim is cancelled and released `expired`; an `error` check newer than the live Claim releases it `error` and the Stage starts again (free the first time in a row); a Stage that has run `max_attempts` times without a result sends the task to `factory:needs-decision` with a Decision Request ([attempts](attempts.md)). When one check fails while the other Stage still runs, the sweep cancels that run and releases its Claim `stopped`, which is never an Attempt.
- **QA declares, and holds** ([qa](qa.md)): `factory-qa` posts a QA Report as the engine, so the QA check passes (`passed`, or `passed; held 1` for a person to clear) and no longer stops a task at `checking`.
- A `factory/qa` or `factory/security` check that is `error` (or a `target` job that finds no pull request, so no check is written) is neither a pass nor a failure: its Claim is released `error` and the Stage starts again, as above. The exception is an `error` whose fixed description is a [refusal](pause.md#a-stage-refused-before-it-starts) (`needs secret <name>`, `needs advisories token`, `needs threat pack`, `harness <name> not wired`), written after the live Claim by the engine: the task is paused with `factory:paused`, one comment, the Claim released `paused`, and no Attempt.
- A held security check sends the task back to `factory:building`, as the state table says, and it does so for an audit that could not run for a reason outside the refusal list too (an unexpected probe answer, a failed step). That is still held and counts an Attempt, until `max_attempts` sends the task to `factory:needs-decision`. A refused audit (a missing advisories token or Threat pack, a missing credential, a harness not wired) is not held: it writes `error` and pauses the task, with no Attempt.
- On this engine the creator alone cannot tell the trusted step from another workflow of the Consumer's own that holds `statuses: write` ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md), Consequences).
- The `result` output tells a clean audit from a held one to anyone who can read the run, as the status does. It tells no more.
- The `factory-security` Caller has not run on GitHub: the Callers' contract suite and the bundle test hold its shape, and a real task reaching `ready-to-merge` is checked live once the integration branch merges.
- The audit's setup is the Consumer's: a threat pack (`security/threat-model.md`, `security/findings-ledger.md`) and the `AGENT_KIT_ADVISORIES_TOKEN` secret. Without the secret the audit cannot file its advisory, and without the pack on the default branch it cannot run: both are refusals, so the task pauses ([a Stage refused before it starts](pause.md#a-stage-refused-before-it-starts)). The reusable reads the pack through the API from the default branch before any pull request code is checked out, never from the pull request head. `agent-kit doctor` reports it as a required secret for a Caller with `factory: true`, and `factory setup` and the wizard list it as still to set ([what is checked where](setup.md#what-is-checked-where)).
- **On the Orchestrate engine** the engine builds the brief itself and files the draft advisory with its own `AGENT_KIT_GITHUB_TOKEN`, which needs the Repository security advisories permission ([the PAT's permissions](setup.md#the-pats-permissions)); no `AGENT_KIT_ADVISORIES_TOKEN` is used. The Threat pack is still the Consumer's to add. See [the engine's security audit paragraph](engine.md).

## Where it lives

| Part                             | File                                                                                                                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Stage check, from the result | `cli/src/factory/checks/security.mjs`                                                                                                                                                   |
| The shared writer and reader     | `cli/src/factory/checks/stage-check.mjs`                                                                                                                                                |
| The trusted steps                | `cli/src/factory/security/command.mjs`, bundled into `.github/agent-factory/sweep.mjs`                                                                                                  |
| The sweep's moves                | `cli/src/factory/sweep/sweep-core.mjs`                                                                                                                                                  |
| The Callers                      | `examples/factory/factory-security.yml`, `.github/workflows/factory-security.yml`                                                                                                       |
| The reusable's Factory path      | `.github/workflows/security-audit-reusable.yml` (`factory`, `result`)                                                                                                                   |
| Tests                            | `scripts/factory-check-security.test.mjs`, `scripts/factory-security-command.test.mjs`, `scripts/factory-security-workflow-contract.test.py`, `scripts/security-audit-contract.test.py` |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
