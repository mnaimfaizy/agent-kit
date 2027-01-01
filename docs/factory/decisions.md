# The Factory's Decision Requests

When the Factory needs a person, it asks in **one Decision Request** and resumes from the answer. This page covers the questions a plan asks, plan approval, drafted acceptance criteria, the security Stage's and the resolve Stage's requests, the request at the resolution limit, the request for a failed review no round can answer, and what happens when a person answers. The design is [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500); the hard calls are ADRs [0034](../adr/0034-stages-never-move-a-factory-label.md) and [0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md). The sweep is in [dispatcher.md](dispatcher.md) and the plan Stage in [plan.md](plan.md). Vocabulary is the Factory section of the [glossary](../../GLOSSARY.md).

A Decision Request is a new comment by the engine (`github-actions[bot]` on the Workflow engine). It is never edited into, and the answer is never read from it.

## When a task asks

The sweep reads a valid plan for a live Claim and asks when any of these hold, in this order:

| The plan                                                                                        | The request                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| has `questions`                                                                                 | Q1 to Q<n> are the planner's questions, alone. Approval waits for the plan that follows the answers.                                                                                                 |
| has a Risk tier at or above `plan_approval`                                                     | Q1 is **"Build this plan?"**, with the plan's risk, size and Allowed paths as evidence.                                                                                                              |
| is a [Spec plan](split.md#a-spec-plan)                                                          | Q1 is `SPEC_APPROVAL_QUESTION` (`cli/src/factory/decision/plan.mjs`), with the breakdown as evidence (cut at `BREAKDOWN_CAP` characters, and then says so), whatever `plan_approval` or the tier is. |
| is for an issue whose body has no acceptance criteria (a checklist under `Acceptance criteria`) | A question with the criteria drafted from the plan's test plan, next after approval, or Q1 if approval is not asked.                                                                                 |

Then the sweep posts the request, moves the task to `factory:needs-decision` and releases the Claim `question`. No Attempt is counted. A sweep that ended after posting finds the request again (it carries the plan's number) and only moves the task.

**`plan_approval`** names the lowest Risk tier whose plans wait for a person: `none` holds nothing, `low` holds every plan, `medium` holds medium and high, `high` (the default) holds only high. It is read from `.github/factory/config.json` on the **default branch**, one of the keys of that file the sweep reads (the others are `max_running`, `max_attempts`, `max_resolutions`, `inherited_holds`, `ci_repair`, `review_respond`, `limits`, `merge`, `budget` and `daily_override`). A file that is missing, or has no `plan_approval`, means `high`. A file that is not JSON, or a value that is not one of the four, holds every plan (`low`) and the sweep says why in its log, so a typo never loosens the hold. A [Spec plan](split.md#a-spec-plan) never follows it: it always asks (see [below](#a-spec-plans-breakdown)).

### A Spec plan's breakdown

A Spec plan, the plan Stage run on a `factory:spec` issue with no sub-issues, is never built: it splits, and a person always approves the breakdown first. Its Q1 is `SPEC_APPROVAL_QUESTION`, with options `Yes: create these N sub-issues and their blocked-by edges.` and `No: plan again, with my answer as the feedback.` The evidence is the breakdown, in plan order: for each sub-issue its title, the sub-issues it is blocked by, its Allowed paths hint and its summary with its `## Acceptance criteria`. It holds up to `BREAKDOWN_CAP` characters (an ordinary question's evidence holds fewer); a longer breakdown is cut and the question says so, and the plan comment holds all of it. The planner's own questions come first and alone, as for any plan; no drafted-criteria question is asked, since nothing is built. `A1: yes` goes through [the split path](split.md#what-the-sweep-does); anything else plans again with the answer in the brief.

## The request

````text
<!-- factory:decision-request attempt=<n> -->
<!-- factory:decision-context v=1 plan=<p> kinds=<questions|approval|criteria|attempts|security|resolutions|review-respond,...> -->
## Decision Request: <title>

### Q1: <question>
**Options:** a numbered list
**Evidence:** quoted
**Recommendation:** <one line>

### Q2: ...

**How to answer.** ...
```text
A1:
A2:
```
````

The first line is the marker `<!-- factory:decision-request attempt=<n> -->`, where `n` is the plan Attempt that made the plan. The second is a context marker the sweep reads back: which plan the request is for and what it asks. The text is rendered by a pure function, `renderDecisionRequest` in `cli/src/factory/decision/request.mjs`, and each shape has a fixture in `scripts/fixtures/factory/decision/`. Every question, option, recommendation and evidence line is untrusted text: capped, control characters removed, a mention given a zero-width space, `<!--` defused, and joined to one line (evidence is quoted), so it cannot ping anyone or pose as a marker, a heading or an answer line.

A `conflict` request is the same comment under [markers of its own](#the-resolve-stages-requests). The Wider-paths request the build and resolve Stages leave ([build.md](build.md)) has its own marker (`kind=wider-paths claim=<nonce>`) and takes no `A<n>:` answers.

## The security Stage's request

When the security Stage has a change only a person may apply ([security](security.md#when-the-audit-writes-a-fix)), the sweep posts one request (kind `security`), moves the task to `factory:needs-decision` and counts no Attempt. Its text is fixed apart from the pull request's number, and names no finding. It asks "Should the Factory plan and build this task again?"; to apply the review suggestions yourself, do that on the pull request and merge it, without re-queueing. A re-queue plans again whatever the answer says: a yes never approves an earlier plan. A second request of the kind `security` is for a delivered report that [waits for a person](pause.md#under-confidential-delivery): there the failed check counts an Attempt, and the request then starts the count anew.

## The resolve Stage's requests

The [resolve Stage](resolve.md) asks instead of choosing, and asks before running when it cannot push the base. Its trusted publish job posts the request on the issue (for the workflow-files request, `target` writes it and no agent runs), nothing is pushed, and the sweep moves the task to `factory:needs-decision`, releases the Claim `question` and counts no Attempt.

**`conflict`**: both sides changed behaviour and neither intent clearly wins. The questions, options and recommendations are the resolver's, and each question's evidence quotes the branch and the base. It is answered like any other request, with these two markers in place of the usual ones:

```text
<!-- factory:decision-request v=1 kind=conflict claim=<nonce> -->
<!-- factory:decision-context v=1 kinds=conflict base=<sha> head=<sha> -->
```

Reply with the `A<n>:` block filled in, then swap `factory:needs-decision` for `factory:queued`. The task goes back to `factory:resolving`, not to planning, and the next resolve Stage's brief carries your answers in an `<untrusted_decision_answers>` block. They are carried only while the pull request's head is the one the question was about: after a push, the resolver asks again if it still has to. An empty answer sends it back, as for every request. If the head merges cleanly by then, the task goes to `factory:reviewing`.

One request holds at most 12 questions of nine options each, and fewer when they are very long: it says how many it left out.

**Workflow files (`conflict`)**: the base changes files under `.github/workflows/` since the branch left it. The merge commit would carry them, and the Factory App's token has no `workflows` permission, so GitHub would refuse the push. `target` finds this before any agent runs, so no resolver runs, no token is spent and nothing is pushed ([resolve](resolve.md#how-it-ends) and its [known limits](resolve.md#known-limits), which include the 300-file cap on the compare). The text is the Factory's own, not a resolver's (`renderWorkflowsRequest` in `conflict.mjs`), and it carries the same two `conflict` markers as above. It asks one question, "Who merges the base into this branch?", with two options:

1. **Done**: you merged the base into the branch yourself. The Factory goes on from the new head.
2. **Try again**: queue the task and the resolve Stage reads the base once more.

The evidence lists the workflow files the base changes, 15 at most (`WORKFLOW_PATHS_SHOWN` in `conflict.mjs`), then "and N more". The recommendation is option 1, because only a person, or a token with the `workflows` permission, can push this merge.

To answer, merge the base into the pull request's branch yourself, locally or with GitHub's "Update branch", as an account allowed to push workflow changes. Then reply `A1: 1` (or `A1: Done`) and swap `factory:needs-decision` for `factory:queued`. The task goes back to `factory:resolving`, and goes to `factory:reviewing` when the new head merges cleanly. No resolver brief carries the answer: the push changed the head, and no agent ran for this request. Answering `2` without merging only reads the base again: while the base still changes workflow files, the same request is posted again. An empty answer sends the task back, as for every request.

**Wider paths**: the resolution needs a change outside the plan's Allowed paths. It is the build Stage's [Wider-paths request](build.md#the-wider-paths-ending), worded for the resolver, and is answered by what it says: widen the plan, or merge the base in yourself.

## The `resolutions` request

A task that has had [`max_resolutions`](limits.md#max_resolutions) successful resolutions and conflicts again gets no further resolve Stage. The sweep posts one request (kind `resolutions`), moves the task to `factory:needs-decision`, releases `question` the Claims of any Stage running on that head, and counts no Attempt. It carries the usual two markers.

It asks "Should the Factory keep resolving this task's conflicts?". Answer and swap `factory:needs-decision` for `factory:queued`:

- **Yes**: the task goes back to `factory:resolving` (or to `factory:reviewing` if the head merges cleanly by then), and the count starts again.
- **No**: the task is planned again.

To withdraw the task instead, remove its factory label ([labels](labels.md)).

## The review-respond request

A failed review that [no Response round can answer](review-respond.md#when-a-person-decides) gets one request (kind `review-respond`), and the task moves to `factory:needs-decision`: when only declined Blocking threads fail the review (no round starts), or when a round left no new head. It carries the usual two markers and one question, "How should the failed review of pull request #N be answered?", whose evidence is the pull request's number and short head, and either the number of held threads or that the round pushed nothing. It quotes no thread: the threads are on the pull request, and the held ones are listed in its Review report. Its text is fixed apart from those three values, which the renderer checks (`cli/src/factory/decision/review-respond.mjs`).

Answer with the option's number or its first words, then swap `factory:needs-decision` for `factory:queued`. The Attempt count starts again, as for every request.

1. **Re-review**: you resolved or answered the threads. A new review runs on the same head, and the task goes to `factory:reviewing`.
2. **Another round**: your replies on the threads are the guidance. One more Response round runs, at Attempt 1.
3. **Rebuild**: the plan Stage runs again and the build opens a new pull request.

An answer that names none of the three sends the task back to `factory:needs-decision` with one comment. A task with no open pull request is rebuilt whichever option was chosen.

## How a person answers

1. Reply with a **new comment**: copy the `A<n>:` block, fill in every answer. A multi-line answer runs to the next `A<n>:`. To pick one of a question's options, its **number or its word** both work: `A1: 1` is the same pick as `A1: Yes`.
2. Swap `factory:needs-decision` for `factory:queued`.

Answering alone changes nothing: `factory:needs-decision` is left only by a person, and the swap is what re-queues. A reply counts only when its author **has write access** (`admin` or `write`, read per login from the repository's collaborators; a bot, a reader and a stranger have none). The engine's own comment never counts, edited or not, and neither does a reply from before the request. Several replies are read in order, and a filled-in answer replaces an earlier one, so a person may answer in more than one comment.

At the swap, the sweep reads the latest request:

| The answers                                                                              | The sweep                                                                                                      |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| An `A<n>:` is empty or missing                                                           | Comments naming it (`A2 is empty`), and moves the task back to `factory:needs-decision`. Not an Attempt.       |
| Approval or drafted criteria only, every answer **yes**, for the plan still on the issue | Moves to `factory:planned`: that plan stands, and the task builds without planning again.                      |
| A `conflict` request (the resolver's or the workflow-files one), every answer filled in  | Resolves again ([the resolve Stage's requests](#the-resolve-stages-requests)).                                 |
| A `resolutions` request answered **yes**                                                 | Resolves again, and the count starts over ([the `resolutions` request](#the-resolutions-request)).             |
| A `review-respond` request, one of its three options                                     | Re-reviews, runs one more round, or plans again ([the `review-respond` request](#the-review-respond-request)). |
| Anything else (answers to questions, or a no)                                            | Plans again, as the next Attempt. The answered block reaches that Stage's brief.                               |
| Write access could not be read                                                           | Leaves the task queued, with a notice, until the next sweep.                                                   |

**An option's number** is read as that option when it is the whole answer: `2`, or `2.`. It is the option's place in the list, even when the options are themselves numbers. The sweep's yes-or-no reading and the planner's brief take the option's text. A number the question lists no option for, or text that only starts with one (`1 file is enough, but rename it`), stays as written. A [Task size raise](limits.md) takes the option's text too: the number of an option that says `size: m` or `size: l` raises the size as writing it out does.

**Yes** is a word `AFFIRMATIVE` matches in [`answers.mjs`](../../cli/src/factory/decision/answers.mjs) (`yes` and `ok` among them), at the start of the answer, in any case, or the number of an option that starts with one of them (such as option 1 of plan approval and of drafted criteria). Anything else is feedback.

**A re-queue resets the Attempt count.** Only Claims written after the latest request count as failed Attempts, so a task that failed twice before it asked has all its Attempts again.

## Approving with a command

A write user's `/agent approve <n>` is the yes to a request whose first question is the plan's approval (kind `approval`, which includes a Spec plan's breakdown), and `/agent reject <n> <reason>` is its no, with `Rejected: <reason>` as the answer the next plan's brief carries. `<n>` must be the plan the request names: an older or newer revision answers nothing. A command older than seven days answers nothing (`readAnswers` takes `lifetime` for another number of days). A request that asks the planner's questions, drafted criteria, a retry, a security change, a conflict or the other kinds is answered only by `A<n>:`, and when an approval is asked beside drafted criteria the command answers Q1 and `A2:` is still needed. A later `A1:` or command replaces an earlier one, and legacy `A<n>:` answers work as before.

**The Dispatcher acts on the command.** The sweep reads the replies of a task in `factory:needs-decision`, and of any task with a command comment, from people with write access.

- **Approve.** A task waiting for an approval of the plan the request names moves straight to `factory:planned` on its next sweep, with no swap to `factory:queued`. A split plan is split once, as `A1: yes` does ([split](split.md)). It waits instead when the task is `factory:paused`, has no `ready-for-agent` (unless it is a Spec plan), is a sub-issue whose plan splits again, or when a `/agent stop` is newer than the approval. The move takes no Slot and spends nothing: the build that follows is admitted by the Slots, `max_running` and the [Daily cap](budget.md) like any other, so a spent budget leaves the task planned and not started.
- **Reject.** The reason is the answer the next plan's brief carries, and the task waits: the re-queue still plans again, as for any "no".
- **Stop.** A `/agent stop` after the latest request cancels the Stage that is running, releases its Claim `stopped` (no Attempt), posts one request (kind `attempts`: a yes plans again and approves nothing) and moves the task to `factory:needs-decision`. That request is newer than the stop, so a stop is acted on once. The work done so far stays.

A command still needs the person's write access as the sweep reads it (`readWriters`); an `A<n>:` answer in `factory:needs-decision` still waits for the swap, as before. A split approved this way goes through the [same split path](split.md) as `A1: yes`, which makes each child and edge once.

## How the answers reach the plan

The plan reusable's brief step runs `node .github/agent-factory/sweep.mjs plan-answers --issue <n>` when its `factory` input is on, and adds what it prints after the fenced issue text. It prints the latest request's questions each with its `A<n>:`, in an `<untrusted_decision_answers>` block that the planner is told to treat as data, or nothing when the task has no answered request. A failed read of write access fails the step, so an answer is never dropped quietly. With `factory` off the step is not run, and the brief is the same as before.

## Known limits of this slice

- **The drafted criteria stay in the Decision Request.** An accepted answer does not write them into the issue, so a later Stage that reads the issue's own checklist still finds none.
- **A person who edits the engine's request** (an admin can) changes what the sweep reads of the questions. A comment last edited by anyone else is void ([ADR 0038](../adr/0038-label-ownership-is-enforced-by-reconciling-against-evidence.md)): the engine's request is read as not there, and an `A<n>:` reply edited by someone other than its author is not read ([labels](labels.md#evidence-that-someone-else-edited-is-void)).
- **A split is not asked about.** A plan with a `split` and no questions or approval is turned into queued sub-issues ([a plan that splits](split.md)). A sub-issue of a spec is the exception: its split, or its own `factory:spec` label, asks the [one-level request](split.md#one-level-only). A [Spec plan](split.md#a-spec-plan) is the other: it is always asked, because its split is the whole plan.
- **Only the plan, the security and resolve Stages, exhausted Attempts, the resolution limit and a failed review no round can answer ask** with this renderer. A closed pull request and the other ways a task reaches `factory:needs-decision` leave their own note and no request, so `A<n>:` answers for them are not read.
- **A Factory command is judged by write access alone.** `readAnswers` binds a command to the plan number the request names, and holds no scope digest, maintainer rule or approver list: the Factory's requests are asked by risk tier, not by sensitive path.
- **A rejection does not re-queue.** The sweep resumes a task on an approval but plans again on a rejection only at the swap to `factory:queued`.
- **The collaborators read** needs the job token to see a login's permission. The fake-`gh` suites test its shape only: try a re-queue once on a scratch repository before relying on it.

- **Criteria are asked once.** After a request that asked for drafted criteria, later plans of the task do not ask again, whatever the answer was; the answer then reaches the planner's brief.
- **A "no" to approval plans again and holds the new plan again.** Each re-queue resets the Attempt count, so `max_attempts` does not bound that loop; the person ends it.
- **The approved shortcut** (`queued` straight to `planned`) skips a second planning run, as a choice of this ticket: the plan the person approved is the one built.
- **The latest request on an issue stays in force**, so a later restart is judged against its answers; a restart is a [Human move](labels.md) that starts the Attempts again.

## Where it lives

| Part                                                                               | File                                                                                                                        |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The request, rendered and parsed                                                   | `cli/src/factory/decision/request.mjs`                                                                                      |
| Answers and write users                                                            | `cli/src/factory/decision/answers.mjs`                                                                                      |
| What a plan asks, `plan_approval`                                                  | `cli/src/factory/decision/plan.mjs`                                                                                         |
| What a conflict asks (the resolver's, and the workflow-files request), its answers | `cli/src/factory/decision/conflict.mjs`                                                                                     |
| What the resolution limit asks                                                     | `cli/src/factory/decision/resolutions.mjs`                                                                                  |
| What a failed review asks, its answer                                              | `cli/src/factory/decision/review-respond.mjs`                                                                               |
| The brief's answers command                                                        | `cli/src/factory/decision/command.mjs`, bundled into `sweep.mjs`                                                            |
| Where the base's workflow files are found                                          | `cli/src/factory/build/resolve.mjs` (`baseWorkflowChanges`)                                                                 |
| The sweep's moves                                                                  | `cli/src/factory/sweep/sweep-core.mjs`                                                                                      |
| Write access, the issue's text                                                     | `cli/src/factory/tracker/github.mjs` (`readWriters`, the read's `body`)                                                     |
| The planner's instructions                                                         | `.github/agent-factory/planner-header-prompt.md`                                                                            |
| Tests and fixtures                                                                 | `scripts/factory-decision-request.static.test.mjs`, `scripts/fixtures/factory/decision/`, `scripts/fixtures/factory/sweep/` |

After you change a module, rebuild the bundle (`node cli/src/factory/bundle.mjs`); its freshness test fails until you do.
