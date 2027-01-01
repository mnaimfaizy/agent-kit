// Data for docs/explainers/factory-lifecycle.html (Agentic Software Factory). Every fact comes from
// the brief (and its revision 2), checked against source at main 18de6f2; refs are repository-relative.
const SC = "cli/src/factory/sweep/sweep-core.mjs";
const ST = "cli/src/factory/sweep/states.mjs";
const MV = "cli/src/factory/labels/moves.mjs";
const CK = "cli/src/factory/checks/stage-check.mjs";
const SEC = "cli/src/factory/checks/security.mjs";
const GC = "cli/src/factory/gate/gate-core.mjs";
const GT = "cli/src/factory/gate/task.mjs";
const DP = "cli/src/factory/decision/plan.mjs";
const DR = "cli/src/factory/decision/request.mjs";
const PH = "cli/src/factory/checks/plan-header.mjs";
const WF = ".github/workflows/factory-dispatcher.yml";
const CFG = ".github/factory/config.json";
const RP = "cli/src/factory/sweep/refusal-pause.mjs";
const RF = "cli/src/factory/checks/refusal.mjs";
const REL = "cli/src/factory/claims/release.mjs";
const RC = "cli/src/factory/report/command.mjs";
const RM = "cli/src/factory/report/metrics.mjs";
const RO = "cli/src/factory/report/rollout.mjs";
const GS = "cli/src/factory/report/gate-section.mjs";
const FA = "cli/src/factory/report/facts.mjs";
const TR = "cli/src/factory/gate/trip.mjs";
const GU = "cli/src/factory/gate/guarded.mjs";
const BP = "cli/src/factory/init/blueprint.mjs";
const BU = "cli/src/factory/budget/budget.mjs";
const SH = "cli/src/factory/sweep/shell.mjs";
const RR = "cli/src/factory/decision/review-respond.mjs";
const RN = "cli/src/factory/sweep/review-response-notes.mjs";
const RW = ".github/workflows/factory-review-respond.yml";
const EX = "examples/factory/factory-config.json";
const ADR44 = "docs/adr/0044-factory-metrics-are-computed-from-the-tracker-never-the-sink.md";

export const P = {
  SC,
  ST,
  MV,
  CK,
  SEC,
  GC,
  GT,
  DP,
  DR,
  PH,
  WF,
  CFG,
  RP,
  RF,
  REL,
  RC,
  RM,
  RO,
  GS,
  FA,
  TR,
  GU,
  BP,
  BU,
  SH,
  RR,
  RN,
  RW,
  ADR44,
  EX,
};

