# Fix CI design

Why the skill is shaped the way it is. It carries this file so its rules keep their reasons in any repository it is copied into.

## Boundary

The skill answers one question: _why did this CI result fail, how sure are we, and what should a person do next?_

- **Portable.** The scripts import only Node built-ins and each other. It needs a GitHub remote and `gh`, nothing else: no Factory, no policy file.
- **Not unattended repair.** Hosted repair needs a trusted policy, a scope and a budget, which a hosted workflow holds. This skill diagnoses anywhere, and corrects only on a person's explicit request.
- **Not the monitor.** Watching runs and tracking incidents are separate; this runs when someone asks.

## Diagnosis only

`diagnose.mjs` makes GitHub GET requests through `gh api` and writes one file in the folder it is given. `report.mjs` only reads. Nothing in the skill starts a model, so no escalation is possible by construction; a host that adds a model supplies `diagnosis.json` and `report.mjs` still checks it.

## Metadata only, so never high confidence

Only GitHub Actions runs are read; a check run or commit status from another CI app is listed as a gap, not guessed at. Logs are hostile input, and sanitising them is a trusted step the host owns. Without them a cause is a guess from names and conclusions, so `report.mjs` refuses `high` and every gap stays in the report. An absent gap is a claim.

## One target, or ask

An explicit run or pull request is trusted as named. Without one, the open pull requests whose head branch matches the checkout are the candidates; two or more is `ambiguous` and the skill stops rather than pick, since a fork can reuse any branch name.

## Forks

A fork's job and step names are chosen by its author, and its logs and secrets are out of reach. The evidence says `fork`, and the comment says so.

## The agent's words are escaped

The comment is rendered by a script: free text cannot add a marker, mention anyone or render an image whose URL GitHub fetches.

## Suggest and correct are opt-in and local

Nothing about diagnosis changes: `diagnose.mjs` and `report.mjs` stay write-free, and a copy of this skill does nothing new until someone runs `correct.mjs`.

- **Three steps, one scratch checkout.** Reproduction, correction and verification run in a detached worktree of `HEAD` under `--dir`, in a folder the run creates and is the only one it removes, with ignored files cleared between steps so verification sees only what the patch carries. A person's uncommitted edits are neither tested nor changed, and the proposal says so in `verifiedOn`.
- **No reproduction, no correction.** A check that passes on `HEAD` ends the run as `unreproducible`; the fix command never runs.
- **The patch is judged before it runs.** `rules.mjs` rejects what weakens verification or widens scope and asks about what changes an expectation. It is this skill's own, smaller rule set: a Portable skill imports only Node built-ins, so it cannot share the hosted verifier's code. A hosted recovery applies that verifier on top.
- **Approval is for one patch.** `--approve` takes the SHA-256 of the exact patch, so a changed patch needs a new approval, and no approval overrides a rejection.
- **The status is the one observed.** `proposal.json` records each command's exit code. A patch whose checks still fail is `unverified` and is not applied.
- **One write, last.** `correct` applies a verified, in-scope patch with `git apply` and only if no file in it has uncommitted edits. It never stages, commits, stashes or pushes. Publication stays with a person or trusted infrastructure.
- **Commands get no tokens.** They run with `PATH`, `HOME` and `CI` only, so a repository script cannot read the person's credentials. They still run with the person's file and network access: only run commands from the repository's own instructions.
