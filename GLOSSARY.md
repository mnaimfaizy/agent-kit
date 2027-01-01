# Agent-kit

A versioned kit of portable agent skills and reusable GitHub Actions flows that Consumer repositories adopt by tag. The Consumer keeps everything product-specific.

## Language

### Parties

**Agent-kit**:
This repository and its tagged releases, adopted as one unit.
_Avoid_: the kit library, framework

**Consumer**:
A repository that adopts Agent-kit by pinning its reusable workflows and copying its skills from the same tag.
_Avoid_: client, user repo, downstream

**Skill installer**:
Someone who installs individual Portable skills without adopting the rest of Agent-kit; not a Consumer.
_Avoid_: skill user, standalone Consumer

**Reference Consumer**:
The Consumer (Issuebridge) whose target state defines what a complete adoption looks like.
_Avoid_: demo repo, sample

**Caller**:
A workflow file in a Consumer that invokes an Agent-kit reusable workflow and owns its triggers, gates, and secrets.
_Avoid_: wrapper, trigger workflow

### What ships

**First-class flow**:
A supported end-to-end automation shipped as reusable workflows plus their prompts and helpers: security audit, plan → implement → review, a **Conflict resolution** of a pull request, or the weekly comment audit.
_Avoid_: pipeline (alone), feature

**Agent flow**:
The First-class flow plan → implement → review, behind one master Kill switch. Not the security audit or Review response, though agents run those too.
_Avoid_: pipeline, agent pipeline

**Stage**:
One agent run with its own harness, model and effort (and, in a First-class flow, its own Kill switch). In a First-class flow the Stages are plan, implement, review, review response, security audit and resolve.
_Avoid_: step, phase, pipeline

<!-- generated:factory-stages -->

Factory Stages are `plan`, `build`, `review`, `review-respond`, `qa`, `security`, `resolve` and `ci-repair`.

<!-- /generated:factory-stages -->

**Launcher**:
What starts a Stage on its harness, hands the agent its brief, and collects the result; one Launcher serves every harness, in CI and on a maintainer's machine alike.
_Avoid_: runner, wrapper, action

**Harness adapter**:
What tells the Launcher how to install, start and stop one harness, and which model credential and model API that harness uses; the kit ships one for each harness it supports.
_Avoid_: provider (a provider is the model API), driver (a driver is the sandbox runtime), plugin

**Custom harness**:
A harness the kit ships no Harness adapter for, which a Consumer describes in a file of their own and selects for a Stage by name; it starts at the documented Support Level.
_Avoid_: third-party harness, plugin harness

**Harness image**:
The image the kit publishes for one harness, holding that harness at its pinned version; what the contract tests ran against is what a Stage runs.
_Avoid_: agent image, CLI image, toolbox image

**Stub model**:
A scripted stand-in for a model API, which the kit runs behind the model proxy to have a real harness attempt a breach of each Guard: it answers with fixed shell commands, so a run needs no key and goes the same way each time.
_Avoid_: mock model, fake model, test double

**Sandbox image**:
The image a Stage's sandbox starts from: the kit's own by default, or one a Consumer names to bring their project's toolchain.
_Avoid_: base image, runner image, container image

**Setup container**:
The container from the Sandbox image where a Stage's `setup_commands` run, removed with every process in it before the agent's fresh container starts from the same image. Only the workspace and the paths the Caller names in `setup_paths` cross to the agent's container ([ADR 0047](docs/adr/0047-setup-runs-in-a-container-of-its-own-and-the-agent-starts-in-a-fresh-one.md)).
_Avoid_: setup sandbox, build container

**Guard**:
An outcome a Stage requires of whatever runs it, stated without naming how it is reached, such as "reads stay in the workspace" or "the agent holds no GitHub write credential"; a harness that cannot reach every Guard a Stage requires is refused for that Stage.
_Avoid_: hook, confinement hook, restriction (a hook, a sandbox or a policy is a way to reach a Guard)

**Stage result**:
What leaves a Stage's sandbox for trusted code to read as data: the one file the agent writes where its brief says and, on a Stage that changes code, its commits; nothing the agent says in its own text is part of it.
_Avoid_: output, final message, response

**Proving run**:
A run on a harness whose Support Level is below what a Stage requires, made on purpose to record the evidence that raises the level: every Guard probed against a stub model on that exact harness and image, then the Stage itself on a real model, recorded under one run URL.
_Avoid_: trial run, test run, override

**Portable skill**:
An agent skill vendored in Agent-kit, with its source in `skills/<name>/`, that a Consumer copies unchanged into `.agents/skills/` and links from the skill folder of each other Harness it picks (`.claude/skills/` for Claude Code), and that a Skill installer may install on its own.
_Avoid_: kit skill, core skill

**User-scope skill**:
A Portable skill that works from a user's own skills directory in any repository.
_Avoid_: global skill

**Repo-scope skill**:
A Portable skill that works only inside a repository holding its supporting files (repository files it cannot do its job without, not optional configuration), so it is installed into that repository and nowhere else.
_Avoid_: local skill, project skill

**Maintainer skill**:
An agent skill Agent-kit keeps for work on its own repository and never ships, so a Consumer never copies it and a Skill installer never offers it. It lives in `.agents/skills/<name>/` and declares `metadata.internal: true` ([ADR 0049](docs/adr/0049-portable-skills-live-in-skills-and-maintainer-skills-in-dot-agents-skills.md)).
_Avoid_: internal skill, repo skill, own skill

**Kit-owned path**:
A path a Consumer copies verbatim from one tag and replaces whole on upgrade; the Consumer never edits it.
_Avoid_: vendored files, kit folders

**Explainer Page**:
A self-contained HTML page, produced by the `explainer` Portable skill, that lets a named reader answer one question about a system from the page alone.
_Avoid_: design page, onboarding page

**Upstream Brief**:
A dated, cited report, produced by the `instruction-drift-audit` Portable skill, comparing a repository's own agent instructions to the official upstream documentation for the Ecosystems a human names. The skill's other terms (Ecosystem, Baseline, Horizon, Instruction Claim, Upstream Finding, Evidence, Upstream Opportunity, Incidental Observation) are defined in its [`DESIGN.md`](skills/instruction-drift-audit/DESIGN.md#glossary).
_Avoid_: upgrade plan, dependency audit

**Companion skill**:
A procedure skill (e.g. `implement`, `tdd`) that Agent-kit relies on but does not vendor; it comes from the **Companion library**.
_Avoid_: dependency skill, bundled skill

**Companion library**:
The external skills repository Companion skills come from; outside the Release line.

**Kit-owned runner**:
Agent-kit's shared code for opening and updating a pull request, run as `agent-kit pr open` in a local session and `sweep.mjs open-pr` in CI; it refuses a pull request that fails its checks ([ADR 0050](docs/adr/0050-pull-requests-go-through-one-kit-owned-runner.md)). It starts no agent and drives no Surface, so it is not a Launcher, an Executor or a Driver. Not a GitHub Actions runner, the machine a job runs on.
_Avoid_: runner (alone, before the full name has been said), pr-runner (the Pattern guide's shell skeleton, which a Consumer copies and edits), PR drafter (what writes the title and body)

**Pattern guide**:
A page under `docs/patterns/` plus a skeleton under `examples/patterns/` describing an agent workflow a Consumer sets up in its own repository; the Consumer copies and edits the skeleton, so it is never a Kit-owned path ([ADR 0012](docs/adr/0012-pattern-guides-are-docs-a-consumer-adapts.md)).
_Avoid_: playbook, template skill

**Copilot archive**:
An inert, restorable alternative runner for the First-class flows; never live alongside the Claude path.
_Avoid_: Copilot flow, second runner

**Release line**:
The SemVer tag sequence of Agent-kit, versioning every shipped file together.
_Avoid_: channel, track

**Candidate manifest**:
The one versioned record that names a candidate for a release, bound to one reviewed full commit and tree: the CLI archive's digest and expected contents, the Kit-owned paths, workflows, scripts, Node version and Harness image digests of that revision, and the inputs that built them. `scripts/candidate-manifest.mjs` builds it from the commit's Git objects ([The Candidate manifest builder](docs/design/candidate-manifest.md)); no release step runs it yet. A reviewer who did not build it approves it, which is decided but not yet built. It is evidence about its own revision and never qualifies a release by itself ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md)). Not a Host candidate, a hosted address a QA config lists.
_Avoid_: release candidate (that names the `rc` stage), candidate build