export const DATA = {
  about:
    "Agentic Software Factory explainer: one Factory task on the Workflow engine under agent-kit's own factory config, then one example of the Factory watched and tuned over time.",
  zones: [
    {
      id: "report",
      label: "factory report",
      role: "read-only",
      refs: [RC + ":1-3", RM + ":53-73", RO + ":16-45"],
    },
    { id: "issue", label: "Issue", role: "one state label", refs: [ST + ":8-21", ST + ":48-52"] },
    {
      id: "dispatcher",
      label: "Dispatcher",
      role: "sweep",
      refs: [SC + ":1-6", WF + ":14-21", ST + ":24-32"],
    },
    {
      id: "control",
      label: "Control issue",
      role: "pinned",
      refs: [BP + ":17-19", TR + ":20-22", BU + ":22"],
    },
    { id: "person", label: "Person", role: "write access", refs: [MV + ":1-7"] },
    { id: "pr", label: "Pull request", role: "head commit", refs: [ST + ":129", CK + ":8-12"] },
    { id: "stage", label: "Stage job", role: "never moves a label", refs: [ST + ":68-76"] },
    {
      id: "gate",
      label: "Merge gate",
      role: "ready-to-merge only",
      refs: [GC + ":156-164", GC + ":35"],
    },
  ],
  edges: [
    { id: "person-issue", a: "person", b: "issue" },
    { id: "person-pr", a: "person", b: "pr" },
    { id: "issue-dispatcher", a: "issue", b: "dispatcher" },
    { id: "dispatcher-stage", a: "dispatcher", b: "stage" },
    { id: "stage-issue", a: "stage", b: "issue" },
    { id: "stage-pr", a: "stage", b: "pr" },
    { id: "dispatcher-pr", a: "dispatcher", b: "pr" },
    { id: "dispatcher-gate", a: "dispatcher", b: "gate" },
    { id: "gate-pr", a: "gate", b: "pr" },
    { id: "issue-report", a: "issue", b: "report" },
    { id: "report-person", a: "report", b: "person" },
    { id: "dispatcher-control", a: "dispatcher", b: "control" },
    { id: "control-gate", a: "control", b: "gate" },
  ],
  actors: {
    dispatcher: "Dispatcher action",
    stage: "Stage job action",
    person: "Person (Human move)",
    event: "GitHub event",
    report: "factory report (reads only)",
  },
  initial: {
    report: [
      { key: "window", label: "window", value: "none" },
      { key: "metrics", label: "metrics", value: "none" },
      { key: "phase", label: "phase", value: "none" },
      { key: "next", label: "next bar", value: "none" },
    ],
    issue: [
      { key: "state", label: "state label", value: "none", hero: true },
      { key: "ready", label: "triage", value: "none" },
      { key: "claim", label: "Claim", value: "none" },
      { key: "note", label: "latest note", value: "none" },
    ],
    dispatcher: [
      { key: "trigger", label: "sweep", value: "idle" },
      { key: "slots", label: "slots", value: "0 of 3" },
    ],
    control: [
      { key: "trip", label: "trip", value: "none" },
      { key: "budget", label: "cap notices", value: "none today" },
    ],
    person: [{ key: "move", label: "last move", value: "none" }],
    pr: [
      { key: "branch", label: "branch", value: "none" },
      { key: "head", label: "head", value: "none" },
      { key: "checks", label: "checks", value: "none" },
      { key: "state", label: "state", value: "none" },
    ],
    stage: [{ key: "stage", label: "running", value: "none" }],
    gate: [
      { key: "mode", label: "mode", value: "shadow" },
      { key: "phase", label: "config phase", value: "0 or 1 (Kill switch)" },
      { key: "tier", label: "tier", value: "none" },
      { key: "decision", label: "decision", value: "none" },
    ],
  },
  chapters: [
    {
      id: "enter",
      title: "Into the queue",
      settles: "What puts an issue in the Factory, and what does the Dispatcher do first?",
      end: {
        "issue.state": "factory:planning",
        "issue.claim": "plan#1 live",
        "stage.stage": "plan · Attempt 1",
        pr: "none",
      },
      beats: [
        {
          id: "enter-1",
          from: "person",
          to: "issue",
          actor: "person",
          msg: "+ factory:queued",
          caption: "A person adds ready-for-agent and factory:queued.",
          delta: [
            { zone: "issue", key: "state", value: "factory:queued" },
            { zone: "issue", key: "ready", value: "ready-for-agent" },
            { zone: "person", key: "move", value: "enter" },
          ],
          refs: [MV + ":14", ST + ":52"],
          detail: {
            shape:
              "labels added to the issue:\n  ready-for-agent\n  factory:queued\nHuman move: enter (add factory:queued to an issue with no Factory state)",
            note:
              "Without ready-for-agent, the sweep comments why and moves queued → needs-decision instead (" +
              SC +
              ":4620-4636).",
          },
        },
        {
          id: "enter-2",
          from: "issue",
          to: "dispatcher",
          actor: "event",
          msg: "issues: labeled",
          caption: "The label event (or the 15-minute cron) starts a sweep.",
          delta: [{ zone: "dispatcher", key: "trigger", value: "labeled event" }],
          refs: [WF + ":14-21"],
          detail: {
            shape:
              'on:\n  issues: types [labeled, unlabeled, closed]\n  pull_request: types [closed]\n  workflow_dispatch\n  schedule: cron "*/15 * * * *"',
            note:
              "The sweep is pure: one tracker read, the config, the Kill switch and the clock in; an ordered list of actions out (" +
              SC +
              ":1-6).",
          },
        },
        {
          id: "enter-3",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "Claim plan#1",
          caption: "Sweep writes a Claim comment: Stage plan, Attempt 1, expiry.",
          delta: [{ zone: "issue", key: "claim", value: "plan#1 live" }],
          refs: [SC + ":4889-4892"],
          detail: {
            shape:
              'const attempt = failed + 1;\nconst claim = newClaim("plan", issue.number, attempt);\n{ type: "claim", issue, claim, body: renderClaimComment(claim) }',
            note:
              "A Claim is a comment, never a state (GLOSSARY.md, Claim). Its expiry is the Stage's minutes plus CLAIM_GRACE_MINUTES = 15 (" +
              ST +
              ":92-94, " +
              ST +
              ":116).",
          },
        },
        {
          id: "enter-4",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state planning",
          caption: "State label swapped: queued → planning.",
          delta: [{ zone: "issue", key: "state", value: "factory:planning" }],
          refs: [SC + ":4893"],
          detail: { shape: '{ type: "set-state", issue, from: "queued", to: "planning" }' },
        },
        {
          id: "enter-5",
          from: "dispatcher",
          to: "stage",
          actor: "dispatcher",
          msg: "start-stage plan",
          caption: "Plan Stage job dispatched.",
          delta: [
            { zone: "stage", key: "stage", value: "plan · Attempt 1" },
            { zone: "dispatcher", key: "slots", value: "1 of 3" },
          ],
          refs: [SC + ":4733-4740", ST + ":24-32"],
          detail: {
            shape: '{ type: "start-stage", issue, stage: "plan", attempt, claim: claim.claim }',
            note:
              "planning is a running state, so the task holds one of max_running = 3 slots (" +
              ST +
              ":24-32, " +
              ST +
              ":79).",
          },
        },
      ],
    },
    {
      id: "plan",
      title: "The plan, and who approves it",
      settles: "What makes a plan valid, and why does agent-kit's own plan wait for a person?",
      end: {
        "issue.state": "factory:planned",
        "issue.claim": "none live",
        "stage.stage": "none",
        pr: "none",
      },
      beats: [
        {
          id: "plan-1",
          from: "stage",
          to: "issue",
          actor: "stage",
          msg: "plan 1 comment",
          caption: "Planner posts a plan comment with a machine-readable Plan header.",
          delta: [{ zone: "issue", key: "note", value: "plan 1 (Plan header)" }],
          refs: [
            "cli/src/factory/plan/comment.mjs:59-80",
            "cli/src/factory/plan/comment.mjs:107",
            SC + ":27",
            SC + ":2628-2630",
          ],
          detail: {
            shape:
              "Plan header: Risk tier, Task size, Allowed paths, test plan, and any questions or split",
            note:
              "The Plan header is checked by a trusted step before it is posted (GLOSSARY.md, Plan header). The sweep reads only the engine's own comments, and only the highest plan number (" +
              SC +
              ":2624-2625).",
          },
        },
        {
          id: "plan-2",
          in: "dispatcher",
          actor: "dispatcher",
          caption: "Next sweep checks the header: Risk tier, size, Allowed paths.",
          delta: [],
          refs: [SC + ":2630", SC + ":2630-2638", PH + ":176"],
          detail: {
            shape:
              "const checked = answered ? checkPlanHeader(plan.data, { trusted: true }) : null;\nif (checked?.ok) {\n  const want = decisionForPlan({ header, planNumber, planApproval: cfg.plan_approval, … });",
          },
        },
        {
          id: "plan-3",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "Decision Request",
          caption: "Tier is at or above plan_approval: Decision Request posted.",
          delta: [{ zone: "issue", key: "note", value: "Decision Request" }],
          refs: [DP + ":47-52", DP + ":122-123", SC + ":2660-2672"],
          detail: {
            shape:
              'planHeld(risk, planApproval): none holds nothing; else risk at or above planApproval\n{ type: "post-decision-request", issue,\n  body: renderDecisionRequest({ attempt, plan, kinds, title, intro, questions }) }',
            note:
              "agent-kit's config sets plan_approval to low (" +
              CFG +
              ":4), so every plan waits for a person.",
          },
        },
        {
          id: "plan-4",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state needs-decision",
          caption: "planning → needs-decision; plan Claim released question.",
          delta: [
            { zone: "issue", key: "state", value: "factory:needs-decision" },
            { zone: "issue", key: "claim", value: "plan#1 released (question)" },
            { zone: "stage", key: "stage", value: "none" },
            { zone: "dispatcher", key: "slots", value: "0 of 3" },
          ],
          refs: [SC + ":2674-2686"],
          detail: {
            shape:
              '{ type: "set-state", issue, from: "planning", to: "needs-decision",\n  reason: "decision-request:" + want.kinds.join("+") }\n{ type: "release", issue, commentId, reason: "question" }',
          },
        },
        {
          id: "plan-5",
          from: "person",
          to: "issue",
          actor: "person",
          msg: "answer → queued",
          caption: "Person answers, swaps needs-decision for queued.",
          delta: [
            { zone: "issue", key: "state", value: "factory:queued" },
            { zone: "person", key: "move", value: "answer" },
          ],
          refs: [MV + ":15"],
          detail: {
            shape:
              "reply on the issue, then labels:\n  − factory:needs-decision\n  + factory:queued\nHuman move: answer",
            note:
              "Answering alone moves nothing: needs-decision is left only by a person (" +
              SC +
              ":1082-1083). An empty answer sends it back to needs-decision (" +
              SC +
              ":4655-4675).",
          },
        },
        {
          id: "plan-6",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state planned",
          caption: "Approved plan goes straight to planned; no re-plan.",
          delta: [
            { zone: "issue", key: "state", value: "factory:planned" },
            { zone: "issue", key: "claim", value: "none live" },
          ],
          refs: [SC + ":4034-4040"],
          detail: {
            shape:
              '{ type: "set-state", issue, from: "queued", to: "planned", reason: "plan-approved" }',
            note:
              "A failed or malformed plan goes planning → queued as one failed Attempt (" +
              SC +
              ":2741-2756). A plan with split becomes queued sub-issues (docs/factory/split.md; " +
              SC +
              ":1372).",
          },
        },
      ],
    },
    {
      id: "build",
      title: "Build to a verified head",
      settles: "What counts as a finished build?",
      end: {
        "issue.state": "factory:reviewing",
        "issue.claim": "build#1 released (done)",
        "stage.stage": "none",
        pr: "factory/<n>/attempt-1, CI green",
      },
      beats: [
        {
          id: "build-1",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "Claim build#1 · building",
          caption: "Build Claim written; planned → building.",
          delta: [
            { zone: "issue", key: "claim", value: "build#1 live" },
            { zone: "issue", key: "state", value: "factory:building" },
          ],
          refs: [SC + ":2928-2931"],
          detail: {
            shape:
              '{ type: "claim", issue, claim, body: renderClaimComment(claim) }\n{ type: "set-state", issue, from: "planned", to: "building" }',
            note:
              "A planned task whose Allowed paths overlap a held task's waits (" + ST + ":34-46).",
          },
        },
        {
          id: "build-2",
          from: "dispatcher",
          to: "stage",
          actor: "dispatcher",
          msg: "start-stage build",
          caption: "Build Stage job dispatched for Attempt 1.",
          delta: [
            { zone: "stage", key: "stage", value: "build · Attempt 1" },
            { zone: "dispatcher", key: "slots", value: "1 of 3" },
          ],
          refs: [SC + ":2931-2938"],
          detail: {
            shape: '{ type: "start-stage", issue, stage: "build", attempt, claim: claim.claim }',
            note:
              "Refused → paused, not an Attempt: a build refused before its Launcher started, for a reason only a maintainer can fix (a missing model key, a harness not wired), is paused and never retried (" +
              SC +
              ":2565-2593, " +
              RP +
              ":107-134).",
          },
        },
        {
          id: "build-3",
          from: "stage",
          to: "pr",
          actor: "stage",
          msg: "push + open PR",
          caption: "Builder pushes factory/<n>/attempt-1 and opens a pull request.",
          delta: [
            { zone: "pr", key: "branch", value: "factory/<n>/attempt-1" },
            { zone: "pr", key: "head", value: "<sha>" },
            { zone: "pr", key: "state", value: "open" },
          ],
          refs: [ST + ":123-129"],
          detail: {
            shape: "buildBranch = (issue, attempt) => `factory/${issue}/attempt-${attempt}`",
          },
        },
        {
          id: "build-4",
          from: "pr",
          to: "dispatcher",
          actor: "dispatcher",
          msg: "read: CI SUCCESS",
          same: ["attempt-1", "build#1"],
          caption: "Sweep finds the open PR on this Attempt's branch, CI green.",
          delta: [{ zone: "pr", key: "head", value: "<sha> · CI green" }],
          refs: [SC + ":3017-3021"],
          detail: {
            shape:
              'const pull = (issue.pulls ?? []).find(\n  (p) => p.state === "OPEN" && p.branch === buildBranch(issue.number, current.attempt));\nif (pull?.ci === "SUCCESS") …',
            note:
              "Red CI or a failure note: building → planned, one failed Attempt (" +
              SC +
              ":3000-3001, " +
              SC +
              ":3017-3047). A request for wider Allowed paths or unresolved build questions: needs-decision, not an Attempt (" +
              SC +
              ":2986-2998).",
          },
        },
        {
          id: "build-5",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state reviewing",
          caption:
            "Verified head: building → reviewing; Claim done; a rebuild closes older Attempts' PRs.",
          delta: [
            { zone: "issue", key: "state", value: "factory:reviewing" },
            { zone: "issue", key: "claim", value: "build#1 released (done)" },
            { zone: "stage", key: "stage", value: "none" },
          ],
          refs: [SC + ":3021-3027"],
          detail: {
            shape: 'actions.push(move("reviewing", "head-verified"), release("done"));',
            note:
              "reviewing is still a running state, so the task keeps its slot (" +
              ST +
              ":24-32; the count is by state, " +
              SC +
              ":1257-1260). On a rebuild (Attempt 2 or later), the same sweep then closes every other open pull request of the task on an earlier Attempt's branch, with one fixed engine comment naming the replacement (marker reason superseded-by-<n>). The close comes after the move and never holds it; it is retried while the task is in reviewing or checking. A pull request from a fork, a merged one, or one a person reopened is not closed, and branches are kept (" +
              SC +
              ":207-250, " +
              SC +
              ":3024-3025, " +
              SC +
              ":3207-3208, " +
              SC +
              ":3684).",
          },
        },
      ],
    },
    {
      id: "review",
      title: "Review records a check",
      settles: "Who decides the review passed, and what happens when it fails?",
      end: {
        "issue.state": "factory:checking",
        "issue.claim": "review released",
        "stage.stage": "none",
        pr: "factory/review success",
      },
      beats: [
        {
          id: "review-1",
          from: "dispatcher",
          to: "stage",
          actor: "dispatcher",
          msg: "start-stage review",
          caption: "Review Claim written; review Stage job dispatched.",
          delta: [{ zone: "stage", key: "stage", value: "review · Attempt 1" }],
          refs: [SC + ":3405-3415"],
          detail: {
            shape:
              'const claim = newClaim("review", issue.number, attempt);\n{ type: "claim", issue, claim, body: renderClaimComment(claim) }\n{ type: "start-stage", issue, stage: "review", attempt, claim: claim.claim }',
          },
        },
        {
          id: "review-2",
          from: "stage",
          to: "pr",
          actor: "stage",
          msg: "factory/review ✓",
          caption: "A trusted step records factory/review success on the head.",
          delta: [{ zone: "pr", key: "checks", value: "review ✓" }],
          refs: [CK + ":8-12", "GLOSSARY.md (Stage check writer)"],
          detail: {
            shape: "commit status on <sha>\n  context: factory/review\n  state:   success",
            note: "The Stage's agent never writes a Stage check; a shared trusted step does (GLOSSARY.md, Stage check writer). A review refused before its Launcher started writes an error check naming the refusal instead (cli/src/factory/checks/review.mjs:56-60).",
          },
        },
        {
          id: "review-3",
          from: "pr",
          to: "dispatcher",
          actor: "dispatcher",
          msg: "read factory/review",
          caption: "Sweep counts the check only if the engine's identity wrote it.",
          delta: [],
          refs: [SC + ":3218-3220"],
          detail: {
            shape:
              "// A new head has none, so a fix push is always reviewed again.\nconst check = engineStageCheck(read.statuses?.[pull.head], REVIEW_CONTEXT, isEngine);",
            note:
              "A factory/review failure releases the review Claim failed and, on an engine that runs the review-respond Stage, starts a Response round (chapter 5); on one that does not, it comments the findings and goes back to building with a new build Attempt (" +
              SC +
              ":3308-3331).",
          },
        },
        {
          id: "review-4",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state checking",
          caption: "reviewing → checking.",
          delta: [
            { zone: "issue", key: "state", value: "factory:checking" },
            { zone: "issue", key: "claim", value: "review#1 released (done)" },
            { zone: "stage", key: "stage", value: "none" },
          ],
          refs: [SC + ":3230-3240"],
          detail: {
            shape:
              '{ type: "set-state", issue, from: "reviewing", to: "checking", reason: "review-passed" },\n...releaseReviews("done")',
          },
        },
      ],
    },
    {
      id: "review-respond",
      title: "A failed review is answered in its pull request",
      settles: "What happens when the review fails, and when does a person decide?",
      disclaimer:
        "Chapter 5 is an example scenario: the review fails on the pull request that chapter 4 built.",
      start: [
        { zone: "issue", key: "state", value: "factory:reviewing" },
        { zone: "issue", key: "claim", value: "review#1 live" },
        { zone: "pr", key: "checks", value: "review ✗" },
      ],
      startNote:
        "Scenario premise: factory/review is a failure on the head, and the open Blocking threads are not all declined.",
      end: {
        "issue.state": "factory:queued",
        "issue.claim": "review#1 released (failed)",
        "stage.stage": "none",
        pr: "review ✗, a person has answered the request",
      },
      beats: [
        {
          id: "respond-1",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state review-responding",
          caption: "Review failed: Claim released failed, a round Claim written.",
          delta: [
            { zone: "issue", key: "state", value: "factory:review-responding" },
            {
              zone: "issue",
              key: "claim",
              value: "review#1 released (failed) · review-respond#1 live",
            },
            { zone: "stage", key: "stage", value: "review-respond · Attempt 1" },
          ],
          refs: [SC + ":3288", SC + ":3308", SC + ":2532-2559"],
          detail: {
            shape:
              'actions.push(...releaseReviews("failed"));\nif (responds) { toReviewResponding("reviewing"); continue; }',
            note:
              "No findings note and no rebuild: the round reads the open threads of the pull request. An engine that does not run the Stage keeps the old rebuild (" +
              SC +
              ":3309-3331).",
          },
        },
        {
          id: "respond-2",
          from: "stage",
          to: "pr",
          actor: "stage",
          msg: "push the response head",
          caption: "The settle job notes the head, then pushes to the pull request's branch.",
          delta: [{ zone: "pr", key: "checks", value: "new head, no checks yet" }],
          refs: [RW + ":249-254", RN + ":15-17"],
          detail: {
            shape:
              "<!-- factory:review-response v=1 head=<failed head> next=<new head> -->\npush to the pull request's branch (never forced), then replies and Verdicts",
            note: "The sweep knows a head is the round's by that note alone. The settle job runs in the factory-publish environment, with the Factory's App.",
          },
        },
        {
          id: "respond-3",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state reviewing",
          caption: "Response head seen: round released done, new head reviewed.",
          delta: [
            { zone: "issue", key: "state", value: "factory:reviewing" },
            { zone: "issue", key: "claim", value: "review-respond#1 released (done)" },
            { zone: "stage", key: "stage", value: "none" },
          ],
          refs: [SC + ":3543-3595"],
          detail: {
            shape: 'actions.push(move("reviewing", response ? "response-pushed" : "head-moved"));',
            note: "A review that then passes goes to checking as in chapter 4. One that fails again starts the next round, until max_attempts.",
          },
        },
        {
          id: "respond-4",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "rebuild instead",
          caption: "A round that cannot run falls back to a rebuild.",
          delta: [
            { zone: "issue", key: "state", value: "factory:building" },
            {
              zone: "issue",
              key: "claim",
              value: "review-respond#1 released (stopped) · build#2 live",
            },
            { zone: "stage", key: "stage", value: "build · Attempt 2" },
          ],
          refs: [SC + ":3450-3463", SC + ":3482-3490", SC + ":3604"],
          detail: {
            shape:
              'rebuildInstead(refused ? "gate-refused" : "caller-missing", failure);\n// round Claim released stopped, then a build Claim from main\nmove("building", reason)',
            note: "The failed review was counted when the round started and the round ran nothing, so the fallback adds no Attempt. With the Attempts used up the task goes to needs-decision instead.",
          },
        },
        {
          id: "respond-5",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "Decision Request (no head)",
          caption: "Or instead, a round that pushed nothing: its Claim is released failed.",
          delta: [
            { zone: "issue", key: "note", value: "Decision Request (review-respond)" },
            { zone: "issue", key: "state", value: "factory:needs-decision" },
            { zone: "issue", key: "claim", value: "review-respond#1 released (failed)" },
            { zone: "stage", key: "stage", value: "none" },
          ],
          refs: [SC + ":3482-3490", SC + ":3650-3651", RR + ":35"],
          detail: {
            shape:
              'actions.push({ type: "release", issue, commentId, reason: ended === "error" ? "error" : "failed" });\n...askAboutReview(pull, "no-head", 0), move("needs-decision", "round-no-head")',
            note:
              "A round that timed out is released expired by cancelAndRelease instead (" +
              SC +
              ":3626-3629). The request has a fixed text and quotes no thread; it is posted once, until a Claim is newer than it.",
          },
        },
        {
          id: "respond-6",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "Decision Request (held)",
          caption:
            "Or, from reviewing: only declined Blocking threads fail it, so no round starts.",
          delta: [
            { zone: "issue", key: "note", value: "Decision Request (review-respond)" },
            { zone: "issue", key: "state", value: "factory:needs-decision" },
            { zone: "issue", key: "claim", value: "review#1 released (failed)" },
            { zone: "stage", key: "stage", value: "none" },
          ],
          refs: [SC + ":3250-3261"],
          detail: {
            shape:
              'actions.push(...releaseReviews("failed"), ...askAboutReview(pull, "held", pull.reviewHeld),\n  { type: "set-state", issue, from: "reviewing", to: "needs-decision", reason: "review-held" });',
            note: "No round Claim exists on this path: the review Claim is the one released.",
          },
        },
        {
          id: "respond-7",
          from: "person",
          to: "issue",
          actor: "person",
          msg: "answer 1, 2 or 3",
          caption: "Re-review, another round or rebuild; then needs-decision becomes queued.",
          delta: [
            { zone: "issue", key: "state", value: "factory:queued" },
            { zone: "person", key: "move", value: "answer" },
          ],
          refs: [RR + ":12-16", SC + ":4752", SC + ":4783"],
          detail: {
            shape:
              '1 re-review: a new review on the same head\n2 another round: toReviewResponding("queued", "round-answered")\n3 rebuild: plan and build again from main',
            note: "An answer that names no option moves the task back to needs-decision with a note. An answer is used once, and it starts the Attempts again.",
          },
        },
      ],
    },
    {
      id: "checks",
      title: "QA and security, side by side",
      settles: "What does ready-to-merge require?",
      start: [
        { zone: "issue", key: "state", value: "factory:checking" },
        { zone: "issue", key: "claim", value: "review#1 released (done)" },
        { zone: "pr", key: "checks", value: "review ✓" },
        { zone: "stage", key: "stage", value: "none" },
      ],
      end: {
        "issue.state": "factory:ready-to-merge",
        "issue.claim": "none live",
        "stage.stage": "none",
        pr: "review, qa, security success",
      },
      beats: [
        {
          id: "checks-1",
          from: "dispatcher",
          to: "stage",
          actor: "dispatcher",
          msg: "start qa + security",
          caption: "QA and security Stages start, each under its own Claim.",
          delta: [{ zone: "stage", key: "stage", value: "qa + security" }],
          refs: [SC + ":304", SC + ":1654", SC + ":4214-4220", ST + ":67"],
          detail: {
            shape:
              '/** The Stages that run from `checking`, each under its own Claim. */\nconst CHECK_STAGES = ["qa", "security"];',
            note:
              "A Claim is read back against the Claims of its own Stage only, so QA and security, which start together, do not compete (" +
              SH +
              ":85-94).",
          },
        },
        {
          id: "checks-2",
          from: "stage",
          to: "pr",
          actor: "stage",
          msg: "factory/qa ✓",
          caption: "factory/qa success recorded on the head.",
          delta: [{ zone: "pr", key: "checks", value: "review ✓ qa ✓" }],
          refs: [CK + ":10"],
          detail: { shape: "commit status on <sha>\n  context: factory/qa\n  state:   success" },
        },
        {
          id: "checks-3",
          from: "stage",
          to: "pr",
          actor: "stage",
          msg: "factory/security passed",
          caption: "factory/security success with description exactly passed.",
          delta: [{ zone: "pr", key: "checks", value: "review ✓ qa ✓ security ✓" }],
          refs: [CK + ":11", SEC + ":110-115"],
          detail: {
            shape:
              'commit status on <sha>\n  context:     factory/security\n  state:       success\n  description: passed   (or "passed (carried from <sha7>)")',
          },
        },
        {
          id: "checks-4",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state ready-to-merge",
          caption: "Both pass: checking → ready-to-merge.",
          delta: [
            { zone: "issue", key: "state", value: "factory:ready-to-merge" },
            { zone: "issue", key: "claim", value: "none live" },
            { zone: "stage", key: "stage", value: "none" },
            { zone: "dispatcher", key: "slots", value: "0 of 3" },
          ],
          refs: [SC + ":4102-4114"],
          detail: {
            shape:
              'if (qa?.state === "success" && securityPassed(security))\n  closeStageClaims(), { type: "set-state", issue, from: "checking", to: "ready-to-merge", reason: "checks-passed" }',
            note:
              "Either check failing: back to building, new build Attempt (" +
              SC +
              ":4319-4343). ready-to-merge holds no slot (" +
              ST +
              ":24-32).",
          },
        },
      ],
    },
    {
      id: "merge",
      title: "The merge gate",
      settles: "Does the Factory merge by itself?",
      end: {
        "issue.state": "factory:merged",
        "issue.claim": "none",
        "stage.stage": "none",
        pr: "MERGED",
      },
      beats: [
        {
          id: "merge-1",
          from: "dispatcher",
          to: "gate",
          actor: "dispatcher",
          msg: "run gate on <sha>",
          caption: "Sweep runs the gate on the PR's exact head.",
          delta: [],
          refs: [GT + ":35-43"],
          detail: {
            shape: "gateActions({ issue, pull, read, cfg, … }) → decideGate(facts) → actions",
          },
        },
        {
          id: "merge-2",
          in: "gate",
          actor: "dispatcher",
          caption: "Risk tier: highest of plan, risk rules, risk: label; Guarded path → high.",
          delta: [{ zone: "gate", key: "tier", value: "low" }],
          refs: [GC + ":84-114"],
          detail: {
            shape:
              "gateTier({ plan, rulesText, files, lines, labels }) → { tier, reasons }\nunreadable plan, diff or size → high; Guarded path → high",
            note: "This story's task is low, the premise of the prediction that follows.",
          },
        },
        {
          id: "merge-3",
          in: "gate",
          actor: "dispatcher",
          caption: "All facts hold; mode is shadow, so decision is comment-only.",
          delta: [{ zone: "gate", key: "decision", value: "merge (shadow)" }],
          refs: [GC + ":48-60", GT + ":42-43", CFG + ":52"],
          detail: {
            shape:
              '{ decision: "merge", head, tier: "low", mode: "shadow" }\nmerge → gate-comment, then in `on` a merge action; in `shadow` the comment alone ("would merge")',
          },
        },
        {
          id: "merge-4",
          from: "gate",
          to: "pr",
          actor: "dispatcher",
          msg: "gate comment: would merge",
          caption: "Gate comment says it would merge; nothing is merged.",
          delta: [{ zone: "pr", key: "state", value: "open · gate comment" }],
          refs: [GT + ":42-43", GT + ":196-199", "cli/src/factory/gate/comment.mjs:55"],
          detail: {
            shape:
              'const merges = decision.decision === "merge" && decision.mode === "on";\nif (merges) actions.push({ type: "merge", … });   // not in shadow\ncomment line in shadow: "Would merge at <sha>."',
          },
        },
        {
          id: "merge-5",
          from: "person",
          to: "pr",
          actor: "person",
          msg: "merge",
          caption: "A person merges the pull request.",
          delta: [
            { zone: "pr", key: "state", value: "MERGED" },
            { zone: "person", key: "move", value: "merge the PR" },
          ],
          refs: [GC + ":221", MV + ":6-7"],
          detail: {
            shape: "pull request state: OPEN → MERGED",
            note:
              "No forward jump is a Human move: a person who wants to merge merges (" +
              MV +
              ":6-7).",
          },
        },
        {
          id: "merge-6",
          from: "dispatcher",
          to: "issue",
          actor: "dispatcher",
          msg: "set-state merged",
          caption: "Gate sees it merged: ready-to-merge → merged.",
          delta: [{ zone: "issue", key: "state", value: "factory:merged" }],
          refs: [GT + ":37", GT + ":65-71"],
          detail: {
            shape:
              '{ type: "set-state", issue, from: "ready-to-merge", to: "merged", reason: "merged-by-a-person" }',
          },
        },
      ],
    },
    {
      id: "tune",
      title: "Watch and tune the Factory",
      settles: "How does the Factory earn the right to merge by itself, and what pulls it back?",
      disclaimer:
        "Chapter 8 is an example scenario: the numbers are the bars the code requires, not agent-kit's own history.",
      start: [{ zone: "gate", key: "phase", value: "2 (scenario)" }],
      startNote:
        "Scenario premise: the config already matches Phase 2 (plan_approval high, merge.mode shadow). agent-kit's own config is Phase 0 or 1.",
      end: {
        "report.phase": "2 (Unsupervised plans)",
        "gate.mode": "on (acting shadow: tripped)",
        "gate.phase": "3 (configured), acting as 2",
        "control.trip": "tripped",
      },
      beats: [
        {
          id: "tune-1",
          from: "issue",
          to: "report",
          actor: "report",
          msg: "read 30 days",
          caption: "Report reads 30 days of release comments, gate comments and merges.",
          delta: [{ zone: "report", key: "window", value: "30d" }],
          refs: [RC + ":1-3", RC + ":19-26", ADR44 + ":7"],
          detail: {
            shape:
              "agent-kit factory report [--since 30d] [--json] [--gate] [--recovery-records <path>] [--recovery-identity <login>]\nreads and never posts: every gh call is a GET or a GraphQL query",
            note:
              "The tracker is the source of truth for metrics: the report computes from release comments, gate comments, Stage checks, label events and pull requests, never from the Run Record sink (" +
              ADR44 +
              ":7, :17). It counts the Claims of both engines: the comment's author, not its engine= field, is what makes a Claim trusted (" +
              FA +
              ":111-122). The Factory dashboard shows it live, read-only (docs/factory/dashboard.md).",
          },
        },
        {
          id: "tune-2",
          in: "report",
          actor: "report",
          caption: "Six metrics per Risk tier; lead time and revert also per merge path.",
          delta: [{ zone: "report", key: "metrics", value: "per tier + path" }],
          refs: [RM + ":53-73", RM + ":87-123", ADR44 + ":11"],
          detail: {
            shape:
              "metricsOf → terminal, merged, not_merged, merge_rate, first_pass,\n  lead_time_seconds (median, p90), escalation, revert, tokens\ntiers: low, medium, high, unplanned\nmerge paths (person, gate): merged, lead_time_seconds, revert",
            note:
              "The six metrics are merge rate, first-pass success, lead time, escalation, revert and tokens per merged pull request (" +
              ADR44 +
              ":7). The brief gives no scenario values for them, so the stage shows none.",
          },
        },
        {
          id: "tune-3",
          in: "report",
          actor: "report",
          derived: true,
          caption: "Config matches Phase 2; shadow bar on low met: 20 decisions, 14 days.",
          delta: [
            { zone: "report", key: "phase", value: "2 (Unsupervised plans)" },
            { zone: "report", key: "next", value: "3: bar met" },
          ],
          refs: [RO + ":16-36", RO + ":54-65", RO + ":115-153", GS + ":19-20", GS + ":73-86"],
          detail: {
            shape:
              "Phase 2: Kill switch true, plan_approval high, merge.mode shadow, auto_tiers [low]\n2 → 3 bar: the shadow bar on low, and a low revert rate of 0\nSHADOW_BAR = { decisions: 20, days: 14, revert_days: 7 }",
            note:
              "Scenario values (derived): this beat is an example, not a reading of agent-kit's tracker. A decision is confirmed when a person merged the judged head unchanged; any divergence fails the bar (" +
              GS +
              ":10-12, :80).",
          },
        },
        {
          id: "tune-4",
          from: "report",
          to: "person",
          actor: "report",
          msg: "next bar met",
          caption: "Report says the next bar is met; it changes nothing itself.",
          delta: [],
          refs: [RO + ":135-153", RC + ":1-3"],
          detail: {
            shape:
              'rollout: { phase: 2, name: "Unsupervised plans",\n  next: { phase: 3, bar: "the shadow bar on low, and a low revert rate of 0", met: true } }',
            note:
              "The report never moves a phase. A phase is never a config key: it is read off the config values (" +
              RO +
              ":1-3).",
          },
        },
        {
          id: "tune-5",
          from: "person",
          to: "pr",
          actor: "person",
          msg: "PR: merge.mode on",
          caption: "Person's PR sets merge.mode on: a Guarded path, so a person merges it.",
          delta: [
            { zone: "pr", key: "branch", value: "config PR" },
            { zone: "pr", key: "head", value: "not shown" },
            { zone: "pr", key: "checks", value: "not shown" },
            { zone: "pr", key: "state", value: "MERGED by a person" },
            { zone: "person", key: "move", value: "merge config PR" },
          ],
          refs: [GU + ":11-26", GC + ":111", GC + ":289", GC + ":65-69"],
          detail: {
            shape:
              '.github/factory/config.json\n  "merge": { "mode": "on", "auto_tiers": ["low"] }',
            note: "The config is a Guarded path: touching it raises the tier to high and is a hold reason, and high is never an auto tier, so the gate never merges it.",
          },
        },
        {
          id: "tune-6",
          in: "gate",
          actor: "dispatcher",
          caption: "Gate mode is now on: low-tier tasks merge themselves.",
          delta: [
            { zone: "gate", key: "mode", value: "on" },
            { zone: "gate", key: "phase", value: "3 (configured)" },
          ],
          refs: [GC + ":48-60", GT + ":196-199", GC + ":37"],
          detail: {
            shape:
              'gateMode("on", { state: "none" }) → { mode: "on" }\nmerge decision in on → gate comment, then a merge action (factory-merge)',
            note:
              "The trip is read only where the gate can merge: when merge.mode is on (" +
              SH +
              ":153-155).",
          },
        },
        {
          id: "tune-7",
          in: "control",
          actor: "dispatcher",
          derived: true,
          caption: "A gate-made merge is reverted within 7 days: trip marker posted.",
          delta: [{ zone: "control", key: "trip", value: "tripped" }],
          refs: [TR + ":1-8", TR + ":60-72", FA + ":29"],
          detail: {
            shape:
              "<!-- factory:trip v=1 at=<ISO time of the revert or regression> state=tripped -->",
            note:
              "Scenario event (derived). A revert of a pull request the gate merged, or a regression issue linking one, within 7 days of the merge, trips the gate (" +
              TR +
              ":1-3).",
          },
        },
        {
          id: "tune-8",
          from: "control",
          to: "gate",
          actor: "dispatcher",
          msg: "trip: tripped",
          caption: "Tripped: on acts as shadow until cleared and the bar is met again.",
          delta: [
            { zone: "gate", key: "mode", value: "on (acting shadow: tripped)" },
            { zone: "gate", key: "phase", value: "3 (configured), acting as 2" },
          ],
          refs: [GC + ":48-60", TR + ":8-11", TR + ":76-86"],
          detail: {
            shape:
              'gateMode("on", { state: "tripped" }) → { mode: "shadow", why: "tripped" }\ncleared only by a person with write access editing state=tripped to state=cleared,\nand on returns only once the shadow bar is met again, counted from the trip',
            note:
              "The report still reads Phase 3 from the config values alone (" +
              RO +
              ':54-64); "acting as 2" is this page\'s reading of the gate acting as shadow.',
          },
        },
      ],
    },
  ],
  checkpoints: [
    {
      id: "cp-refusal",
      before: "build-3",
      question: "The build Stage's model key is missing. What happens to the task?",
      choices: [
        "It fails and counts one Attempt",
        "The engine adds factory:paused, releases the Claim paused, and comments the fix: no Attempt",
        "It goes to needs-decision",
      ],
      correct: 1,
      why: "A refusal only a maintainer can fix is a pause, not a failure.",
      refs: [RP + ":107-134", SC + ":2567-2584"],
    },
    {
      id: "cp-new-head",
      before: "review-3",
      question:
        "The builder pushes a fix commit after review passed. What happens to factory/review?",
      choices: [
        "It carries over to the new head",
        "The new head has no checks, so review runs again",
        "The gate merges without it",
      ],
      correct: 1,
      why: "Stage checks belong to one head commit; a new head starts with none.",
      refs: [SC + ":3218-3219", "GLOSSARY.md (Stage check)"],
    },
    {
      id: "cp-shadow",
      before: "merge-3",
      question:
        "Review, QA and security passed and the tier is low. In agent-kit today, does the gate merge?",
      choices: [
        "Yes: low is in auto_tiers",
        "No: the mode is shadow, so it only comments and a person merges",
        "No: every merge needs plan approval",
      ],
      correct: 1,
      why: "agent-kit's config sets merge.mode to shadow; only on dispatches a merge.",
      refs: [CFG + ":52", GT + ":196"],
    },
    {
      id: "cp-report",
      before: "tune-4",
      question: "The report shows the next bar met. What happens to the config?",
      choices: [
        "The report raises the phase",
        "Nothing, until a person opens a PR to the config, which the gate never auto-merges",
        "The gate switches to on at its next sweep",
      ],
      correct: 1,
      why: "The report only reads, and the config is a Guarded path.",
      refs: [RC + ":1-3", GU + ":11-26"],
    },
  ],
  halts: [
    {
      id: "halt-answer",
      before: "plan-5",
      waitsOn: "A person reads the plan and answers the Decision Request.",
      gate: "Answer and set factory:queued",
      refs: [MV + ":15"],
    },
    {
      id: "halt-merge",
      before: "merge-5",
      waitsOn: "A person merges the pull request.",
      gate: "Merge the pull request",
      refs: [MV + ":6-7"],
    },
    {
      id: "halt-promote",
      before: "tune-5",
      waitsOn: "A person decides whether to promote the Factory to Phase 3.",
      gate: "Open the config PR (Phase 3)",
      refs: [RC + ":1-3", GU + ":11-26"],
    },
  ],
  inspect: {
    "report:window": {
      title: "Report window",
      shape:
        "agent-kit factory report [--since 30d] [--json] [--gate] [--recovery-records <path>] [--recovery-identity <login>]\ndefault window 30d; counted over tasks that reached a terminal state in it\nreads the tracker, and local record files only when --recovery-records is given, with the maintainer's own gh; never posts",
      refs: [RC + ":1-3", RC + ":19-26", ADR44 + ":11"],
    },
    "report:metrics": {
      title: "Metrics",
      shape:
        "terminal, merged, not_merged, merge_rate, first_pass,\nlead_time_seconds (median, p90), escalation, revert, tokens\nby tier: low, medium, high, unplanned\nby merge path (person, gate): merged, lead time, revert\nrevert window: REVERT_DAYS = 7",
      refs: [RM + ":53-73", RM + ":87-123", FA + ":29"],
    },
    "report:phase": {
      title: "Rollout phase",
      shape:
        "matched from the config values (Kill switch, plan_approval, merge.mode, auto_tiers)\n0 Installed · 1 Staged · 2 Unsupervised plans · 3 Auto-merge low · 4 Auto-merge medium\nagent-kit's config: Phase 0 or 1 (the Kill switch decides)",
      refs: [RO + ":16-36", RO + ":54-65", CFG + ":4", CFG + ":52"],
    },
    "report:next": {
      title: "Next bar",
      shape:
        "0 → 1: none; the owner turns the Kill switch on\n1 → 2: STAGED_BAR on low and medium, and revert rate 0\n2 → 3: the shadow bar on low, and a low revert rate of 0\n3 → 4: the same on medium\nthe report never moves a phase",
      refs: [RO + ":39-45", RO + ":135-153", GS + ":19-20"],
    },
    "issue:state": {
      title: "State label",
      shape:
        "one of twelve, in order: queued, planning, planned, building, reviewing,\n  review-responding, checking, resolving, repairing-ci, ready-to-merge, merged, needs-decision (prefix factory:)\nmarkers, never states: factory:paused, factory:spec\nholds a slot: planning, building, reviewing, review-responding, checking, resolving, repairing-ci\nholds Allowed paths: building, reviewing, review-responding, checking, resolving, repairing-ci, ready-to-merge",
      refs: [ST + ":5", ST + ":8-21", ST + ":24-32", ST + ":38-46", ST + ":48"],
    },
    "issue:ready": {
      title: "Entry label",
      shape:
        "ready-for-agent: the one label the sweep reads besides the Factory labels\nqueued without it → comment, needs-decision",
      refs: [ST + ":52", SC + ":4653-4669"],
    },
    "issue:claim": {
      title: "Claim comment",
      shape:
        "engine, Stage, Attempt, expiry; read back after writing; never a state\nread back against the Claims of the same Stage only\nexpiry = the Stage's minutes + CLAIM_GRACE_MINUTES (15); a security Claim under a confidential policy lasts 120 minutes more",
      refs: ["GLOSSARY.md (Claim)", SH + ":85-94", ST + ":92-94", ST + ":116", ST + ":121"],
    },
    "issue:note": {
      title: "Plan comment or Decision Request",
      shape:
        "Plan header: Risk tier, Task size, Allowed paths, test plan, questions or split\nDecision Request kinds: questions, approval, criteria, attempts, security, conflict, resolutions",
      refs: ["GLOSSARY.md (Plan header)", DP + ":98-128", DR + ":9-19"],
    },
    "dispatcher:trigger": {
      title: "Sweep trigger",
      shape:
        "issues: labeled, unlabeled, closed\npull_request: closed\nworkflow_dispatch\ncron */15 * * * *",
      refs: [WF + ":14-21"],
    },
    "dispatcher:slots": {
      title: "Slots",
      shape:
        "max_running = 3\na task in planning, building, reviewing or checking holds one\na paused task holds none",
      refs: [ST + ":24-32", ST + ":79", SC + ":1259-1262"],
    },
    "control:trip": {
      title: "Trip marker",
      shape:
        "<!-- factory:trip v=1 at=<ISO> state=(tripped|cleared) -->\nwritten by the engine on the control issue; cleared by a person with write access\nread only when merge.mode is on; while tripped, on acts as shadow",
      refs: [TR + ":6", TR + ":20-22", TR + ":76-86", SH + ":155-156", GC + ":48-60"],
    },
    "control:budget": {
      title: "Daily cap notices",
      shape:
        "BUDGET_THRESHOLDS = [80, 100] percent\n<!-- factory:budget-notice v=1 day=<UTC day> threshold=<80|100> -->\none comment per threshold per UTC day\nagent-kit: budget.daily_tokens 8000000",
      refs: [BU + ":22", BU + ":212-214", CFG + ":48"],
    },
    "person:move": {
      title: "Human move",
      shape:
        "one of seven: enter, enter a spec, pause / unpause, needs-decision, answer, restart, withdraw\nevery other hand move on a Factory label is reverted\nno forward jump: a person who wants to merge merges\nthe engine may itself add factory:paused on a refusal or a security hold, factory:queued when it enters a spec and factory:needs-decision on a nested spec; only a person removes factory:paused",
      refs: [MV + ":1-7", "cli/src/factory/labels/reconcile.mjs:153-162"],
    },
    "pr:branch": {
      title: "Build branch",
      shape:
        "factory/<issue>/attempt-<n>\nonly the open PR on this Attempt's branch answers the build Claim\nonce it is verified, the earlier Attempts' open PRs are closed (branches kept)",
      refs: [SC + ":208-251", ST + ":123-129", SC + ":3017-3020"],
    },
    "pr:head": {
      title: "Head commit and CI",
      shape: "verified head: open PR, on the Attempt's branch, CI green",
      refs: [SC + ":3021-3023", "GLOSSARY.md (Verified head)"],
    },
    "pr:checks": {
      title: "Stage checks",
      shape:
        'contexts: factory/review, factory/qa, factory/security\nstates: pending, success, failure, error\ncounts only when the engine\'s identity wrote it; a new head has none\nsecurity passes only as success with description exactly "passed"\nreview and security may be error carrying a refusal',
      refs: [
        CK + ":8-15",
        SC + ":3218-3220",
        SEC + ":110-115",
        "cli/src/factory/checks/review.mjs:59-60",
        SEC + ":42-43",
      ],
    },
    "pr:state": {
      title: "Pull request state",
      shape: "open → MERGED; in shadow a person merges",
      refs: [GC + ":221", CFG + ":52"],
    },
    "stage:stage": {
      title: "Stage job",
      shape:
        "planning → plan, building → build, reviewing → review,\nchecking → qa (security runs beside it), resolving → resolve,\nrepairing-ci → ci-repair (a head is handed here only when opted in)\nnever moves a label: the plan arrives as a comment; review, QA and\nsecurity results arrive as Stage checks written by a trusted step\nrefused → paused, not an Attempt (plan, build, review, review-respond, security, resolve, ci-repair; never qa)",
      refs: [ST + ":67-76", "GLOSSARY.md (Stage check writer)", RP + ":21-22", RP + ":107-134"],
    },
    "gate:mode": {
      title: "Gate mode",
      shape:
        "off | shadow | on\nagent-kit: shadow (decides and comments, never merges)\non acts as shadow while tripped, while the trip is unreadable,\nor until the shadow bar is met again since the trip",
      refs: [GC + ":35", CFG + ":52", GT + ":42-43", GC + ":48-60"],
    },
    "gate:phase": {
      title: "Config phase (page reading)",
      shape:
        "the Rollout phase the config values match; not a gate setting\nagent-kit: plan_approval low, merge.mode shadow → Phase 0 or 1 (the Kill switch decides)\nthe code defaults (high, off) match no phase",
      refs: [RO + ":16-36", RO + ":54-65", CFG + ":4", CFG + ":52", ST + ":86", ST + ":88"],
    },
    "gate:tier": {
      title: "Risk tier",
      shape:
        "highest of: the plan's tier, the risk rules on the final diff, a risk:<tier> label\nGuarded path, or an unreadable plan, diff or size → high",
      refs: [GC + ":84-114"],
    },
    "gate:decision": {
      title: "Gate comment",
      shape:
        'decision: merge | update | hold | back-to-checking | merged\ncarries tier and reasons, and the mode it acted in\nshadow: "Would merge at <sha>."  tier only: "Held: tier <t> only (would merge at <sha>)."',
      refs: [
        GC + ":155-169",
        "cli/src/factory/gate/comment.mjs:55",
        "cli/src/factory/gate/comment.mjs:66",
      ],
    },
  },
};

