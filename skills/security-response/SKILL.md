---
name: security-response
description: Run a maintainer's response to private draft security advisories as a Security Response Run, a private local board that tracks and resumes the work; reconcile the run against GitHub and git, prioritize next work, run triage, and coordinate guarded remediation when explicitly authorized.
argument-hint: "status | next | triage <target> | fix <target> | reconcile | record <what> | close"
user-invocable: true
disable-model-invocation: true
metadata:
  agent-kit-scope: user
---

# Security response

Drives the backlog and remediation of security findings as a Security Response Run: one pass of the maintainer's response to every open draft security advisory, kept in a private local board with one row per concept id.

This skill is portable and does not include product-specific playbooks, threat packs, or ledgers. Consumers provide those assets.

Requires the `security-finding-triage` skill, installed alongside this one: `triage` mode runs it.

Requires Node 22 or later and `git`: every mode runs `response-source.mjs`, beside this file, at its start, to check the reporting policy ([RUN.md](RUN.md#the-response-script)). Without `node` on `PATH`, every mode stops at the start with one fixed line, and writes nothing ([RUN.md](RUN.md#at-the-start-of-each-mode)).

The run folder, the board and the states: [RUN.md](RUN.md). Load it before any mode.

## Modes

A `<target>` is a concept id or a `GHSA:F<n>`; `fix` also takes `next`.

- `status`: prints the board ([RUN.md](RUN.md#board)) in the local terminal
- `next`: recommend one prioritized next action. Once every row and every advisory is final, it recommends `close` ([RUN.md](RUN.md#closable)), and nothing closes on its own. Where the reporting policy is confidential or cannot be checked, or the board holds a confidential row, it recommends `close` only on the conditions of [RUN.md](RUN.md#closing-with-confidential-rows)
- `triage <target>`: run evidence-first triage for one finding with the `security-finding-triage` skill, and land its outcome on the board ([RUN.md](RUN.md#landing-a-triage-outcome)); for a confidential row it lands nothing, and previews Response records ([RUN.md](RUN.md#each-mode-and-record-form))
- `fix <target>`: only with explicit authorization; implement and validate fix. Opening the fix pull request on the private fork (or, for a `below-floor` row, an ordinary public pull request on the repository) moves the row to `fix PR open`, with the PR number in its Record ([RUN.md](RUN.md#what-each-transition-records)); for a confidential row it previews a `fork-pr` record instead ([RUN.md](RUN.md#each-mode-and-record-form)). A row found in triage and confirmed at Medium or above needs a draft advisory first ([RUN.md](RUN.md#found-in-triage))
- `reconcile`: reconcile only ([RUN.md](RUN.md#reconcile)): check the run against GitHub and git, and do nothing else
- `record <what>`: land a human step from a closed set, and verify whatever the run can ([RUN.md](RUN.md#record)); after `record approve`, publish, close or request a CVE for an advisory through `gh api` ([Advisory actions](#advisory-actions))
- `close`: once every row and every advisory is final, write the findings ledger through one public pull request the human merges, and close the run ([RUN.md](RUN.md#close-and-the-findings-ledger)); where the reporting policy is confidential or cannot be checked, or the board holds a confidential row, only on the conditions of [RUN.md](RUN.md#closing-with-confidential-rows)

## The run

Every mode starts by opening or resuming the Security Response Run, as [RUN.md](RUN.md#open-resume-or-nothing-to-respond-to) says: an open run is resumed; with none open and draft advisories present, a run is opened; with no drafts and no open run, the skill reports "nothing to respond to" and writes nothing. There are no `open` or `resume` modes. Where the reporting policy is confidential, or cannot be read, opening and "nothing to respond to" differ ([RUN.md](RUN.md#opening-with-a-confidential-policy)).

Reconcile is step one of every mode: once the run is opened or resumed, check it against GitHub and git, as [RUN.md](RUN.md#reconcile) says, before the mode does its own work.

Where Confidential delivery is in force, findings also come from Report issues on the Reporting destination, as confidential rows, and each mode and `record` form differs for them ([RUN.md](RUN.md#confidential-rows)): the run reads the destination only through `response-source.mjs`, and writes a Response record only after a person approves its exact preview.

Before the first write of a run, pass the ignore gate in [RUN.md](RUN.md#where-the-run-folder-lives): if `tmp/security-response/` is not ignored, offer the `.gitignore` line and write nothing without a yes.

This skill is the only writer of the run folder. Each change to the board is logged in `activity.md`.

## Advisory actions

The run publishes, closes, or requests a CVE for an advisory only after `record approve` for that action, and only once the advisory passes its gate in [RUN.md](RUN.md#advisory-actions). Each is one `gh api` call, made with the human's own `gh` login (the `repo` scope, or a fine-grained token with "Repository security advisories" write); there is no `gh` advisory command:

- Publish: `gh api --method PATCH repos/<owner>/<repo>/security-advisories/<GHSA-id> -f state=published`
- Close: `gh api --method PATCH repos/<owner>/<repo>/security-advisories/<GHSA-id> -f state=closed`
- Request a CVE: `gh api --method POST repos/<owner>/<repo>/security-advisories/<GHSA-id>/cve`

After each call, the run reads the advisory back and moves the board only on what it shows ([RUN.md](RUN.md#advisory-actions)).

`record approve close` takes a list of GHSAs, each named, with no wildcard: the human names every draft the run closes. A draft with no findings (a clean run, a format mismatch, a failed run, or another draft with no `F<n>`) is one advisories line with Rows `0 (<kind>)`, and its only final state is `closed` ([RUN.md](RUN.md#no-findings-advisories)).

## Guardrails

- Never expose advisory bodies, exploit steps, or secrets publicly. Nothing in the run folder leaves the machine, but for a Response record a person approved, which `submit` writes to the Reporting destination only.
- Prefer `concept-id` over report-local `F<n>` identifiers.
- `status`/`next`/`triage` do not authorize code fixes by default.
- The findings ledger is not edited before close: `triage` lands its outcome on the board, and triage's Proposed ledger row waits in `triage/<concept-id>.md`.
- `close` writes the findings ledger through one ledger PR the human merges: the ledger is never pushed to the default branch directly, and nothing private is copied into it.
- `fix` still requires safe reproducible evidence before implementation.
- Save each advisory to the run's `originals/` before any PATCH that rewrites it publicly.
- Never publish, close, or request a CVE for an advisory without `record approve` for that action, and never past its gate.
- Where Confidential delivery is in force, Response decisions follow [ADR 0077](https://github.com/mnaimfaizy/agent-kit/blob/main/docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md): the run writes each Response record only through `response-source.mjs`, in the order of [RUN.md](RUN.md#approval): `preview`, its whole output shown, the person's yes, the logged approval line, then one `submit`. No other command, no yes for several records, no yes for one digest used for another, and no `gh` call writes a record. An approval is never assumed from an earlier yes, a mode's start or a triage outcome.
- A confidential source the run cannot read moves no confidential row, and the run does not close on it ([RUN.md](RUN.md#when-a-source-cannot-be-read)).
- `preview`'s output, `confidential/findings/`, the drafts and the board stay local: never in a commit, a pull request, the findings ledger or a log ([RUN.md](RUN.md#what-stays-local)).
- No audit path delivers a Report issue yet, and `response-source.mjs` has met only a fake API.
- Each advisory call, made with the human's own `gh` login, is attributed to that account, not to a person ([ADR 0077](https://github.com/mnaimfaizy/agent-kit/blob/main/docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)).

## Flow

1. Open or resume the run ([The run](#the-run)), and check the default branch's tip for the board header.
2. Reconcile the run against GitHub and git ([RUN.md](RUN.md#reconcile)).
3. Prioritize based on evidence, impact, exposure, and blast radius.
4. Triage to confirm or reject before fixing.
5. If authorized and reproducible, implement a minimal root-cause fix and validate it.
6. Update the board, log the change in `activity.md`, and report with public-safe wording.