**Resolver region**:
A marked part of a workflow step's script whose text the CLI resolver, `scripts/cli-resolver.mjs`, writes and checks, while the rest of the file stays hand-written ([The CLI resolver](docs/design/cli-resolver.md)).
_Avoid_: Generated block (that term is for doc pages)

**Candidate admission**:
The file that records a person's approval of one Candidate manifest for named Resolver regions, until it expires or is revoked. In approved snapshot mode a region it does not name is held: its step installs nothing and exits 1. It is evidence of approval, never authority to publish ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 8).
_Avoid_: approval record, Release approval (a published release's approval)

**Host candidate approval**:
The file by which a person approves one Candidate manifest for one local host, for at most 14 days, until it expires or is revoked. It lies in the host's protected place with the manifest, names the verifier's commit, and qualifies nothing ([design](docs/design/host-package.md#the-approval)). The tool that reads it is built, and only the dormant local publication path calls it. It has nothing to do with a **Host candidate**, a hosted address a QA config lists.
_Avoid_: Candidate admission (a candidate's approval for Resolver regions), Release approval, host approval

**Prepare transformation**:
A difference between a candidate and its release-prepared commit that is exactly what `scripts/release.py prepare` makes of the candidate's file: a pin moved from the previous tag to the new one, or the README's Status line moved to the new stage, byte for byte and with the same mode. The changelog section and the release notes are not one, because a person writes them. `scripts/reconcile-release.mjs` checks each one ([Reconciling a release](docs/design/release-reconciliation.md)); no release step runs it. Every other difference must be explained ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md)).
_Avoid_: release change, version bump

**Qualification record**:
The record, decided but not yet built, that qualifies one exact release: bound to its release-prepared commit and tree, the tag the cut will create, the archive packed from that commit, each Harness image digest and each reusable workflow, it lists every required check and its result. It counts only once a reviewer who did not write the change verifies it and the maintainer accepts it; green CI or a provenance attestation never stands in for it ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md)).
_Avoid_: qualification report, green build

**Publication record**:
The record, linked to a Qualification record, that compares a published release with the qualified one: the tag and its commit, the published archive's digest and contents as a Consumer fetches them, the provenance result and the installation result. `scripts/reconcile-release.mjs` can write one ([Reconciling a release](docs/design/release-reconciliation.md)); no release step runs it, and none exists yet. It counts only once it is verified and accepted as a Qualification record is ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md)). Accepted, it is the evidence that a Release approval names, not the approval itself.
_Avoid_: release record, provenance, Release approval