export const MANIFEST = {
  factoryStates: [
    "queued",
    "planning",
    "planned",
    "building",
    "reviewing",
    "review-responding",
    "checking",
    "resolving",
    "repairing-ci",
    "ready-to-merge",
    "merged",
    "needs-decision",
  ],
  runningStates: [
    "planning",
    "building",
    "reviewing",
    "review-responding",
    "checking",
    "resolving",
    "repairing-ci",
  ],
  heldStates: [
    "building",
    "reviewing",
    "review-responding",
    "checking",
    "resolving",
    "repairing-ci",
    "ready-to-merge",
  ],
  pausedLabel: "factory:paused",
  readyLabel: "ready-for-agent",
  stageCheckContexts: ["factory/review", "factory/qa", "factory/security"],
  guardedPaths: [
    ".github/factory/**",
    ".github/workflows/**",
    ".github/agent-factory/**",
    ".security/**",
    ".agent-kit/harnesses/**",
    "security/threat-model.md",
    "security/findings-ledger.md",
  ],
  mergeModes: ["off", "shadow", "on"],
  gateDecisions: ["merge", "update", "resolve", "hold", "back-to-checking", "merged"],
  codeDefaultPlanApproval: "high",
  invalidConfigPlanApproval: "low",
  agentKitConfigPlanApproval: "low",
  exampleConfigPlanApproval: "low",
  codeDefaultMergeMode: "off",
  agentKitConfigMergeMode: "shadow",
  exampleConfigMergeMode: "shadow",
  autoTiers: ["low"],
  maxRunning: 3,
  maxAttempts: 3,
  claimGraceMinutes: 15,
  dispatcherCron: "*/15 * * * *",
  buildBranchPattern: "factory/<issue>/attempt-<n>",
  refusableStages: [
    "plan",
    "build",
    "review",
    "review-respond",
    "security",
    "resolve",
    "ci-repair",
  ],
  refusalValues: ["credential:<secret>", "advisories-token", "threat-pack", "harness:<name>"],
  releaseOutcomes: [
    "done",
    "failed",
    "error",
    "stopped:turns",
    "stopped:minutes",
    "stopped:tokens",
  ],
  releaseReasons: [
    "no-code",
    "agent-failed",
    "limit-turns",
    "limit-minutes",
    "limit-tokens",
    "no-result",
    "refused",
  ],
  rolloutPhases: [
    { phase: 0, name: "Installed", kill: "false", plan: "low", mode: "shadow", tiers: ["low"] },
    { phase: 1, name: "Staged", kill: "true", plan: "low", mode: "shadow", tiers: ["low"] },
    {
      phase: 2,
      name: "Unsupervised plans",
      kill: "true",
      plan: "high",
      mode: "shadow",
      tiers: ["low"],
    },
    { phase: 3, name: "Auto-merge low", kill: "true", plan: "high", mode: "on", tiers: ["low"] },
    {
      phase: 4,
      name: "Auto-merge medium",
      kill: "true",
      plan: "high",
      mode: "on",
      tiers: ["low", "medium"],
    },
  ],
  stagedBar: { terminal: 10, days: 7, merge_rate: 0.7, first_pass: 0.5, escalation: 0.3 },
  shadowBar: { decisions: 20, days: 14, revert_days: 7 },
  gateTiers: ["low", "medium"],
  budgetThresholdsPercent: [80, 100],
  agentKitConfigDailyTokens: 8000000,
  reportRevertDays: 7,
  reportDefaultWindow: "30d",
  reportMetrics: [
    "terminal",
    "merged",
    "not_merged",
    "merge_rate",
    "first_pass",
    "lead_time_seconds",
    "escalation",
    "revert",
    "tokens",
  ],
};
