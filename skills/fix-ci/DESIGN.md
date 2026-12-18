# Fix CI design

Why the skill is shaped the way it is. It carries this file so its rules keep their reasons in any repository it is copied into.

## Boundary

The skill answers one question: _why did this CI result fail, how sure are we, and what should a person do next?_

- **Portable.** The scripts import only Node built-ins and each other. It needs a GitHub remote and `gh`, nothing else: no Factory, no policy file.
- **Not a repair.** Repair needs a trusted policy, a scope and a budget, which a hosted workflow holds. This skill is the part that is safe anywhere.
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