**Release approval**:
The file by which the maintainer approves one published release for confidential use. It names the release's commit, the digests of its expected identity and of its accepted Publication record, and the verifier's commit and files, and it is `approved` or `withdrawn`. It travels with the files it names as an **approval set**, which is outside the CLI archive and is not a Kit-owned path. `scripts/release-approval.mjs` writes and checks one ([The Release approval](docs/design/release-approval.md)). The confidential audit workflow installs only what one names, and a second workflow compares a proposed set with the published one [before a merge](docs/design/release-approval.md#the-check-before-a-merge); no Caller uses either, and no approval exists. It grants no authority to publish.
_Avoid_: Candidate admission (a candidate's approval), Publication record (its evidence), release sign-off

**Qualification session**:
The maintainer's signed permission to try Confidential delivery for a short time with one exact version, before or after its publication. It names the version and its archive, one audit path, the source, the Reporting destination, the facts under test and a time window. It is decided and not built yet, and it qualifies no release ([ADR 0075 point 5](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#5-off-by-default)).
_Avoid_: test session, trial, preview session

### Gates and trust

**Kill switch**:
A Consumer-owned control that, when on, makes a First-class flow (the weekly comment audit among them), one Stage of it, or the Factory do nothing; the Factory's drains, starting nothing new while running Stages finish.
_Avoid_: feature flag, toggle

**Allowlist**:
The set of actors a Caller permits to trigger a First-class flow.
_Avoid_: whitelist, permitted users

**Trigger label**:
An issue/PR label that starts one stage of plan → implement → review, or a **Conflict resolution** of a pull request (`agent:resolve-conflicts`), and is consumed by that run.
_Avoid_: command label, action label

**Verified plan**:
A plan whose origin the Kit has verified. A Verified plan may still need clarification or approval before implementation.
_Avoid_: approved plan, plan comment

**Implementation eligibility**:
Whether the agent can complete the proposed work under the repository's current permissions. The outcomes are eligible, approval required, clarification required, split required and ineligible.
_Avoid_: plan validity, agent readiness

**Implementation approval**:
An authorised person's permission for an agent to carry out work within the scope of one revision of a Verified plan. A change to that scope requires fresh permission where approval applies.
_Avoid_: merge approval, blanket approval

**Plan header**:
The structured part of a Verified plan that records the Risk tier, Allowed paths, test plan and any questions or proposed split.
_Avoid_: plan metadata, front matter

**Allowed paths**:
The files and directories a Verified plan puts in scope for implementation. Repository permissions still apply within that scope.
_Avoid_: touch list, file list

**Implementation outcome**:
How much of the requested work the agent delivered and whether it could finish. The outcomes are complete, partial, blocked and failed.
_Avoid_: implementation eligibility, run status

**Implementation checkpoint**:
Validated, in-scope work saved when implementation pauses. It can be reused if it still fits the current plan and permissions.
_Avoid_: partial delivery, saved session

**Merge eligibility**:
Whether a particular revision of a pull request meets the repository's conditions for merging and who may merge it.
_Avoid_: implementation eligibility, merge readiness

**Risk tier**:
The assessed risk of a change, `low`, `medium` or `high`. The initial tier is the higher of the planner's proposal and the repository's assessment of the proposed scope, and automation may only raise it.
_Avoid_: risk level, severity

**Reversibility**:
Whether reverting a merged change is sufficient to undo its effects, including those outside the repository. A change of any Risk tier can leave effects that require separate recovery.
_Avoid_: rollback difficulty

**Maintainer brief**:
An issue comment starting with `<!-- agent-kit-brief -->`, written by a login the Caller lists in `trusted_spec_authors`; review's Spec source when the issue has no Verified plan.
_Avoid_: triage comment, spec comment

**Threat pack**:
The Consumer-owned threat model and findings ledger the security audit reads.
_Avoid_: security config, threat files

**Scan recipe**:
The Consumer-owned file that tells a Deep scan how to build, start and seed the repository's own app and what it may probe; it sits beside the Threat pack, not in it.
_Avoid_: deep scan config, sandbox config

**Public-log rule**:
Security finding bodies never appear in Actions logs, artifacts, or public issue/PR text.

**Private delivery**:
Handing security finding text only to a draft GitHub Security Advisory (plus optional email). A Fix pass patch is not finding text.
_Avoid_: report upload, publishing findings

**Confidential delivery**:
A security audit delivery path, not yet built, that a Consumer would turn on. Where it is in force, every audit execution must leave a minimal record in the Consumer's Reporting destination, an audit with findings to act on adds its one report-level record, and a delivery counts only once read back from there. It is separate from Private delivery, not a wider meaning of it ([ADR 0075](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md)). The one exception is an execution whose Execution facts or stored admission cannot be had; it counts as undelivered ([ADR 0075](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 2).
_Avoid_: private reporting, private delivery

**Reporting destination**:
The private place, owned by one Consumer and used only for Confidential delivery, that holds its records, readable only within the Consumer's approved boundary. It is not a Sink: it holds confidential report detail, never Run Records. It also holds the Response decisions about the findings it holds ([ADR 0077](docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)): the `security-response` skill writes each as a Response record only after a person approves it ([RUN.md](skills/security-response/RUN.md#confidential-rows)). No audit path delivers a Report issue yet, and the skill has met only a fake API.
_Avoid_: Sink, report sink, advisory

**Deep scan**:
A `security-audit` run that also builds, runs and probes the repository's own code inside a sandbox, to reproduce its findings and find more along the Threat pack's attack paths.
_Avoid_: pen test, dynamic audit, DAST

**Verification run**:
A confirm-only Deep scan, run locally with `agent-kit deep-scan --verify <file> --ref <ref>` on the maintainer's own branch or a reviewed branch of the advisory's private fork, that re-attempts the Reproduction of known findings to check whether a fix holds. The finding file goes into the sandbox with the agent's brief, after the network cut; its report never leaves the machine.
_Avoid_: retest, regression scan

**Reproduction**:
Confirming a security finding by triggering it in a running copy of the code inside a sandbox. It is recorded as an observation, never as a runnable recipe.
_Avoid_: PoC, exploit

**Concept id**:
The kebab-case name of one security finding, used across advisories, the Security Response Run, and the findings ledger. It is provisional until triage, and stable from then on.
_Avoid_: F-number, finding id

**Audit payload**:
One versioned, typed form of a security audit's result: its Audit envelope, unchanged, and the report an input adapter read from the agent's Markdown report or from a structured input. A refusal names only the part that failed and why. Every Concept id in it stays provisional. It is built, and nothing calls it yet ([design](docs/design/audit-payload.md)).
_Avoid_: Execution record, audit result, report JSON

**Audit envelope**:
The facts the host knows about one audit run, filled in from its own state and never from anything the agent wrote: the audited repository, the mode, the head and base, how the run ended, and the size, digest and format of the report file it read.
_Avoid_: Execution record, run metadata, report header

**Execution identity**:
The authorised audit execution a Confidential delivery is bound to, built by the host from its own state and never from the report: the audited repository's numeric id, the mode, the head and base, and an opaque key for the execution. A repeated publish or a recovery keeps it; running the audit again gets a new one ([design](docs/design/audit-delivery.md)).
_Avoid_: Execution record, Run attempt identity, run id

**Execution facts**:
What the host records once, when an audit's job has ended and before the first publish: the Execution identity, the Reporting destination and key the run was admitted under, the run's id and attempt, the harness, the Kit version, the usage, and whether the job handed over a Sealed transfer, with its size and SHA-256, or nothing. It holds no reason the job reports. Every repeat and recovery is given the same facts; only the key may be corrected ([design](docs/design/confidential-publisher.md#the-execution-facts)).
_Avoid_: run metadata, job result

**Delivery identity**:
The digest of one Execution identity and one Reporting destination's numeric id. It leaves out the report's digest, so other content for the same delivery is refused as a conflict rather than delivered a second time. The one exception is a judgement that changed before anything was written: a transfer refused for good may replace any stored digest but the one for nothing handed over with the same facts, in practice that of a transfer that opened, and an opened transfer the one for its refusal with the same facts, both only before a write may have been sent ([design](docs/design/audit-delivery.md#one-kind-of-replacement-and-the-call-that-only-looks)).
_Avoid_: delivery id, advisory id

**Delivery checkpoint**:
The stored state of one Delivery identity, changed only by a conditional write on its revision: each part planned, intended or confirmed, the holder and its lease, the attempts, and the receipt once verified. It holds the digest and part list but never the report. A part it holds as intended is never created again.
_Avoid_: Implementation checkpoint, Claim, delivery log

**Checkpoint folder**:
The local folder that holds the Delivery checkpoints of the Confidential delivery publisher, one file for each revision, created once under an exclusive name and never changed. It is a real folder of the running user's, on one local file system, with no link or `.git` entry at or above it. A new or lost folder is a new store, and the delivery falls back to the destination's own reconciliation ([design](docs/design/confidential-publisher.md)).
_Avoid_: checkpoint store, state folder

**Delivery receipt**:
The minimal result of a Confidential delivery, issued only after every record was read back from the Reporting destination and a destination check after that read-back passed, and only for a valid result or an opened incomplete run. An execution with no valid result has its Execution entry and no receipt. It holds the Delivery identity, the Execution identity, the destination id and the time, and nothing from the report.
_Avoid_: receipt of an API call, acknowledgement

**Delivery recovery**:
Sending an undelivered report again from its original sealed bytes, inside its Recovery window, with no model call and no new audit. A person starts it for one execution. It is decided and not built yet ([ADR 0075 point 4](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit)).
_Avoid_: recovery alone (CI recovery uses the word too), retry, rerun, redelivery

**Recovery window**:
The time after the seal in which a Delivery recovery may open a sealed report: 72 hours, or what the reporting policy sets, from 1 to 96 hours. It is decided and not built yet ([ADR 0075 point 4](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit)).
_Avoid_: retention, grace period

**Recovery run**:
On the Workflow engine, the run that a person starts on the default branch for one Delivery recovery or one Closing decision. A repeated attempt of the audit's run is never one. It is decided and not built yet ([ADR 0075 point 4](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit)).
_Avoid_: re-run, retry, second run

**Hand-over values**:
The few values that the audit's job keeps beside the sealed report on the Workflow engine, so that a Recovery run can write the Execution facts when the publication job left none. None tells how the audit ended. They are decided and not built yet ([ADR 0075 point 2](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#2-delivery-is-mandatory-and-a-receipt-needs-read-back)).
_Avoid_: Execution facts (what the publisher reads), hand-over (the file inside the sandbox)

**Closing decision**:
A person's recorded decision to give up the delivery of one execution. The publisher writes it to the Reporting destination and names an Approved operator account. It gives no receipt and no pass, and it ends no Delivery hold. It is decided and not built yet ([ADR 0075 point 4](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md#4-recovery-is-the-operators-and-it-never-reruns-the-audit)).
_Avoid_: Response decision (a decision about a finding), withdrawal, cancel

**Execution entry**:
The minimal record of one audit execution that a Confidential delivery writes to a GitHub Reporting destination, clean, incomplete, with findings or with no valid result alike: a file named by the Delivery identity, holding the run's source id, mode and revisions, the run, harness, Kit version and usage from the Execution facts, and its result: clean, a Report issue expected, or no valid result with its reason; and the completion, except where nothing was handed over or the transfer was refused. It holds no finding text, count or severity.
_Avoid_: execution record (a QA Plan's last section), audit log

**Report issue**:
The one confidential issue a Confidential delivery opens in a GitHub Reporting destination for an audit with findings to act on, holding all of its finding detail, its first line a marker naming the Delivery identity.
_Avoid_: advisory, finding issue

**Reporting eligibility**:
Whether one security audit run may use Confidential delivery, decided before any model or provider is called, from the reporting policy at the trusted commit, the run, the running Kit and a verified qualification. The outcomes are not in force (Private delivery, unchanged), admitted and refused, with the first failing reason. Not **Implementation eligibility** or **Merge eligibility**. Both Launchers check it on every audit and Deep scan path, from `.github/agent-kit/reporting-policy.json`, before any sandbox or model; with the build's stage dormant, every run that asks for Confidential delivery is refused ([design](docs/design/reporting-eligibility.md)).
_Avoid_: delivery eligibility, reporting readiness

**Reporting setup check**:
The check that a person starts from time to time to show the facts about a Consumer's own setup that Reporting eligibility requires. Its dated result counts for 30 days. It is decided and not built yet ([ADR 0075](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) points 3 and 5).
_Avoid_: setup (a Stage's own step), doctor, audit

**Start proof**:
What shows that the Kit's own confidential workflow, started by the default branch's `factory-security.yml`, runs one security audit: an identity token GitHub signed for that run, whose audience binds the repository, the issue, the Claim, the head and the base. The Launcher and `agent-kit security start-check` check it, and only one that passes makes an audit a workflow's for **Reporting eligibility**. It does not show who dispatched the workflow. It is built, and only a workflow that no Caller uses asks for one ([design](docs/design/workflow-publication.md#the-start-proof)).
_Avoid_: start token (the token it is read from), run attribution

**Start record**:
The name of the job that the Factory's **Dispatcher** leaves in its own run for one security **Stage** it started under a confidential reporting policy: the **Claim**'s nonce, the started run's id, the head and the base. It is evidence about one start, not a store, and the tracker stays the only state. Not the **Start proof**, which shows what runs an audit and not who started it. It is built, and no sweep or gate reads it yet ([design](docs/design/workflow-publication.md#the-start-record)).
_Avoid_: start log, dispatch record, Run Record (a Stage's cost and result)

**Host run record**:
What the Orchestrate engine keeps on its own computer of one confidential security audit: the **Claim**'s execution, what its sandbox is made of, how the run ended, and whether anything of it is left. The engine writes it before each step it describes, so that a start after a kill can finish the run and hand it over once. It is private to the engine's account and is never uploaded. It is built, this build never admits such an audit, and no sweep or gate reads the record as evidence yet ([design](docs/design/local-publication.md#the-host-run-record)).
_Avoid_: Run Record (a Stage's cost and result), Start record, execution record

**Execution authority**:
The decision on whether the evidence a reader holds attributes one security result to an authorised, completed run of the security Stage for its Claim and head: not in force, progress, hold or refuse, with the first failing reason, and two facts kept apart, whether the result is attributed and whether its Delivery receipt counts for that run. Not the **Execution identity** it joins on, the **Delivery receipt** it judges, or the **Reporting eligibility** that says whether Confidential delivery is in force. It is built, and only **Security evidence** calls it ([design](docs/design/execution-authority.md)).
_Avoid_: Execution record (a QA Plan's last section), run attribution, writer proof

**Security evidence**:
The one answer to what the evidence of one security result says, where Confidential delivery is in force for it: not in force, wait, or judged with its attribution, its delivery and a result. A pass needs both **Execution authority**'s progress and the run reader's pass. It is built, and no sweep or gate asks it yet ([design](docs/design/security-evidence.md)).
_Avoid_: the security status (the commit status, which alone establishes no pass), attestation

**Sealed transfer**:
One audit subject and its Transfer record, padded to a fixed size and encrypted with the pinned age to the active key of the Transfer key set, so it can cross from the job that ran the audit to the one that publishes it. Only the publisher's context holds a key that opens it, and opening it checks the binding to the expected execution, destination and key. It does not show who sealed it. It is built, and used only by the dormant publisher, which only a workflow without a Caller calls, and by the Launcher's sealed audit, which this build never admits ([design](docs/design/audit-transfer.md)).
_Avoid_: encrypted artifact, sealed report

**Transfer record**:
What a Sealed transfer binds its subject to: the Execution identity, the Reporting destination's id, the sealing key's id, an expiry, and the subject's kind and digest.
_Avoid_: transfer metadata, envelope (the Audit envelope)

**Transfer key set**:
The Consumer's public keys for Sealed transfers, each with an id, a post-quantum age recipient and a state: active (at most one), retiring until a set time, or revoked. It is the reporting policy's `transfer_keys`, required where the policy asks for Confidential delivery. A set with no active key is still a valid policy, and Reporting eligibility refuses every run under it. It holds no secret identity, which only the publisher's context holds.
_Avoid_: keyring, reporting credential

**Medium floor**:
The severity below which a confirmed security finding gets hardening rather than an advisory.

**Introduced finding**:
A security finding that is exploitable on a pull request's head but not on its base, including code the pull request makes reachable. It is fixed in that pull request by a Fix pass where the harness has earned one or on a Proving run, and its draft advisory is still filed, marked fixed once the fix is pushed; with no Fix pass it is advised and holds the pull request. Where Confidential delivery is in force, [ADR 0075](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) says what happens to it instead.
_Avoid_: regression, new finding, PR finding

**Pre-existing finding**:
A security finding already exploitable on a pull request's base. It goes to Private delivery and does not hold the pull request, unless the trusted verdict is missing from the trusted commit, where any finding holds. Where Confidential delivery is in force, [ADR 0075](docs/adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) says what happens to it instead.
_Avoid_: old finding, base finding

**Scope mode**:
How far an implementation run may reach, read from the **Implementation policy** on the default branch: `restricted` (the default) refuses every sensitive path, `supervised` publishes one under an **Implementation approval** that stood before the agent started, and `custom` does the same but only inside the policy's `scope_paths`. No mode permits secrets, `.git` or what runs on checkout.
_Avoid_: permission level, trust level

**Implementation policy**:
The file `.github/agent-kit/implementation.json`, read from the default branch's tip and never from the branch a plan changes, so a diff cannot approve its own policy. An absent file means `restricted`; an invalid one refuses every plan.
_Avoid_: scope config, approval file

**Fix pass**:
The security Stage's second pass on a pull request, which turns its own Introduced findings into a patch for that same pull request; only the patch leaves the sandbox.
_Avoid_: auto-fix, remediation, security fix Stage

**Security Response Run**:
One pass of a maintainer's response to every open draft security advisory, tracked in a private local board with one row per concept id, and closed by writing the findings ledger once every row and every advisory is final. Where Confidential delivery is in force, its decisions are Response decisions ([ADR 0077](docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)): the run reads them from the Reporting destination, and records each only after a person approves it ([RUN.md](skills/security-response/RUN.md#confidential-rows)); it has met only a fake API.
_Avoid_: security board, advisory run, triage session

**Response decision**:
A person's formal decision about a finding delivered by Confidential delivery: its evidence outcome, its severity, accepting a risk, recording a fix with no check behind it, or closing it. Who may author one and where it is kept: [ADR 0077](docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md). The skill records one only after a person approves it ([RUN.md](skills/security-response/RUN.md#confidential-rows)).
_Avoid_: triage outcome, approval, Verdict

**Approved operator account**:
A GitHub account the Consumer approves in trusted settings to author Response decisions and to give a Closing decision. It names an account, not the person using it ([ADR 0077](docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)).
_Avoid_: operator, approver, maintainer account

**Occurrence**:
One audit execution's report of a finding, kept in that finding's history in the Reporting destination ([ADR 0077](docs/adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)).
_Avoid_: instance, hit, duplicate

**Response record**:
One issue comment on a Report issue, written with an Approved operator account's own login, that holds one Response decision or one recorded fact (a fork pull request, a fix commit, a release tag or a CVE request). Its first line is a marker with its own id, the record it replaces and the Occurrences it covers. It counts only once read back, and only while its author is approved. The skill writes one only after a person approves it, and no audit path delivers a Report issue yet ([design](docs/design/response-records.md)).
_Avoid_: decision comment, response comment

### Manual QA

The `qa-plan` and `manual-qa` Portable skills; why they are two skills: [ADR 0003](docs/adr/0003-qa-is-two-skills-joined-by-a-copied-plan-format.md); how an autonomous `orchestrate` run follows them from a brief: [ADR 0032](docs/adr/0032-autonomous-qa-handover-nothing-asked-mid-run.md), which supersedes ADR 0013. Each skill's `DESIGN.md` ([`qa-plan`](skills/qa-plan/DESIGN.md#glossary), [`manual-qa`](skills/manual-qa/DESIGN.md#glossary)) carries the same definitions, word for word, so the skill keeps them when it is installed alone; `scripts/qa-glossary-contract.test.py` keeps the three the same.

**QA Plan**:
The Markdown file `qa-plan` writes for one pull request at one head, in the format its `ANATOMY.md` gives, carrying only the Residue and runnable from the plan alone.
_Avoid_: test plan, QA checklist

**Residue**:
The manual verification a passing CI run would not establish; the only thing a QA Plan's scenarios and its Review boxes cover.
_Avoid_: manual tests, remaining tests

**Review box**:
A box in a QA Plan's Sign-off checklist for a promise only reading can check, such as a doc's copy or a static file the app does not serve, naming what to read and what it must say. Never a scenario and never a PASS: a person reads it and ticks it.
_Avoid_: review scenario, doc check

**QA Account**:
A role's sign-in on a test system, with fixed public values derived from tracked source and a reserved-domain email (`*.test`), created by an idempotent seeder that refuses any non-local database. Never copied into a QA Plan.
_Avoid_: test user, demo account

**Scenario account**:
An account a QA Plan's scenario creates during a run, with values the tester chooses then. Never seeded, and never copied into a QA Plan or QA Report.
_Avoid_: created account, temp user, run account

**Fix scenario**:
A QA Plan scenario whose plan gives an **Expected before:** line, the defect the merge-base should show. On a `stack` target it runs Before, at the merge-base, and After, at the head; any other scenario, and every scenario on a `url` target, runs After only.
_Avoid_: bug scenario, regression scenario, fix flag

**Session**:
One signed-in identity in a QA Plan's scenario, with cookies and storage no other session shares; a scenario has one or more.
_Avoid_: profile, tab, browser context

**Cut**:
A step in a multi-session scenario whose Session is not the previous step's; the story moves to that Session there, and it shows that Session's own on-screen result before it moves on.
_Avoid_: handoff, switch, session change

**Scene**:
A run of consecutive steps in one Session, from the scenario's first step or a Cut up to the next Cut; a single-session scenario is one Scene.
_Avoid_: segment, chapter, act

**Title card**:
The full-frame board, one centred sentence from the plan, that opens each Scene in a scenario's MP4 and heads its steps in the Storyboard.
_Avoid_: intro board, slate, caption

**Story**:
A QA Plan scenario's field giving one sentence per Scene, in order and in the product's own words; each sentence opens its Scene on a Title card in the MP4 and heads that Scene's steps in the Storyboard.
_Avoid_: narrative, script, synopsis

**Surface**:
What a scenario drives (`web`, `desktop`, `mobile` or `api`). Each scenario drives exactly one. The Run brief gives the plan's default; a scenario may override it. A run may drive several, one per scenario, and a promise that needs two is planned as two scenarios.
_Avoid_: platform, channel

**Driver**:
The tool a run uses to drive a Surface. It can observe some things and not others.
_Avoid_: runner, harness (the agent product the run happens in)

**QA Stack**:
A local copy of the application a tester starts and stops with the repository's `up`, `migrate`, `seed` and `down` commands; teardown touches only what `up` started.
_Avoid_: test environment, local env

**Hazard pack**:
A repository-owned Markdown file naming one area where QA is easily fooled: `when:` globs, a _Rule out first_ list `qa-plan` copies into matching scenarios, and _Capture rules_ `manual-qa` obeys.
_Avoid_: QA gotchas, known issues

**Execution record**:
A QA Plan's last section, empty after compose, where whoever runs the plan records each scenario's result.
_Avoid_: results section, test log

**QA Artifact**:
A capture from a QA run that stands alone: someone holding only the file can tell the scenario, what each side expected, what each side did, and the result. It is saved locally by default, and stays private until the person picks it for upload.
_Avoid_: evidence upload, attachment

**Storyboard**:
The QA Artifact for a scenario with a screen: a band naming the scenario, the result, each side's expected and observed text and the commits, above numbered steps with Before beside After.
_Avoid_: contact sheet, filmstrip, combined image

**QA Report**:
The self-contained Markdown file `manual-qa` writes for one run of one QA Plan: the build it checked, one row per scenario with one of five results (PASS, FAIL: regression, FAIL: pre-existing, Not proven, or left for a person), and the evidence. The pull request gets a short summary of it, with a strict header; the full file stays local.
_Avoid_: test report, QA results

**Place**:
Where a person checks an item left for a person: `local`, `staging` and `production` by default, or the names a repository configures. A Place that holds a merge counts as left for a person in the posted summary; any other is deferred and never holds.
_Avoid_: environment, stage

### Hosted targets

How a `url` QA target names more than one address, and who confirms each: the terms [`manual-qa`](skills/manual-qa/SKILL.md) and the `orchestrate` Dispatch Plan share. `manual-qa` alone carries them, in its [`DESIGN.md`](skills/manual-qa/DESIGN.md#glossary), word for word, since it uses them; `scripts/qa-glossary-contract.test.py` keeps the two the same.

**Host candidate**:
A hosted address that a QA config lists under `run.hosts`. No config key confirms a hosted address, so it counts as a host only once the human types it, per host and per run (in chat, or in an approved-QA run's Dispatch Plan), and `adapter.mjs host` gives `hosted`.
_Avoid_: configured host, saved host

**Service**:
A named hosted service of a `url` target, such as `billing`, that has an address of its own; a scenario picks it with **Service:**, and without one it uses the entry for its surface. Not a QA Stack service, which is what `plan.suites[].services` names (a `postgres` a suite runs against).
_Avoid_: backend, microservice, a suite's `services`

### Orchestration

The `orchestrate` Portable skill; why it is a core plus a per-repository config: [ADR 0004](docs/adr/0004-orchestrate-is-a-core-plus-a-config.md). The skill's [`DESIGN.md`](skills/orchestrate/DESIGN.md#glossary) carries the same definitions, word for word, so the skill keeps them when it is installed alone; `scripts/orchestrate-glossary-contract.test.py` keeps the two the same. "Live Session" is always written in full: a **Session** alone is a QA term.

**Chief of Staff**:
The session that runs `orchestrate`: it analyses the work, proposes the Dispatch Plan, hands out each Delegation, relays every Decision Request (or, in an autonomous run, makes a Ruling on those it may) and verifies every report, and never does a Delegation's work or merges.
_Avoid_: orchestrator, coordinator, lead agent

**Delegation**:
One piece of a run, an issue to build, an issue to analyse, a pull request head to review, or a pull request head to QA, handed to one Executor with one brief.
_Avoid_: task, job, ticket (for the piece handed out)

**Executor**:
What carries out a Delegation: a Live Session, a headless run, or a sub-agent in the Chief of Staff's own session.
_Avoid_: worker, runner

**Harness**:
The agent product an agent run happens in (Claude Code desktop, Claude Code CLI, Cursor, Codex CLI, Gemini CLI and the like), which decides how a run starts without a human, what it may touch, and how one session can start, message and wait for another; two versions of one product that behave differently are two harnesses.
_Avoid_: tool, IDE, client, platform

**Support Level**:
How far `orchestrate` has been proven on a harness, a tracker or a sink: verified (a full run passed, or for a sink, a run uploaded to it and read it back), tried (a run happened, with known gaps) or documented (built from its documentation alone). A Stage's level belongs to the harness and Stage pair, so one harness holds a different level for each Stage.
_Avoid_: compatibility, maturity, tier (a tier is what the harness can do)

**Live Session**:
A separate agent session the human can open, read and talk to while it works; always written in full, because a Session is a signed-in identity in a QA scenario.
_Avoid_: session (alone), live agent

**Brief Contract**:
The eight items every Delegation's brief carries: what to read first, the goal and what done means, phases with explicit stop points, scope fences, the repository's command routes, the rules for writes, the Decision Request form, and the Delegation's report and log files.
_Avoid_: brief template, prompt template

**Decision Request**:
A question a Delegation, or a Factory task, cannot settle from its brief, raised to the human (through the Chief of Staff, or on the issue with `factory:needs-decision`) or, in an autonomous run, answered by a Ruling; self-contained, with options, evidence and a recommendation.
_Avoid_: question, escalation, blocker

**Pending Message**:
Text the Chief of Staff has decided to send to an Executor (an answer, a Ruling, a nudge, a send-back, a merge order) that its harness cannot deliver until that Executor's run has ended.
_Avoid_: queued message (queued is a Decision Request waiting on the human), held message (held is for close-out)

**Ruling**:
A Decision Request the Chief of Staff answers itself in an autonomous run, because the human handed it that kind at "go" and the evidence it cites picks one option; it stands until the Ruling Review.
_Avoid_: auto-decision, CoS decision, judgement

**Ruling Ledger**:
The ordered list of every Ruling in a run, each with its question, options, choice and evidence, kept in the run folder for the Ruling Review.
_Avoid_: decision log, audit log

**Ruling Review**:
The human's pass over a run's Ruling Ledger, in which each Ruling ends upheld or overturned; overturning one sends every Ruling that cited it back for review.
_Avoid_: sign-off, approval

**QA held for you**:
In an approved-QA run, the list, right after the Ruling Review, of the QA questions the human keeps, each with its row, evidence and options; not Rulings, so outside the Ruling Ledger, and a row is Ready to Merge once they are answered.
_Avoid_: QA queue, held Rulings

**Parked QA session**:
In an approved-QA run on Claude Code desktop, a Live Session for QA started at the `go` turn on a brief with no head yet; it idles until the Chief of Staff messages it the head, and runs a re-QA in the same session.
_Avoid_: idle session, standby session

**Scoped QA Delegation**:
A QA Delegation (`d<issue>-qa<k>`) started when the human picks a new QA Delegation for scenarios left for a person; it runs only those listed scenarios on the same head and delivered QA Plan, on an Executor with the missing driver, and merges its rows into that head's one QA Report with provenance.
_Avoid_: partial re-QA, follow-up QA

**Dispatch Plan**:
The one table the Chief of Staff shows before any Delegation starts, giving each one's scope, Executor, harness, model, effort (with why that harness entry was chosen) and wave, with the kinds of routine write the human may approve; one "go" approves it whole.
_Avoid_: run plan, schedule

**Activity Log**:
An append-only record of what was done in a run and why, kept by the Chief of Staff and by each Delegation in the run folder.
_Avoid_: transcript, journal

**Heartbeat**:
A check on every Delegation the run waits on that comes again at a set interval, whatever happened since the last one, so that a run never waits on one signal alone.
_Avoid_: poll, timer, cron job

**Foreground watch**:
The Heartbeat on a harness with nothing to schedule it: the Chief of Staff keeps its turn open, waiting for a change in any Delegation or for a time cap, then waits again.
_Avoid_: poll loop, busy wait, sleep loop

**Run Summary**:
The account of a finished run, offered after the human merges, for the issue that groups the run's work.
_Avoid_: wrap-up, final report

**Run Record**:
The structured, machine-readable account of one run (an `orchestrate` run, or one Stage run of a Factory task, on either Factory engine), written at close-out and holding only fields that are safe to publish (counts, ids, durations, outcomes, and each Human step with its kind and cause), never quoted issue text or command output; what a Consumer may keep or upload once the raw run folder is gone.
_Avoid_: run metadata, telemetry, run log

**Run Event**:
One timestamped, structured entry for a single step of a run (a spawn, a human step, a land, a review, a CI result), written as it happens by whoever did it; the Run Record is derived from a run's Run Events.
_Avoid_: log line, trace span

**Human step**:
One touch from the human in a run (one answer, one click or one typed command), listing the Decision Requests it covered, recorded in the Run Record with its kind and a `cause` from a fixed list, each cause avoidable or by design.
_Avoid_: intervention, interruption

**Sink**:
A store off the machine that a Consumer has configured to receive Run Records, or opted-in raw run folders; one Sink may serve many repositories, each writing only into its own namespace.
_Avoid_: backend, destination, remote

**Ready to Merge**:
A Delegation whose CI is green, whose review is settled, whose QA requirement is met on its current head, whose Rulings are upheld, and whose branch merges cleanly into the default branch as it now is, and is not behind it where the repository requires branches to be up to date, unless the human chose to merge it as it is; the only Delegations the closing list names.
_Avoid_: done, mergeable, green

**Team Run**:
A spec run started with `--team`, in which each teammate runs their own Chief of Staff over the spec's tickets assigned to them alone, beside the others, and every one of them reads one Shared Board. One per teammate; a spec's Team Runs are read together on the Shared Board or the Run Record dashboard.
_Avoid_: team mode, shared run, joining a run

**Shared Board**:
The board of a Team Run on the issue tracker: one row comment on each spec ticket, written only by its current assignee's Chief of Staff, and one state label mirroring its state; a published projection of each teammate's own run folder, never a store.
_Avoid_: team board, shared run folder

### Factory

Turning labelled issues into merge-ready pull requests with no human typing code, while humans keep risky merges and releases. Being charted; the terms below are settled, the design is not.

**Factory**:
The whole system that moves an issue from ready for an agent to merged: its lifecycle labels on the tracker, its Run Records, and its merge gate, whichever Factory engine does the work.
_Avoid_: pipeline, software factory (as a name for one flow)

**Factory engine**:
What does the factory's work in one repository: the Workflow engine or the Orchestrate engine. Named for what it runs on, not where it runs.
_Avoid_: runtime, backend, self-hosted mode

**Workflow engine**:
The Factory engine built from the kit's reusable workflows, on GitHub-hosted or self-hosted runners alike.
_Avoid_: CI mode, Actions engine

**Orchestrate engine**:
The Factory engine that runs `orchestrate` from a long-running process on the user's own machine, on their own harnesses and model keys.
_Avoid_: self-hosted engine, local factory, orchestrator

**Dispatcher**:
The deterministic loop inside a Factory engine that claims, locks, retries and caps the factory's work; it judges nothing, and leaves judgement to the agents it starts.
_Avoid_: orchestrator, scheduler, Chief of Staff

**Factory state**:
The one `factory:*` state label a Factory task's issue carries at a time (the `factory:paused` and `factory:spec` modifiers may sit beside it, and are not states), naming where the task stands: queued, planning, planned, building, reviewing, review-responding, checking, resolving, repairing CI, ready to merge, merged, or needs decision.
_Avoid_: status, stage (a Stage is a run, not a state)

**Modifier label**:
A `factory:*` label that sits beside the state label and is not a state: `factory:paused` freezes one task, and `factory:spec` marks an issue as a spec. Only a person with write access adds or removes one. The exception: the engine also adds `factory:paused`, on its own evidence alone, for a refused Stage and, decided but not yet built, for a **Technical hold**, a **Delivery hold**, a security run that cannot be attributed where Confidential delivery is in force, or unknown usage on the security Stage ([ADR 0035, point 7](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#7-who-adds-the-pause-label-and-what-removing-it-does)).
_Avoid_: marker (a [marker](docs/factory/markers.md) is the HTML comment the Factory writes), flag

**Human move**:
One of the few Factory state changes a person with write access may make by hand: enter a task, enter a spec, pause or unpause it, send it to needs decision, re-queue it once answered, restart it, or withdraw it; the Dispatcher reverts any other hand-made change. Decided but not yet built: unpausing a security Stage hold other than a refusal asks for a fresh look at the hold, and the engine pauses the task again while the hold stands ([ADR 0035, point 7](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#7-who-adds-the-pause-label-and-what-removing-it-does)).
_Avoid_: override, manual transition

**Claim**:
A Dispatcher's hold on a Factory task while an agent works on it (not a wayfinder session claiming a ticket by assignee): a lock comment naming the engine, Stage, Attempt and expiry, read back after writing, plus an assignee where the engine runs as a person; never a state of its own.
_Avoid_: lock state, reservation

**Attempt**:
One try at a Factory task that ends in a failure the Dispatcher counts (a failed build or conflict resolution, changes requested, a failed check, an expired Claim); a set number of them sends the task to needs decision. A **Technical hold**, a **Delivery hold** or a Usage hold on the security Stage, an expired security Claim included, is not one: the sweep builds this for the Technical and Usage holds, and the Delivery hold is decided only ([ADR 0035](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#security-stage-check-authority-amended-2026-12-22)).
_Avoid_: retry, run

**Merge gate**:
The part of the Factory that decides, for a task's exact pull request head, whether it merges by itself or waits for a person; it can only hold on a judgment, never merge on one, and it merges nothing while its mode is `off` or `shadow`.
_Avoid_: auto-merger, merge bot, merge queue (a queue is GitHub's own feature)

**Guarded path**:
A path whose change no Factory task may auto-merge, judged against the base branch's copy: the gate's own mode, the risk rules, the factory config and the workflows, and the trust anchors the security Stages read from the default branch (the Scan recipe, Custom harnesses and the Factory's Threat pack). `init --factory` writes a `CODEOWNERS` line for each, naming who approves a change to them.
_Avoid_: protected path, locked file

**Stage check**:
The commit status (`pending`, `success`, `failure` or `error`) one Stage (review, QA or security) records on one head commit of a Factory task's pull request, written by a trusted step and read by the merge gate; a new head starts with none. How the security one holds and recovers, beyond today's refusal, is decided and not yet built ([ADR 0035](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#security-stage-check-authority-amended-2026-12-22)).
_Avoid_: verdict (a Verdict answers one review thread), gate result, approval

**Technical hold**:
A hold on a Factory task whose security Stage run left no valid result: it crashed, timed out, outlived its Claim, ended after the Launcher started without a valid report, or failed before the Launcher twice in a row or without trusted evidence that no provider was used. The engine pauses the task for it. It is not a finding, counts no **Attempt** and starts no retry or rebuild. Only a revalidated report, an audit-only retry a person authorised, a new head, or a person's restart or withdrawal of the task ends it; removing the label does not ([ADR 0035, point 4](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#4-a-technical-hold-costs-nothing-and-starts-nothing)). The sweep builds it for a `no audit result` check, an `error` check not on the refusal list, a Claim with no answer by its original expiry, a limit stop and a voided Claim, ended by a new head or a restart or withdrawal; the revalidated report, the audit-only retry and the free retry on trusted no-provider evidence are decided only ([pause](docs/factory/pause.md#a-security-hold)).
_Avoid_: error retry, failed audit, held for a maintainer

**Delivery hold**:
A hold, decided but not yet built (the sweep models it only as an input nothing produces yet), on a Factory task whose security result's **Confidential delivery** is missing, failed or uncertain; the engine pauses the task for it. It shows nothing of the withheld result, counts no **Attempt**, and only recovery, a person's restart or withdrawal of the task, or, once built, a new audit that a person authorises, ends it; a Closing decision does not ([ADR 0035, point 5](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#5-how-a-delivery-hold-is-shown-and-lifted)).
_Avoid_: delivery failure, undelivered result

**Snapshot**:
The GitHub reads an Orchestrate engine writes into an agent's sandbox, refreshed every sweep for a build and written once for a resolve or ci-repair **Stage**, so the agent learns what the tracker says without holding a GitHub credential.
_Avoid_: mirror, cache, context dump

**Outbox**:
Where an agent on the Orchestrate engine asks the engine for a GitHub write or a new Delegation (a resolve or ci-repair **Stage**'s one request is the engine's reading of what its sandbox left); the engine checks each request before it acts, and refuses any it does not allow.
_Avoid_: mailbox, bridge, broker

**Factory mode**:
`orchestrate` as the Orchestrate engine runs it, one Chief of Staff per build Stage run with nobody in chat: always autonomous, its Rulings checked by the review Stage, and any question it does not rule on ending the Stage as a Decision Request on the issue.
_Avoid_: headless orchestrate, unattended mode

**Engine lease**:
The one running Orchestrate engine's hold on a repository, renewed every sweep, so a second engine finds it and refuses to start.
_Avoid_: engine lock, heartbeat

**Factory dashboard**:
The read-only page `agent-kit factory dashboard` serves on 127.0.0.1 for one repository, built from the tracker alone and a read-only token. It has five panels: what the Factory is running now, the open specs with their sub-issues counted by state, today against the Daily cap, recent pauses, refusals and escalations, and the report's analytics. It shows and never writes.
_Avoid_: live board, Run Record dashboard

**Factory control issue**:
The one pinned issue per Factory repository that holds what belongs to the whole Factory rather than to a task: the Engine lease, the merge gate's trip marker, the daily cap's notices, and the record of a confirmed CI incident (read today, written by nothing yet).
_Avoid_: control panel, status issue, dashboard issue

**Factory blueprint**:
The files a Consumer copies once from Agent-kit to set up a Factory and owns from then on: the factory config, the risk rules, the Callers, the code-owner lines and the ruleset; never a Kit-owned path.
_Avoid_: factory template, starter kit, scaffold

**Slot**:
One of the `max_running` places for a Factory task's Stage to run at once; a task in planning, building, reviewing, review-responding, checking, resolving or repairing CI holds one whatever its Stage, and a paused task holds none.
_Avoid_: lane, worker, concurrency

**Spec issue**:
An issue that a person has marked as a spec, or that has sub-issues of its own and on which the Factory has written no **Claim**: the parent that lists the work, never built whole. It is never a Factory task once it has sub-issues, so it then holds no **Slot** and is never claimed or moved; before that, it holds a Slot only while its **Spec plan** runs. Its sub-issues are ordinary Factory tasks, one level deep only.
_Avoid_: epic, parent task, spec ticket

**Spec plan**:
The plan Stage run on a **Spec issue** that has no sub-issues yet: it must end in a split, never a build, with acceptance criteria for every sub-issue, and a person approves the breakdown before any sub-issue is created.
_Avoid_: breakdown run, ticketing run

**Conflict resolution**:
One run that merges the base branch into a pull request's branch and settles the conflicts, changing only what the conflicts and a passing build need; where both sides changed behaviour and neither intent clearly wins, it asks a person instead of choosing. Never a rebase or a force-push.
_Avoid_: rebase, conflict fix, merge fix

**Verified head**:
The head commit of a build's pull request that the **Dispatcher** (or the **Orchestrate engine**, re-reading GitHub) has found on the task's attempt branch, open, with its checks and statuses all successful: the only end of a build that moves a task on to review.
_Avoid_: green head, passing commit

**Wider-paths Decision Request**:
The **Decision Request** a build or a resolve **Stage** raises when it cannot finish inside the Plan header's **Allowed paths**: it names the extra paths and why, and nothing is pushed until a person answers.
_Avoid_: scope request, path override

**Attempts Decision Request**:
The one **Decision Request**, of kind `attempts`, that the **Dispatcher** posts when a Factory task has used up `max_attempts` failed **Attempts**; a person's answer starts the Attempts again and approves nothing.
_Avoid_: retry limit notice, give-up comment

**Conflict Decision Request**:
The **Decision Request**, of kind `conflict`, that a resolve **Stage** raises when both sides of a merge conflict changed behaviour and neither intent clearly wins; nothing is pushed, no **Attempt** is counted, and the answer goes to the next resolve Stage.
_Avoid_: merge question

**Resolutions Decision Request**:
The **Decision Request**, of kind `resolutions`, that the **Dispatcher** posts instead of starting another resolve **Stage** once a Factory task has had `max_resolutions` successful **Conflict resolutions**; a yes resolves again and starts the count again, a no plans the task again.
_Avoid_: resolution limit notice

**Review-respond Decision Request**:
The **Decision Request**, of kind `review-respond`, that the **Dispatcher** posts instead of another **Response round** when a review fails only on declined Blocking threads, or when a round left no new head; the answer is a re-review of the same head, one more round, or a rebuild, and starts the Attempts again.
_Avoid_: review limit notice

**Stage check writer**:
The shared trusted step that records a **Stage check**, refusing anything but a valid check; the Stage's agent never writes one, and the merge gate accepts a check only from the engine's identity. For the security one, see also [ADR 0035, point 9](docs/adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#9-one-authority-rule-for-every-reader).
_Avoid_: status poster, verdict writer

**Nit**:
A Finding the reviewer marked as minor: its thread's latest severity mark from the reviewer says nit (a thread from before severity marks: its first line starts `nit:`). It stays a thread, but it does not count against the **Review result** or the review **Stage check**. Only the reviewer can change a Finding's severity.
_Avoid_: minor finding, suggestion

**Blocking finding**:
An open Finding that is not a **Nit**; any one of them makes the **Review result** `fail`.
_Avoid_: major finding, must-fix, error

**Rulings block**:
The trusted part of a pull request body that the **Orchestrate engine** writes after `Closes #<issue>`, listing each **Ruling** its Chief of Staff made without a person and the evidence it cites; the review Stage holds each Ruling against that evidence.
_Avoid_: decisions section, assumptions list

**Run folder**:
What one **Orchestrate engine** Stage run leaves on the machine: the working folder, with its **Snapshot**, **Outbox** and transcripts, moved at teardown to a user-only folder per run and per Delegation, and removed after 30 days.
_Avoid_: run directory, log folder, workspace

**Raw upload**:
The optional copy of a collected Run folder to the S3 raw-folder Sink, made only when `factory run` is given `--upload-raw`; without it nothing raw leaves the machine, and the security Stage's folder is never uploaded.
_Avoid_: backup, log shipping

**Teardown kind**:
Which of five ways an **Orchestrate engine** Stage run ended: `result`, `expiry`, `cancel`, `drain` or `restart`; named in the log line and decides what the engine writes for the run.
_Avoid_: exit reason, end state

**Factory control issue setup**:
What `agent-kit factory setup` does for the Factory control issue: find the open issue titled "Factory control" by its marker, create it if none, lock it to collaborators, and pin it; safe to run again.
_Avoid_: control issue bootstrap, status issue creation

**Task size**:
How much work a Factory task's build is expected to take, `s`, `m` or `l`, proposed by the planner in the Plan header; it picks the build's token cap, and only a person raises it.
_Avoid_: estimate, effort (Effort is a model setting), complexity

**Daily cap**:
The most tokens a Factory may spend in one repository in one UTC day, counting what finished runs spent and the full cap of every run still going; reaching it starts nothing new until midnight.
_Avoid_: budget, spend cap, quota

**Token split**:
What one Factory Stage run spent, broken down by answering model and kind of token (input, cache write, cache read, output). The counts across all models add up to the run's total, which the **Daily cap** counts.
_Avoid_: usage breakdown, token mix

**Estimated cost**:
A money figure worked out from a run's **Token split** and the **Price list**; shown for runs paid per token only, and never used to start or stop work, which only the **Daily cap** does.
_Avoid_: cost, spend, bill

**Price list**:
The per-model, per-kind token prices Agent-kit ships with each release, each provider's entries dated by when they were last checked against the provider's own published prices; a Consumer may override single entries. It feeds the **Estimated cost**, and the shipped list, without overrides, sets which models a run's model proxy accepts: none priced above the run's own.
_Avoid_: pricing table, rate card

**Rollout phase**:
One step on a Consumer's supervised path from an installed Factory to one that auto-merges a Risk tier, each step entered by a person only once the measured bar of the step before it is met.
_Avoid_: stage (a Stage is one agent run), level, autonomy level

### CI recovery

These terms describe the [proposed CI recovery design](docs/design/ci-recovery.md). The current Factory still counts red build CI as one failed **Attempt** under the [existing build rules](docs/factory/build.md#the-note-red-ci-leaves).

**CI monitoring**:
Tracking which checks have failed and when they pass again so that people can follow a failure through to recovery.

**CI recovery**:
Investigating a failed source check, build or test and, where authorised, proposing or applying a correction. It covers verification before a pull request opens, checks on a pull request and checks on the default branch.

**CI recovery report**:
The one comment on an issue, kept by the implement workflow's `recovery-plan` job after a failed `verify`, of what **CI recovery** would do: whether it could run and the adapter's answer, with the failure's category, origin and paths said to be unknown. It runs no agent, pushes nothing and is keyed by the failed head, so a re-run edits it.

**CI incident**:
An unresolved failure on a monitored long-lived branch. It can span several commits and workflow runs. Independent failures on the same branch are separate incidents.

**CI incident severity**:
The urgency of a **CI incident**, judged by its impact on delivery and validation. It is independent of the risk of changing code to resolve it.

**CI incident acknowledgement**:
A maintainer's acceptance of responsibility for investigating a **CI incident**. It leaves the failure open and grants no permission to publish a correction.

**Corrective pull request**:
A new pull request that proposes a fix for a **CI incident** on the affected branch.

**Failure category**:
The kind of problem a failed check reveals. A run can reveal several problems, each with its own **Failure origin**.

**Failure origin**:
The relationship between a failure and the change under review. The change may have introduced the failure, inherited it from its base or encountered an external problem. The origin remains unknown when the evidence is inconclusive.

**Failure signature**:
The distinguishing features of a failure used to recognise it across runs. A match alone does not establish a common cause.

**CI watch**:
An authorised, time-limited request to respond to CI failures across successive commits on one pull request. A passing run leaves the watch available for later pushes until it ends.

**CI repair round**:
One effort to correct related failures on a single commit. Retrying a job on the unchanged commit is a separate recovery action.

**CI recovery figure**:
A number the Factory report or dashboard shows about **CI recovery**. It is known (counted from a record that was read), unknown (no record, or one that could not be read or came from a later version) or estimated (a price from a list price and measured tokens). A rate always carries its count and denominator, and none is shown for a denominator of zero.

**Inherited CI hold**:
A temporary wait for a **CI incident** confirmed to affect a Factory task through its base branch. The task keeps its work and the inherited failure costs no **Attempt**.

**CI recovery record**:
The versioned (`version: 1`), provider-neutral record of one failed run: the run and its checks, one **Finding record** per problem, and the **CI recovery owner**. It holds no provider call and writes nothing. Defined in `cli/src/ci-recovery/contracts.mjs`; nothing in an installation reads it until a later ticket opts in.

**CI recovery store**:
The records of **CI recovery** kept as ids, digests, counters and states in git refs of the same repository, where a leased, non-force push lets only one of several writers win. It never holds a patch: a proposal holds a reference to the patch and its digest, and a sensitive patch is never stored at all. See [security model](docs/security-model.md#ci-recovery-store).

**CI recovery patch store**:
Where a repair's patch waits while a proposal is open: `put`, `get` and `delete` by reference, with an expiry. Tests use an in-memory one; the real one keeps the patch in a short-lived GitHub Actions artifact that an upload step of the trusted job uploads, and the proposal module checks every fetch against its digest. See [security model](docs/security-model.md#ci-recovery-store).

**Finding record**:
One **Failure category** and **Failure origin** for one failed check, with its **Failure signature** and the observations behind them. An observation the contract does not know is kept as it came; an unrecognised category or origin becomes `unknown` and the raw value stays as an observation. Not a review **Finding**.
_Avoid_: CI finding

**CI recovery owner**:
Who may act next on a failed run, read only from a trusted record, never from a branch name or an editable description. The kinds are `OWNER_KINDS` in `cli/src/ci-recovery/contracts.mjs`.

**CI recovery action**:
What a decision says to do about a failure; the kinds are `ACTION_KINDS` in `cli/src/ci-recovery/contracts.mjs`. A job retry leaves the head unchanged and a code repair changes it, so a pass after a retry is never recorded as a repair.

**Head identity** and **Run attempt identity**:
The stable keys for a commit (`repository@sha`) and for one attempt of a run (`provider:repository:runId:attempt`). A decision is keyed by run attempt and event, so replaying an event yields no second decision.

**CI repair proposal**:
A specific correction offered for review, together with the failure it addresses and the outcome of any verification.

**CI repair approval**:
A person's permission to publish one proposed correction on a particular pull request, or on an implementation branch that has no pull request, at a particular commit, within the agreed scope. It is the comment itself, read back from GitHub when the correction is published, not the record that remembers it. A request to investigate a failure grants no such permission by itself.

### Review response

The `address-pr-review` Portable skill, which answers the code review on a pull request. Its [`DESIGN.md`](skills/address-pr-review/DESIGN.md#glossary) carries the same definitions, so the skill keeps them when it is installed alone. **Handoff** names the Auto mode that the Review response First-class flow adds; the skill alone has none.

**Review responder**:
The agent addressing a review.
_Avoid_: fixer, review bot

**Finding**:
One unresolved review thread a configured reviewer started. Written alone, **Finding** means this; a security finding (the Threat pack's) and an **Upstream Finding** keep their qualifiers.
_Avoid_: comment, issue (for a review point), review finding

**Review report**:
The one comment on a pull request that indexes the reviewer's Findings, one entry per thread, under the three axes. It holds no finding of its own. Where the reviewer hands back a Stage result, the report is written from it, not by the reviewer.
_Avoid_: review summary, summary findings

**Review result**:
The reviewer's overall call on one head commit, `pass` or `fail`, stated at the top of the Review report: `fail` while any open Finding above Nit remains. It goes stale when a new head is pushed. It is never a GitHub approval; in the Factory the review **Stage check** carries it.
_Avoid_: approval, verdict (a Verdict answers one thread), review status

**Work list**:
The findings one round is given.
_Avoid_: backlog, queue

**Verdict**:
`fixed`, `addressed` or `declined`.
_Avoid_: status, outcome

**Response round**:
One run, local or CI.
_Avoid_: pass, iteration

**Handoff**:
Auto mode: a finished review starting a round.
_Avoid_: trigger, chain

**Maintainer guidance**:
A trusted person's reply on a finding's thread, passed to the next round.
_Avoid_: instructions, feedback

### Docs gate

**Doc fact**:
A fact that has one source in Agent-kit's code or config and also appears in its docs, such as a variable name, a protected path, an agent's tool limits or a Trigger label.
_Avoid_: doc constant, shared fact

**Generated block**:
A marked part of a doc page whose text is written from a Doc fact's source and checked in CI, while the prose around it stays hand-written.
_Avoid_: snippet, include, autogen section

**Deprecation register**:
The one record of each removed or renamed name, its replacement, the release it changed in, and where the old name may still appear.
_Avoid_: rename map, removed-names list

**Docs map**:
A repository's list that pairs areas of its code with the doc pages that describe them, read by the review to find pages a change may leave stale.
_Avoid_: doc index, sitemap

**Docs-impact finding**:
A review finding that names a doc page still describing what the change under review added, renamed, changed or removed.
_Avoid_: stale-doc warning, docs drift

### Comment audit

**Reason comment**:
A code comment that says why the code is as it is, or names a constraint the code cannot express, and that no doc page already holds.
_Avoid_: good comment, useful comment

**Avoidable comment**:
A code comment that says what the code already says, records history (an issue number, what the code used to do), or repeats a doc page; the opposite of a **Reason comment**.
_Avoid_: bad comment, noise comment, over-comment

### Testing

**Contract test**:
A test that pins a behaviour a **Consumer** depends on (an input, a Gate, the **Public-log rule**, a documented promise) as structure or as an outcome, never as wording; the only wording it may pin is a word-for-word copy of a definition kept elsewhere, or a **Generated block**.
_Avoid_: string check, snapshot test, doc test

**Test layer**:
Which of four groups a test belongs to, by what it touches: unit (nothing outside its own process), static (reads repository files, starts nothing), integration (touches the file system outside the repository, or starts another process) or live (real **Harness images** against the **Stub model**). Independent of whether the test is a **Contract test**: that is what a test pins, this is what it touches.
_Avoid_: tier, test tier, test level, test type, contract layer
