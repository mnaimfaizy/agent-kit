// Data for docs/explainers/team-run-board.html (the Team Run's Shared Board). Every fact comes from
// the brief, checked against source at main 04f5370; refs are repository-relative. The scenario
// (spec #400, @alex, @sam, @priya, branch names, heads, times and the question's text) is
// illustrative; every rule it follows is cited.
const TEAM = "skills/orchestrate/TEAM.md";
const RUN = "skills/orchestrate/RUN.md";
const TRK = "skills/orchestrate/TRACKERS.md";
const GH = "skills/orchestrate/trackers/github.md";
const GL = "skills/orchestrate/trackers/gitlab.md";
const CFG = "skills/orchestrate/config.mjs";
const REC = "skills/orchestrate/records.mjs";
const SKILL = "skills/orchestrate/SKILL.md";
const BOARD = "skills/orchestrate/pages/board.mjs";
const MATES = "skills/orchestrate/pages/teammates.mjs";
const CONF = "skills/orchestrate/CONFIG.md";
const ADR14 = "docs/adr/0014-a-team-runs-shared-board-is-one-single-writer-row-per-ticket.md";
const ADR15 =
  "docs/adr/0015-the-shared-board-is-a-published-projection-of-each-local-run-folder.md";

export const P = { TEAM, RUN, TRK, GH, GL, CFG, REC, SKILL, BOARD, MATES, CONF, ADR14, ADR15 };

export const RUN_ID = "2026-12-01-spec-400";

// ---- the tracker operations (TRACKERS.md's table), with GitHub's command where the page shows one
export const OPS = {
  viewer: {
    kind: "read",
    gives: "The signed-in user's login: the teammate whose tickets this run builds.",
    refs: [TRK + ":7"],
  },
  "spec-tickets": {
    kind: "read",
    gives:
      "Each of the spec's tickets: its number, title, open or closed, its assignees' logins and its labels. Read again just before every row or label write, for the ticket's current assignees.",
    refs: [TRK + ":8"],
  },
  blockers: {
    kind: "read",
    gives:
      'The issues that block one ticket: the tracker\'s own blocking links, and a "Blocked by" list in its description.',
    refs: [TRK + ":9"],
  },
  merged: {
    kind: "read",
    gives:
      "Whether a ticket's pull request is merged into the Base branch: the pull request that closes it, and its state.",
    refs: [TRK + ":10"],
  },
  public: {
    kind: "read",
    gives: "Whether the repository is public, so readable by anyone.",
    refs: [TRK + ":11"],
  },
  labels: {
    kind: "read",
    gives: "The names of the repository's labels, to find which state labels are missing.",
    refs: [TRK + ":12"],
  },
  "create-label": {
    kind: "write as the human, asked",
    gives:
      "Create one state label in the repository. Never routine: the Dispatch Plan asks once for all the missing labels.",
    refs: [TRK + ":13"],
  },
  row: {
    kind: "read",
    gives:
      "A ticket's Shared Board row comments: each comment that carries the row's hidden marker, with its id, its author's login, its body and when it was last changed.",
    refs: [TRK + ":14", GH + ":80-81"],
    github:
      "gh api --paginate repos/<owner>/<repo>/issues/<n>/comments \\\n  --jq '.[] | select(.body | contains(\"<!-- orchestrate:shared-board-row \")) | {id, author: .user.login, updated_at, body}'",
  },
  "write-row": {
    kind: "routine write",
    gives:
      "Create a ticket's row comment, or edit it by its comment id, with a body from a file. Approved once at \"go\", for this teammate's own tickets only, and the last write of one handed off.",
    refs: [TRK + ":15", GH + ":89-90"],
    github:
      "gh api repos/<owner>/<repo>/issues/<n>/comments -F body=@<file> --jq .id\ngh api -X PATCH repos/<owner>/<repo>/issues/comments/<id> -F body=@<file> --jq .id",
  },
  "set-state": {
    kind: "routine write",
    gives:
      "Set a ticket's single state label: add the one for its coarse state, remove any other of the six, and read its labels back. Approved with the row.",
    refs: [TRK + ":16", GH + ":100-103"],
    github:
      'gh api -X POST repos/<owner>/<repo>/issues/<n>/labels -f "labels[]=<new>"\n(each other state label, encoded with Node) gh api -X DELETE "repos/<owner>/<repo>/issues/<n>/labels/$encoded"\ngh issue view <n> --json labels --jq \'.labels[].name\'',
  },
  "close-ticket": {
    kind: "routine write",
    gives:
      'Close a ticket merged into a Base branch that is not the default branch, with a note naming it. Approved once at "go", for this teammate\'s own tickets only.',
    refs: [TRK + ":17"],
  },
  "pull-head": {
    kind: "read",
    gives:
      "The head branch and commit of an open pull request, to test-merge this teammate's branch against a teammate's.",
    refs: [TRK + ":18"],
  },
  "pull-state": {
    kind: "read",
    gives:
      "A pull request's state, its target branch and its head commit: what step 7 checks it against, and how a push shows.",
    refs: [TRK + ":19"],
  },
  "pull-closes": {
    kind: "read",
    gives: "Whether a pull request's description closes a given ticket.",
    refs: [TRK + ":20"],
  },
  "pull-merge-state": {
    kind: "read",
    gives:
      "The pull request's merge state against the Base branch, as one of four results: `behind`, `not-known`, `no-change` or `unrecognised`. An `unrecognised` value holds the row and is shown to the person.",
    refs: [TRK + ":21"],
  },
  "pull-threads": {
    kind: "read",
    gives: "The open review threads of a pull request, an automatic reviewer's included.",
    refs: [TRK + ":22"],
  },
  "commit-checks": {
    kind: "read",
    gives:
      "The CI results of one commit, saved to a file as the tracker gives them: what `relay.mjs check` reads for the base branch's tip, and for a head on GitHub.",
    refs: [TRK + ":23"],
  },
  "pull-comments": {
    kind: "read",
    gives:
      "The comments of a pull request, as one `{id, body, user}` line each, system notes left out: where step 9 finds a QA Report comment's header. On GitLab only a note by the signed-in user counts.",
    refs: [TRK + ":24"],
  },
  "pull-checks": {
    kind: "read",
    gives:
      "The checks of a pull request's head, as the tracker lists them: on GitHub every check, a commit status included; on GitLab the head's pipelines and the merge request's own newest pipeline, saved to a file as `commit-checks` saves them.",
    refs: [TRK + ":25"],
  },
  "pull-description": {
    kind: "read",
    gives: "A pull request's description, as written: where step 7 reads the Ruling lines.",
    refs: [TRK + ":26"],
  },
  "pull-closed-issues": {
    kind: "read",
    gives: "The issues a pull request closes, by number: what closing what merged closes.",
    refs: [TRK + ":27"],
  },
  "pull-approvals": {
    kind: "read",
    gives:
      "The logins that approved a pull request: an approving review exists when there is one. A tracker with no approval to read says so, and no approval is claimed.",
    refs: [TRK + ":28"],
  },
};

// ---- the row comment, as TEAM.md's form gives it, filled for the scenario (illustrative values)
const HEAD = {
  planned: (l) => `Planned in @${l}'s Team Run, not started yet.`,
  parked: (b) => `Parked until #${b} is merged, then built on the base branch as it is then.`,
  running: (pr) => `#${pr} is being worked on.`,
  runningNoPr: (br) => `Being built on \`${br}\`, with no pull request yet.`,
  reported: (l) => `Its work is reported, and @${l}'s Chief of Staff is checking it.`,
  waiting: (l, k) =>
    `Waiting on @${l} to answer ${k} question(s); work on it is paused until then.`,
  verified: (pr) => `#${pr} is checked and waits on its QA.`,
  ready: (pr) =>
    `Ready to merge: #${pr} passed every check and merges cleanly into the base branch.`,
  merged: (pr) => `Done: #${pr} was merged on 2026-12-01.`,
  handedOff: (to) => `Handed off to @${to}; @${to}'s Team Run carries it on.`,
};
function card(r) {
  const out = [`**${r.headline}**`, "", `\`${r.label}\` · ${r.fine}`, ""];
  if (r.waiting) out.push(`> **Waiting on @${r.login}:** ${r.waiting}`, "");
  out.push(`- **Assignee:** @${r.login}`);
  out.push(`- **Branch:** ${r.branch || "none yet"}`);
  out.push("- **Base branch:** `main`");
  out.push(`- **Pull request:** ${r.pr || "none yet"}`);
  if (r.parked) out.push(`- **Parked on:** ${r.parked}`);
  out.push("- **Decision authority:** relay");
  if (r.conflicts) out.push(`- **Conflicts with:** ${r.conflicts}`);
  out.push("", "**Recent activity**", "");
  for (const a of r.activity) out.push(`- ${a}`);
  out.push(
    "",
    `Updated ${r.updated}.`,
    "",
    `<sub>Maintained by orchestrate for @${r.login}'s Team Run. Edits here are overwritten.</sub>`,
    "",
    `<!-- orchestrate:shared-board-row ticket=${r.n} run=${RUN_ID} author=@${r.login} -->`,
  );
  return out.join("\n");
}
const C = {
  a401planned: card({
    n: 401,
    login: "alex",
    headline: HEAD.planned("alex"),
    label: "team: planned",
    fine: "planned",
    activity: ["12-01 09:02Z planned"],
    updated: "2026-12-01 09:02Z",
  }),
  a401spawned: card({
    n: 401,
    login: "alex",
    headline: HEAD.runningNoPr("issue-401"),
    label: "team: running",
    fine: "running",
    branch: "`issue-401` at `1a2b3c4`",
    activity: ["12-01 09:20Z spawned from main@1a2b3c4", "12-01 09:02Z planned"],
    updated: "2026-12-01 09:20Z",
  }),
  a401running: card({
    n: 401,
    login: "alex",
    headline: HEAD.running(411),
    label: "team: running",
    fine: "running",
    branch: "`issue-401` at `5d1c0a2`",
    pr: "#411",
    activity: [
      "12-01 10:30Z pull request #411 opened",
      "12-01 10:30Z pushed 5d1c0a2",
      "12-01 09:20Z spawned from main@1a2b3c4",
      "12-01 09:02Z planned",
    ],
    updated: "2026-12-01 10:30Z",
  }),
  a401ready: card({
    n: 401,
    login: "alex",
    headline: HEAD.ready(411),
    label: "team: ready to merge",
    fine: "ready to merge",
    branch: "`issue-401` at `5d1c0a2`",
    pr: "#411",
    activity: [
      "12-01 12:50Z ready to merge",
      "12-01 12:20Z verified",
      "12-01 12:10Z reported",
      "12-01 10:30Z pull request #411 opened",
      "12-01 10:30Z pushed 5d1c0a2",
    ],
    updated: "2026-12-01 12:50Z",
  }),
  a401merged: card({
    n: 401,
    login: "alex",
    headline: HEAD.merged(411),
    label: "team: merged",
    fine: "merged",
    branch: "`issue-401` at `5d1c0a2`",
    pr: "#411",
    activity: [
      "12-01 13:02Z merged",
      "12-01 12:50Z ready to merge",
      "12-01 12:20Z verified",
      "12-01 12:10Z reported",
      "12-01 10:30Z pull request #411 opened",
    ],
    updated: "2026-12-01 13:02Z",
  }),
  s402parked: card({
    n: 402,
    login: "sam",
    headline: HEAD.parked(401),
    label: "team: parked",
    fine: "parked",
    parked: "#401 (@alex) merged",
    activity: ["12-01 09:11Z parked on #401"],
    updated: "2026-12-01 09:11Z",
  }),
  s402running: card({
    n: 402,
    login: "sam",
    headline: HEAD.runningNoPr("issue-402"),
    label: "team: running",
    fine: "running",
    branch: "`issue-402` at `9c8d7e6`",
    activity: [
      "12-01 13:10Z spawned from main@9c8d7e6",
      "12-01 13:10Z unparked: #401 merged",
      "12-01 09:11Z parked on #401",
    ],
    updated: "2026-12-01 13:10Z",
  }),
  p403planned: card({
    n: 403,
    login: "priya",
    headline: HEAD.planned("priya"),
    label: "team: planned",
    fine: "planned",
    activity: ["12-01 09:12Z planned"],
    updated: "2026-12-01 09:12Z",
  }),
  p403spawned: card({
    n: 403,
    login: "priya",
    headline: HEAD.runningNoPr("issue-403"),
    label: "team: running",
    fine: "running",
    branch: "`issue-403` at `1a2b3c4`",
    activity: ["12-01 10:40Z spawned from main@1a2b3c4", "12-01 09:12Z planned"],
    updated: "2026-12-01 10:40Z",
  }),
  p403waiting: card({
    n: 403,
    login: "priya",
    headline: HEAD.waiting("priya", 1),
    label: "team: waiting",
    fine: "waiting",
    waiting: "Should the export keep the old column order?",
    branch: "`issue-403` at `b7e2f10`",
    activity: [
      "12-01 11:00Z stopped on a Decision Request",
      "12-01 11:00Z pushed b7e2f10",
      "12-01 10:40Z spawned from main@1a2b3c4",
      "12-01 09:12Z planned",
    ],
    updated: "2026-12-01 11:00Z",
  }),
  p403running: card({
    n: 403,
    login: "priya",
    headline: HEAD.runningNoPr("issue-403"),
    label: "team: running",
    fine: "running",
    branch: "`issue-403` at `b7e2f10`",
    activity: [
      "12-01 11:20Z question answered",
      "12-01 11:00Z stopped on a Decision Request",
      "12-01 11:00Z pushed b7e2f10",
      "12-01 10:40Z spawned from main@1a2b3c4",
      "12-01 09:12Z planned",
    ],
    updated: "2026-12-01 11:20Z",
  }),
  p403verified: card({
    n: 403,
    login: "priya",
    headline: HEAD.verified(413),
    label: "team: running",
    fine: "verified",
    branch: "`issue-403` at `c41d9e3`",
    pr: "#413",
    activity: [
      "12-01 12:30Z verified",
      "12-01 12:25Z reported",
      "12-01 12:00Z pull request #413 opened",
      "12-01 12:00Z pushed c41d9e3",
      "12-01 11:20Z question answered",
    ],
    updated: "2026-12-01 12:30Z",
  }),
  p403conflict: card({
    n: 403,
    login: "priya",
    headline: HEAD.verified(413),
    label: "team: running",
    fine: "verified",
    branch: "`issue-403` at `c41d9e3`",
    pr: "#413",
    conflicts: "#411 (@alex), first merged wins",
    activity: [
      "12-01 12:30Z verified",
      "12-01 12:25Z reported",
      "12-01 12:00Z pull request #413 opened",
      "12-01 12:00Z pushed c41d9e3",
      "12-01 11:20Z question answered",
    ],
    updated: "2026-12-01 12:35Z",
  }),
  p403clear: card({
    n: 403,
    login: "priya",
    headline: HEAD.verified(413),
    label: "team: running",
    fine: "verified",
    branch: "`issue-403` at `c41d9e3`",
    pr: "#413",
    activity: [
      "12-01 12:30Z verified",
      "12-01 12:25Z reported",
      "12-01 12:00Z pull request #413 opened",
      "12-01 12:00Z pushed c41d9e3",
      "12-01 11:20Z question answered",
    ],
    updated: "2026-12-01 13:15Z",
  }),
  p403regate: card({
    n: 403,
    login: "priya",
    headline: HEAD.reported("priya"),
    label: "team: running",
    fine: "reported",
    branch: "`issue-403` at `e2a7c55`",
    pr: "#413",
    activity: [
      "12-01 13:25Z reported",
      "12-01 13:20Z pushed e2a7c55",
      "12-01 12:30Z verified",
      "12-01 12:25Z reported",
      "12-01 12:00Z pull request #413 opened",
    ],
    updated: "2026-12-01 13:25Z",
  }),
  p403dropped: card({
    n: 403,
    login: "priya",
    headline: HEAD.handedOff("sam"),
    label: "team: running",
    fine: "dropped",
    branch: "`issue-403` at `f00ba12`",
    pr: "#413",
    activity: [
      "12-01 14:20Z handed off to @sam at `issue-403@f00ba12`",
      "12-01 13:25Z reported",
      "12-01 13:20Z pushed e2a7c55",
      "12-01 12:30Z verified",
      "12-01 12:25Z reported",
    ],
    updated: "2026-12-01 14:20Z",
  }),
  s403running: card({
    n: 403,
    login: "sam",
    headline: HEAD.running(413),
    label: "team: running",
    fine: "running",
    branch: "`issue-403` at `f00ba12`",
    pr: "#413",
    activity: [
      "12-01 14:40Z spawned from issue-403@f00ba12",
      "12-01 14:40Z picked up from @priya at `issue-403@f00ba12`",
    ],
    updated: "2026-12-01 14:40Z",
  }),
};
export const CARDS = C;
const two = (newer, older) =>
  "Row comment by @sam (the row: the current assignee's):\n\n" +
  newer +
  "\n\n---- older row comment by @priya (kept; never edited by @sam) ----\n\n" +
  older;

// Message detail: each operation's kind and what it gives, GitHub's command where the page shows
// one, and the row body written.
function opsDetail(ops, extra) {
  const parts = ops.map((o) => {
    const op = OPS[o];
    let s = `${o} · ${op.kind}\n  ${op.gives}`;
    if (op.github)
      s += `\n  GitHub (illustrative of trackers/github.md):\n    ${op.github.replace(/\n/g, "\n    ")}`;
    return s;
  });
  if (extra) parts.push(extra);
  return parts.join("\n\n");
}
const opRefs = (ops) => ops.flatMap((o) => OPS[o].refs);
function msgBeat(b) {
  const ops = b.ops;
  const body = b.card ? `Row comment written (illustrative values):\n\n${b.card}` : null;
  return {
    id: b.id,
    from: b.from,
    to: "tracker",
    actor: b.actor || (ops.some((o) => OPS[o].kind !== "read") ? "write" : "read"),
    msg: b.msg || ops.join(" + "),
    caption: b.caption,
    delta: b.delta || [],
    refs: [...b.refs, ...opRefs(ops).filter((r) => !b.refs.includes(r))],
    ...(b.derived ? { derived: true } : {}),
    ...(b.same ? { same: b.same } : {}),
    detail: { shape: b.shape || opsDetail(ops, body), ...(b.note ? { note: b.note } : {}) },
  };
}

// ---- values the stage shows ------------------------------------------------------------------
const tk = (...lines) => lines.join("\n");
const NOT_HERE = {
  alex: "not run here: #402 @sam, #403 @priya",
  sam: "not run here: #401 @alex, #403 @priya",
  priya: "not run here: #401 @alex, #402 @sam",
};
const OTHERS = "unassigned: #404\nneeds one assignee: #405";
const team = (login) => ({
  run: `github, as @${login}, on origin`,
});

const teammateInitial = () => [
  { key: "run", label: "Team Run", value: "not started" },
  { key: "go", label: "go", value: "no plan yet" },
  { key: "board", label: "local board", value: "none" },
  { key: "lists", label: "lists", value: "none" },
  { key: "copies", label: "shared-board/", value: "none" },
  { key: "waits", label: "open waits", value: "none" },
];
const d = (zone, key, value, extra) => ({ zone, key, value, ...(extra || {}) });

export const DATA = {
  about:
    "Team Run Shared Board explainer: three teammates' runs on spec #400 (illustrative), each writing only its own tickets' rows on the tracker, and anyone reading the whole board from the tracker alone.",
  runId: RUN_ID,
  zones: [
    {
      id: "alex",
      label: "@alex's machine",
      role: "Chief of Staff + run folder",
      refs: [TEAM + ":5", TEAM + ":83", TEAM + ":182", RUN + ":5"],
    },
    {
      id: "sam",
      label: "@sam's machine",
      role: "Chief of Staff + run folder",
      refs: [TEAM + ":5", TEAM + ":83", TEAM + ":182", RUN + ":5"],
    },
    {
      id: "priya",
      label: "@priya's machine",
      role: "Chief of Staff + run folder",
      refs: [TEAM + ":5", TEAM + ":83", TEAM + ":182", RUN + ":5"],
    },
    {
      id: "tracker",
      label: "Tracker + remote (GitHub)",
      role: "spec #400 and its tickets",
      refs: [ADR14 + ":7", TEAM + ":83", TRK + ":5-23"],
    },
    {
      id: "observer",
      label: "Anyone: --status --spec 400",
      role: "reads the tracker only",
      refs: [RUN + ":266-277"],
    },
  ],
  edges: [
    { id: "alex-tracker", a: "alex", b: "tracker" },
    { id: "sam-tracker", a: "sam", b: "tracker" },
    { id: "priya-tracker", a: "priya", b: "tracker" },
    { id: "observer-tracker", a: "observer", b: "tracker" },
  ],
  actors: {
    read: "Tracker read",
    write: "Routine write (approved once, at go)",
    asked: "Write on the human's yes (asked)",
    person: "A person on the tracker (no run)",
    local: "Inside one zone (nothing crosses an edge)",
  },
  initial: {
    alex: teammateInitial(),
    sam: teammateInitial(),
    priya: teammateInitial(),
    tracker: [
      { key: "labels", label: "labels", value: "4 of 6 team: labels (2 missing)" },
      {
        key: "t401",
        label: "#401",
        value: tk("@alex · no state yet", "no row comment"),
        ticket: true,
      },
      {
        key: "t402",
        label: "#402",
        value: tk("@sam · no state yet · blocked by #401", "no row comment"),
        ticket: true,
      },
      {
        key: "t403",
        label: "#403",
        value: tk("@priya · no state yet", "no row comment"),
        ticket: true,
      },
      {
        key: "t404",
        label: "#404",
        value: tk("unassigned · no state yet", "no row comment"),
        ticket: true,
      },
      {
        key: "t405",
        label: "#405",
        value: tk("@alex @sam · no state yet", "no row comment"),
        ticket: true,
      },
      { key: "prs", label: "PRs", value: "none" },
    ],
    observer: [
      { key: "tree", label: "blocking tree", value: "not read" },
      { key: "next", label: "Next moves", value: "none" },
    ],
  },
  chapters: [
    {
      id: "start",
      title: "Three separate starts",
      settles: "Is there anything to join?",
      end: {
        "alex.Team Run": team("alex").run,
        "sam.Team Run": team("sam").run,
        "priya.Team Run": team("priya").run,
        tracker: "nothing written",
      },
      beats: [
        {
          id: "start-1",
          in: "alex",
          actor: "local",
          caption: "Alex runs /orchestrate --spec 400 --team; nothing to join.",
          delta: [d("alex", "run", "started; nothing to join")],
          refs: [TEAM + ":3", TEAM + ":5", "GLOSSARY.md (Team Run)"],
          detail: {
            shape: "/orchestrate --spec 400 --team",
            note: "A Team Run is federated: each teammate starts their own run, on their own machine and harness, and no Chief of Staff drives another person's machine.",
          },
        },
        msgBeat({
          id: "start-2",
          from: "alex",
          ops: ["viewer", "spec-tickets", "blockers"],
          caption: "Reads own login, the spec's tickets and blocking links.",
          refs: [TEAM + ":22", TEAM + ":28", TEAM + ":35"],
        }),
        {
          id: "start-3",
          in: "alex",
          actor: "local",
          caption: "Board records Team Run: github, as @alex, on origin.",
          delta: [d("alex", "run", team("alex").run)],
          refs: [TEAM + ":22"],
          detail: {
            shape: "Team Run: github, as @alex, on origin",
            note: "The line goes on the local board, under the spec's line. A resumed run reads <remote> from it.",
          },
        },
        msgBeat({
          id: "start-4",
          from: "sam",
          ops: ["viewer", "spec-tickets", "blockers"],
          caption: "Sam does the same reads; Sam's board records its own Team Run line.",
          delta: [d("sam", "run", team("sam").run)],
          refs: [TEAM + ":5"],
        }),
        msgBeat({
          id: "start-5",
          from: "priya",
          ops: ["viewer", "spec-tickets", "blockers"],
          caption: "Priya does the same, on Priya's own machine.",
          delta: [d("priya", "run", team("priya").run)],
          refs: [TEAM + ":5"],
        }),
      ],
    },
    {
      id: "plan",
      title: "Whose tickets",
      settles: "Which tickets does each run build?",
      end: {
        "alex.board": "#401 planned",
        "sam.board": "#402 parked on #401 (@alex)",
        "priya.board": "#403 planned",
        "every lists": "#404 unassigned, #405 needs one assignee",
      },
      beats: [
        {
          id: "plan-1",
          in: "alex",
          actor: "local",
          caption: "Only tickets assigned to Alex alone go in Alex's plan.",
          delta: [
            d("alex", "board", "#401 planned"),
            d("alex", "lists", NOT_HERE.alex + "\n" + OTHERS),
            d("alex", "go", "plan shown; waits on go"),
          ],
          refs: [TEAM + ":37-42"],
          detail: {
            shape:
              "only this teammate            → this teammate's tickets (planned here)\none other person              → Teammates' tickets (not run here)\nnobody                        → unassigned: nobody runs it\ntwo or more                   → needs one assignee: nobody runs it",
          },
        },
        {
          id: "plan-2",
          in: "sam",
          actor: "local",
          caption: "#402's blocker is Alex's ticket: parked, waits on @alex.",
          delta: [
            d("sam", "board", "#402 parked on #401 (@alex)"),
            d("sam", "lists", NOT_HERE.sam + "\n" + OTHERS),
            d("sam", "go", "plan shown; waits on go"),
          ],
          refs: [TEAM + ":48"],
          detail: {
            shape: "#402 parked · waits on #401 (@alex)",
            note: "A teammate's ticket that blocks one of yours is not SPEC.md's Decision Request: it is built in their run. The blocked ticket is parked until the blocker's pull request is merged.",
          },
        },
        {
          id: "plan-3",
          in: "priya",
          actor: "local",
          caption: "#404 unassigned, #405 has two assignees: nobody runs them.",
          delta: [
            d("priya", "board", "#403 planned"),
            d("priya", "lists", NOT_HERE.priya + "\n" + OTHERS),
            d("priya", "go", "plan shown; waits on go"),
          ],
          refs: [TEAM + ":41-42"],
          detail: {
            shape: "unassigned: #404\nneeds one assignee: #405 (@alex, @sam)",
            note: "Two runs building one ticket would race for one branch, so a ticket with two assignees waits until exactly one remains.",
          },
        },
        {
          id: "plan-4",
          in: "alex",
          actor: "local",
          caption: "Landing is per-ticket: no integration branch shared between teammates.",
          delta: [d("alex", "board", "#401 planned · Landing: per-ticket")],
          refs: [TEAM + ":58"],
          detail: { shape: "**Landing:** per-ticket" },
        },
        msgBeat({
          id: "plan-5",
          from: "alex",
          ops: ["labels"],
          caption: "Two of six state labels missing; plan asks to create them.",
          delta: [d("alex", "go", "plan shown; asks: create 2 labels?")],
          refs: [TEAM + ":73"],
          note: "Label names are compared ignoring case and spaces at either end. Which two are missing is not part of the scenario.",
        }),
      ],
    },
    {
      id: "first-writes",
      title: "The first row",
      settles: "What exactly is written, in what order?",
      end: {
        "tracker.#401": "team: planned; row by @alex: planned",
        "alex.shared-board/": "401.md equals the comment",
      },
      beats: [
        msgBeat({
          id: "first-writes-1",
          from: "alex",
          ops: ["create-label"],
          actor: "asked",
          caption: "Creates the missing labels, on Alex's yes only.",
          delta: [
            d("tracker", "labels", "6 of 6 team: labels"),
            d("alex", "go", "go (relay): row + label on #401 only"),
          ],
          refs: [TEAM + ":73"],
          note: "Creating a label is a write as the human, never routine. A no leaves the labels uncreated and the run goes on.",
        }),
        msgBeat({
          id: "first-writes-2",
          from: "alex",
          ops: ["spec-tickets"],
          caption: "Re-reads #401's assignees just before writing: still only @alex.",
          refs: [TEAM + ":176", TEAM + ":212"],
          same: ["@alex · no state"],
        }),
        msgBeat({
          id: "first-writes-3",
          from: "alex",
          ops: ["row"],
          caption: "Finds no row comment carrying this run's id.",
          refs: [TEAM + ":178"],
        }),
        {
          id: "first-writes-4",
          in: "alex",
          actor: "local",
          caption: "Renders the row into shared-board/401.md from the local board.",
          delta: [d("alex", "copies", "401.md: planned (not sent)")],
          refs: [TEAM + ":174"],
          detail: {
            shape: C.a401planned,
            note: "The rendered row is compared with the copy last written. There is none yet, so it is written.",
          },
        },
        msgBeat({
          id: "first-writes-5",
          from: "alex",
          ops: ["write-row"],
          caption: "Creates the row comment; board records its comment id.",
          card: C.a401planned,
          delta: [
            d("tracker", "t401", tk("@alex · no state yet", "✎ row by @alex: planned"), {
              card: C.a401planned,
            }),
            d("alex", "copies", "401.md = row comment"),
            d("alex", "board", "#401 planned · row: comment <id>"),
          ],
          refs: [TEAM + ":179", GH + ":86-93"],
        }),
        msgBeat({
          id: "first-writes-6",
          from: "alex",
          ops: ["set-state"],
          caption: "Then the label, after the row; reads labels back.",
          delta: [d("tracker", "t401", tk("@alex · team: planned", "✎ row by @alex: planned"))],
          refs: [TEAM + ":180", TEAM + ":166-168"],
          note: "After the row, so a label never runs ahead of the row it mirrors. A read-back that does not show the label is logged once; it is not a Decision Request.",
        }),
      ],
    },
    {
      id: "others-write",
      title: "Two more writers, no overlap",
      settles: "Can two runs write the same row?",
      end: {
        "tracker.#402": "team: parked; row by @sam: parked",
        "tracker.#403": "team: planned; row by @priya: planned",
        "tracker.#404, #405": "no row, no label",
      },
      beats: [
        msgBeat({
          id: "others-write-1",
          from: "sam",
          ops: ["write-row", "set-state"],
          caption: "Sam writes #402 only: parked, Parked on #401 (@alex).",
          card: C.s402parked,
          delta: [
            d("sam", "go", "go (relay): row + label on #402 only"),
            d(
              "tracker",
              "t402",
              tk("@sam · team: parked · blocked by #401", "✎ row by @sam: parked, on #401 (@alex)"),
              { card: C.s402parked },
            ),
            d("sam", "copies", "402.md = row comment"),
          ],
          refs: [TEAM + ":104", TEAM + ":131", TEAM + ":147"],
        }),
        {
          id: "others-write-2",
          in: "sam",
          actor: "local",
          caption: "Opens a by-design teammate-blocker wait; never 'Needs you'.",
          delta: [d("sam", "waits", "teammate-blocker: #401 (@alex), by-design")],
          refs: [TEAM + ":50", REC + ":68", REC + ":530-538", RUN + ":156"],
          detail: {
            shape:
              "wait-opened\n  step kind: teammate-blocker\n  cause: teammate-blocker (by-design)\n  how: github\n  --blocker 401  --blocker-login alex\n  Delegation: #402's",
            note: "It waits on nobody in this session: board.html never puts it in Needs you, never counts it, and raises no notification.",
          },
        },
        msgBeat({
          id: "others-write-3",
          from: "priya",
          ops: ["write-row", "set-state"],
          caption: "Priya writes #403 only.",
          card: C.p403planned,
          delta: [
            d("priya", "go", "go (relay): row + label on #403 only"),
            d("tracker", "t403", tk("@priya · team: planned", "✎ row by @priya: planned"), {
              card: C.p403planned,
            }),
            d("priya", "copies", "403.md = row comment"),
          ],
          refs: [TEAM + ":83", TEAM + ":172"],
        }),
        {
          id: "others-write-4",
          in: "tracker",
          actor: "local",
          caption: "#404 and #405 get nothing: no single assignee, no writer.",
          delta: [],
          same: ["unassigned ·", "@alex @sam ·"],
          refs: [TEAM + ":172"],
          detail: {
            shape: "#404 unassigned · no row, no label\n#405 @alex @sam · no row, no label",
            note: "Rows are written only on a teammate's own tickets: never on a teammate's, an unassigned one, or one that needs one assignee.",
          },
        },
      ],
    },
    {
      id: "progress",
      title: "Write on change only",
      settles: "When does a row change?",
      startNote:
        "Between chapters (derived): #401's Delegation was spawned from main. Its row was written as running, with the milestone spawned from main@1a2b3c4, and its label became team: running.",
      start: [
        d("alex", "board", "#401 running"),
        d("alex", "copies", "401.md = row comment (running)"),
        d("tracker", "t401", tk("@alex · team: running", "✎ row by @alex: running, no PR yet"), {
          card: C.a401spawned,
        }),
      ],
      end: {
        "tracker.#401": "team: running; PR #411",
        "#401 Recent activity": "pull request #411 opened",
      },
      beats: [
        {
          id: "progress-1",
          in: "alex",
          actor: "local",
          caption: "Delegation opens PR #411; Alex's board: #401 running, PR #411.",
          delta: [
            d("alex", "board", "#401 running · PR #411"),
            d("tracker", "prs", "#411 open (@alex, #401)"),
          ],
          refs: [RUN + ":100", "GLOSSARY.md (Delegation)"],
          detail: {
            shape: "local board: #401 running, Pull request #411",
            note: "The fine state is the Delegation's state on the local board. Pull request #411 is the Delegation's own work on the remote, not a Shared Board write.",
          },
        },
        msgBeat({
          id: "progress-2",
          from: "alex",
          ops: ["write-row"],
          caption: "Row re-rendered; text changed, so it is written.",
          card: C.a401running,
          delta: [
            d("tracker", "t401", tk("@alex · team: running", "✎ row by @alex: running, PR #411"), {
              card: C.a401running,
            }),
            d("alex", "copies", "401.md = row comment (running)"),
          ],
          refs: [TEAM + ":174", TEAM + ":198"],
          note: "Rendered into shared-board/401.md and compared with the last copy: the pull request, the branch's head and a milestone changed.",
        }),
        {
          id: "progress-3",
          in: "alex",
          actor: "local",
          caption: "Coarse state still running: no label write.",
          delta: [],
          same: ["team: running"],
          refs: [TEAM + ":166", TEAM + ":180"],
          detail: {
            shape: "coarse state before: running · after: running → set-state not called",
            note: "The state label changes only when the coarse state changes. It became team: running when the Delegation was spawned.",
          },
        },
        {
          id: "progress-4",
          in: "priya",
          actor: "local",
          caption: "Heartbeat, nothing new: rendered row equals the copy, nothing written.",
          delta: [],
          same: ["403.md"],
          derived: true,
          refs: [TEAM + ":174"],
          detail: {
            shape: "render #403's row → compare with shared-board/403.md → equal → no write",
            note: "The Updated time is part of a change, never a reason for one. A quiet row is not a dead run.",
          },
        },
      ],
    },
    {
      id: "question",
      title: "A question waits on Priya",
      settles: "What does a teammate see of another's Decision Request?",
      startNote:
        "Between chapters (derived): #403's Delegation was spawned from main. Its row was written as running, with the milestone spawned from main@1a2b3c4, and its label became team: running.",
      start: [
        d("priya", "board", "#403 running"),
        d("priya", "copies", "403.md = row comment (running)"),
        d("tracker", "t403", tk("@priya · team: running", "✎ row by @priya: running, no PR yet"), {
          card: C.p403spawned,
        }),
      ],
      end: {
        "tracker.#403": "team: running; Waiting on box removed",
        "priya's run folder": "the full Decision Request and its answer",
      },
      beats: [
        {
          id: "question-1",
          in: "priya",
          actor: "local",
          caption: "#403's Delegation stops on a Decision Request.",
          delta: [
            d("priya", "board", "#403 waiting · 1 question"),
            d("priya", "waits", "Decision Request on #403: waits on @priya"),
          ],
          refs: [TEAM + ":199", "GLOSSARY.md (Decision Request)"],
          detail: { shape: "milestone: stopped on a Decision Request" },
        },
        msgBeat({
          id: "question-2",
          from: "priya",
          ops: ["write-row", "set-state"],
          caption: "Row: waiting, one-line question written for publication.",
          card: C.p403waiting,
          delta: [
            d(
              "tracker",
              "t403",
              tk("@priya · team: waiting", "✎ row by @priya: waiting, 1 question"),
              {
                card: C.p403waiting,
              },
            ),
            d("priya", "copies", "403.md = row comment (waiting)"),
          ],
          refs: [TEAM + ":87", TEAM + ":126", TEAM + ":149"],
          note: "The Waiting on line is written by the Chief of Staff for the row, never copied from a brief, a log or command output.",
        }),
        {
          id: "question-3",
          in: "priya",
          actor: "local",
          caption: "Full question, options and evidence stay local.",
          delta: [],
          same: ["Decision Request on #403"],
          refs: [TEAM + ":288"],
          detail: {
            shape:
              "stays in Priya's run folder: the full Decision Request, its options, evidence and answer",
          },
        },
        msgBeat({
          id: "question-4",
          from: "priya",
          ops: ["write-row", "set-state"],
          caption: "Question answered: box removed, back to running.",
          card: C.p403running,
          delta: [
            d("priya", "board", "#403 running"),
            d("priya", "waits", "none"),
            d("tracker", "t403", tk("@priya · team: running", "✎ row by @priya: running"), {
              card: C.p403running,
            }),
            d("priya", "copies", "403.md = row comment (running)"),
          ],
          refs: [TEAM + ":199", TEAM + ":148"],
        }),
      ],
    },
    {
      id: "conflict",
      title: "A conflict across teammates",
      settles: "Who decides merge order between two teammates' PRs?",
      startNote:
        "Between chapters (derived): #403's Delegation opened pull request #413, then its work was reported and verified. Each change wrote its row.",
      start: [
        d("priya", "board", "#403 verified · PR #413"),
        d("priya", "copies", "403.md = row comment (verified)"),
        d("tracker", "prs", "#411 open (@alex, #401)\n#413 open (@priya, #403)"),
        d("tracker", "t403", tk("@priya · team: running", "✎ row by @priya: verified, PR #413"), {
          card: C.p403verified,
        }),
      ],
      end: {
        "tracker.#403 row": "Conflicts with: #411 (@alex), first merged wins",
        "#401 and #411": "nothing written",
      },
      beats: [
        msgBeat({
          id: "conflict-1",
          from: "priya",
          ops: ["pull-head"],
          caption: "Reads #411's head to test-merge Priya's verified branch.",
          refs: [TEAM + ":270"],
        }),
        {
          id: "conflict-2",
          in: "priya",
          actor: "local",
          caption: "Test-merge conflicts. Not a Decision Request, not a Ruling.",
          delta: [d("priya", "board", "#403 verified · PR #413\nconflicts with #411 (@alex)")],
          refs: [TEAM + ":270", TEAM + ":272"],
          detail: {
            shape: "test-merge issue-403 against #411's head → conflict",
            note: "A Chief of Staff rules only on its own branches. It never changes, merges or comments on a teammate's branch or pull request, and the merge order is not its to set.",
          },
        },
        msgBeat({
          id: "conflict-3",
          from: "priya",
          ops: ["write-row"],
          caption: "Row gains a Conflicts with line.",
          card: C.p403conflict,
          delta: [
            d(
              "tracker",
              "t403",
              tk(
                "@priya · team: running",
                "✎ row by @priya: verified, PR #413",
                "  conflicts with #411 (@alex)",
              ),
              { card: C.p403conflict },
            ),
          ],
          refs: [TEAM + ":107", TEAM + ":134"],
          note: "The coarse state did not change (verified is running), so no label write.",
        }),
      ],
    },
    {
      id: "merge",
      title: "A merge unparks a teammate",
      settles: "How does Sam's run learn #401 landed?",
      startNote:
        "Between chapters (derived): #401's work was reported, then verified, then listed ready to merge. Each change wrote its row, and the last set the label team: ready to merge.",
      start: [
        d("alex", "board", "#401 ready to merge · PR #411"),
        d("alex", "copies", "401.md = row comment (ready to merge)"),
        d(
          "tracker",
          "t401",
          tk("@alex · team: ready to merge", "✎ row by @alex: ready to merge, PR #411"),
          { card: C.a401ready },
        ),
      ],
      end: {
        "tracker.#401": "team: merged",
        "tracker.#402": "team: running; milestone unparked: #401 merged",
        "tracker.#403 row": "no Conflicts with line",
      },
      beats: [
        {
          id: "merge-1",
          in: "tracker",
          actor: "person",
          caption: "@alex merges #411; #401 closes.",
          delta: [
            d("tracker", "prs", "#411 merged (@alex, #401)\n#413 open (@priya, #403)"),
            d(
              "tracker",
              "t401",
              tk(
                "@alex · team: ready to merge · closed",
                "✎ row by @alex: ready to merge, PR #411",
              ),
            ),
          ],
          refs: [SKILL + ":14"],
          detail: {
            shape: "a person merges pull request #411 on the tracker",
            note: "A person's action, outside any run: a Chief of Staff never merges.",
          },
        },
        msgBeat({
          id: "merge-2",
          from: "alex",
          ops: ["write-row", "set-state"],
          caption: "Alex's row: Done, #411 merged.",
          card: C.a401merged,
          delta: [
            d("alex", "board", "#401 merged · PR #411"),
            d("alex", "copies", "401.md = row comment (merged)"),
            d(
              "tracker",
              "t401",
              tk("@alex · team: merged · closed", "✎ row by @alex: merged, PR #411"),
              {
                card: C.a401merged,
              },
            ),
          ],
          refs: [TEAM + ":163"],
        }),
        msgBeat({
          id: "merge-3",
          from: "sam",
          ops: ["merged"],
          caption: "Sam's heartbeat reads merged for #401: it is.",
          refs: [TEAM + ":50"],
          note: "No run talks to another: Sam's run learns it from the tracker, at a wake-up.",
        }),
        {
          id: "merge-4",
          in: "sam",
          actor: "local",
          caption: "Closes the wait; spawns #402 from the base branch as it is now.",
          delta: [
            d("sam", "waits", "none (wait closed at this wake-up)"),
            d("sam", "board", "#402 running"),
          ],
          refs: [TEAM + ":50"],
          detail: {
            shape: "wait-closed (same wait-id)\nspawn #402's Delegation from the base branch",
            note: "The Activity Log says the wait's close time is the wake-up's.",
          },
        },
        msgBeat({
          id: "merge-5",
          from: "sam",
          ops: ["write-row", "set-state"],
          caption: "Row: unparked: #401 merged, spawned; label running.",
          card: C.s402running,
          delta: [
            d("sam", "copies", "402.md = row comment (running)"),
            d(
              "tracker",
              "t402",
              tk("@sam · team: running · blocked by #401", "✎ row by @sam: running, unparked"),
              { card: C.s402running },
            ),
          ],
          refs: [TEAM + ":195-196"],
        }),
        msgBeat({
          id: "merge-6",
          from: "priya",
          ops: ["write-row"],
          caption: "Either PR merged: Conflicts with line removed; Priya re-gates.",
          card: C.p403clear,
          delta: [
            d("priya", "board", "#403 verified · PR #413\nre-gates on the moved base branch"),
            d(
              "tracker",
              "t403",
              tk("@priya · team: running", "✎ row by @priya: verified, PR #413"),
              {
                card: C.p403clear,
              },
            ),
          ],
          refs: [TEAM + ":272"],
          note: "First merged wins: #411 landed as it was; #413 merges the base branch in and re-gates.",
        }),
      ],
    },
    {
      id: "handoff",
      title: "Reassignment is a hand-off",
      settles: "How does a row change owner?",
      startNote:
        "Between chapters (derived): to re-gate, #403's Delegation merged the moved base branch into issue-403 and pushed e2a7c55. The push sent #403 back to reported, and its row was written.",
      start: [
        d("priya", "board", "#403 reported · PR #413"),
        d("priya", "copies", "403.md = row comment (reported)"),
        d("tracker", "t403", tk("@priya · team: running", "✎ row by @priya: reported, PR #413"), {
          card: C.p403regate,
        }),
      ],
      end: {
        "tracker.#403": "two row comments: @priya's ending handed off to @sam, and @sam's new one",
        "tracker.#403 label": "left by @priya; set by @sam",
        "readers take": "@sam's comment as the row",
      },
      beats: [
        {
          id: "handoff-1",
          in: "tracker",
          actor: "person",
          caption: "A person reassigns #403 to @sam.",
          delta: [
            d("tracker", "t403", tk("@sam · team: running", "✎ row by @priya: reported, PR #413")),
          ],
          refs: [TEAM + ":5"],
          detail: {
            shape: "#403 assignee: @priya → @sam (a person, on the tracker)",
            note: "The tracker's assignee is the human's to set, and the only sign of whose ticket it is. A Chief of Staff never assigns, unassigns or reassigns.",
          },
        },
        msgBeat({
          id: "handoff-2",
          from: "priya",
          ops: ["spec-tickets"],
          caption: "Re-read before writing: #403 is no longer Priya's.",
          refs: [TEAM + ":212", TEAM + ":214"],
          same: ["@sam · team: running\n✎ row by @priya"],
          note: "From here nothing is written on #403, row or label, and the work is not stopped.",
        }),
        {
          id: "handoff-3",
          in: "priya",
          actor: "local",
          caption: "Decision Request: hand it off, or ask for it back.",
          delta: [
            d("priya", "board", "#403 reported · writes on it paused"),
            d("priya", "waits", "Decision Request: #403 now @sam's"),
          ],
          refs: [TEAM + ":218-223"],
          detail: {
            shape:
              "#403 is assigned to @sam now. Branch issue-403 at <head>; what is done and left.\n1. Hand it off (recommended: one assignee)\n2. Ask for it back",
            note: "Never a Ruling, in an autonomous run too. While it waits the Delegation goes on working; only the Shared Board writes on #403 pause.",
          },
        },
        msgBeat({
          id: "handoff-4",
          from: "priya",
          ops: [],
          msg: "git push issue-403",
          actor: "asked",
          caption: "Branch pushed as it stands; Delegation stopped.",
          shape: "git push <remote> issue-403 (as it stands)\nhead: f00ba12",
          note: "Not a tracker operation: the Delegation pushes its branch and reports its head, then the Chief of Staff stops it. A Delegation that no longer answers is not waited on.",
          refs: [TEAM + ":231"],
        }),
        msgBeat({
          id: "handoff-5",
          from: "priya",
          ops: ["write-row"],
          actor: "asked",
          caption: "Last row write: dropped, handed off to @sam at branch@head.",
          card: C.p403dropped,
          delta: [
            d(
              "tracker",
              "t403",
              tk(
                "@sam · team: running",
                "⤳ stale: row by @priya: dropped,",
                "  handed off to @sam at issue-403@f00ba12",
              ),
              { card: C.p403dropped },
            ),
            d("priya", "copies", "403.md = last row (dropped)"),
          ],
          refs: [TEAM + ":232", TEAM + ":235"],
          note: "Made although #403 is no longer Priya's, on her yes, and never repeated. The state label is left as it is, for the new owner.",
        }),
        {
          id: "handoff-6",
          in: "priya",
          actor: "local",
          caption: "#403 leaves Priya's run; worktree kept.",
          delta: [
            d("priya", "board", "#403 dropped, handed off to @sam"),
            d("priya", "waits", "none"),
            d("priya", "lists", "not run here: #401 @alex, #402 @sam, #403 @sam\n" + OTHERS),
          ],
          refs: [TEAM + ":233"],
          detail: {
            shape: "local board: #403 dropped · handed off to @sam at `issue-403@f00ba12`",
          },
        },
        msgBeat({
          id: "handoff-7",
          from: "sam",
          ops: ["row"],
          caption: "Finds Priya's hand-off milestone naming @sam.",
          refs: [TEAM + ":239"],
          same: ["stale: row by @priya"],
        }),
        {
          id: "handoff-8",
          in: "sam",
          actor: "local",
          caption: "New Delegation from that branch, base branch merged in.",
          delta: [
            d("sam", "board", "#402 running\n#403 running, picked up from @priya"),
            d("sam", "lists", "not run here: #401 @alex\n" + OTHERS),
          ],
          refs: [TEAM + ":50", TEAM + ":239"],
          detail: {
            shape:
              "picked up from @priya at `issue-403@f00ba12`\nfetch issue-403 from the remote, work on it from that head; merge the base branch in first",
          },
        },
        msgBeat({
          id: "handoff-9",
          from: "sam",
          ops: ["write-row", "set-state"],
          caption: "A new row comment by Sam; never edits Priya's.",
          card: C.s403running,
          delta: [
            d("sam", "copies", "402.md, 403.md = row comments"),
            d(
              "tracker",
              "t403",
              tk(
                "@sam · team: running",
                "✎ row by @sam: running, picked up",
                "⤳ older, by @priya: handed off",
              ),
              { card: two(C.s403running, C.p403dropped) },
            ),
          ],
          refs: [TEAM + ":243", ADR14 + ":21"],
          note: "Editing another person's comment needs write access, and the old row is the previous owner's record.",
        }),
      ],
    },
    {
      id: "observe",
      title: "Reading the whole board",
      settles: "How does anyone see the spec, and what can it never tell them?",
      end: { observer: "the tree and Next moves", anywhere: "nothing written" },
      beats: [
        msgBeat({
          id: "observe-1",
          from: "observer",
          ops: ["spec-tickets", "row", "blockers"],
          caption: "Reads only the tracker; no run folder needed.",
          refs: [RUN + ":268", RUN + ":272"],
        }),
        {
          id: "observe-2",
          in: "observer",
          actor: "local",
          caption: "Takes each ticket's row: the current assignee's newest by updated_at.",
          delta: [d("observer", "tree", "#403: @sam's comment is the row")],
          refs: [TEAM + ":247"],
          detail: {
            shape:
              "a row comment counts only when its marker's author is the comment's own author\nthe row: the current assignee's, newest by updated_at\nnone by the assignee: the newest of all, shown stale",
          },
        },
        {
          id: "observe-3",
          in: "observer",
          actor: "local",
          caption: "Prints ages, never 'alive' or 'dead'; writes nothing.",
          delta: [
            d(
              "observer",
              "tree",
              "#401 merged @alex #411 · 2h 18m ago\n └ #402 running @sam · 2h 10m ago\n#403 running @sam #413 · 40m ago · picked up from @priya at issue-403@f00ba12\n#404 no row yet · unassigned\n#405 no row yet · @alex @sam · needs one assignee",
            ),
          ],
          refs: [RUN + ":257", RUN + ":262", RUN + ":264"],
          detail: {
            shape:
              "a row's age is only when it last changed; nothing on the tracker tells a waiting run from a stopped one",
          },
        },
        {
          id: "observe-4",
          in: "observer",
          actor: "local",
          caption: "Ends with Next moves: who must do what.",
          delta: [d("observer", "next", "someone assigns #404 ·\n#405 needs one assignee")],
          refs: [RUN + ":260"],
          detail: { shape: "Next moves: someone assigns #404 · #405 needs one assignee" },
        },
      ],
    },
    {
      id: "see",
      title: "Where the team sees it",
      settles: "Where can the team see the Shared Board in a browser?",
      end: {
        "live board": "the tracker's own pages: the spec's ticket list and each ticket's row",
        "board.html": "a link to the spec issue; no teammate's row copied",
        dashboard: "history, once runs close and upload; never live",
        anywhere: "nothing written",
      },
      beats: [
        {
          id: "see-1",
          in: "tracker",
          actor: "person",
          caption: "A teammate opens spec #400 on GitHub: each ticket's assignee and label.",
          delta: [],
          same: ["· team: "],
          refs: [ADR14 + ":23", TEAM + ":83"],
          detail: {
            shape:
              "spec #400's sub-issue list (illustrative)\n#401 @alex · team: merged\n#402 @sam · team: running\n#403 @sam · team: running\n#404 unassigned · no label\n#405 @alex @sam · no label",
            note: "The at-a-glance view is the tracker's own: the spec's sub-issues, each with its assignee and its one state label. On GitLab Free, which has no sub-issues, the spec's description lists its tickets as a task list.",
          },
        },
        {
          id: "see-2",
          in: "tracker",
          actor: "person",
          caption: "Opening a ticket shows its row comment: the full status card.",
          delta: [],
          same: ["✎ row by @sam: running, picked up"],
          refs: [ADR14 + ":23", TEAM + ":83", TEAM + ":247"],
          detail: {
            shape:
              "#403's page: @sam's row comment (the row: the current assignee's)\nbelow it, @priya's older comment, ending handed off to @sam",
            note: "The full row lives on each ticket. The marker stays hidden when the comment is rendered.",
          },
        },
        {
          id: "see-3",
          in: "sam",
          actor: "local",
          caption: "Sam's board.html links to the spec issue; it copies no teammate's row.",
          delta: [],
          same: ["#403 running, picked up"],
          refs: [
            RUN + ":162",
            RUN + ":160",
            RUN + ":156",
            RUN + ":163",
            BOARD + ":609-611",
            REC + ":2543-2548",
          ],
          detail: {
            shape:
              "board.html (on Sam's machine only): Sam's own Delegations, from Sam's run folder\nlink: Shared Board → https://<repo>/issues/400 (GitLab: /-/issues/400)",
            note: "It never reads the tracker. A wait on a teammate's ticket shows on its card as Parked on #<n> (@<login>), never in Needs you. The page stays on the machine: it holds private Activity Logs and is never hosted.",
          },
        },
        {
          id: "see-4",
          in: "alex",
          actor: "local",
          caption: "After runs close and upload, the dashboard's Spec page shows every lane.",
          delta: [],
          derived: true,
          refs: [RUN + ":437", RUN + ":438", TEAM + ":292", MATES + ":489"],
          detail: {
            shape:
              "dashboard Spec page for #400: a lane per uploaded Team Run on one clock\ntickets each teammate built · time parked on a teammate's ticket · takeovers · totals",
            note: "Built from uploaded Run Records only, never the tracker: open runs, and teammates who did not upload, are not shown. For live state it points back to --status --spec 400.",
          },
        },
      ],
    },
  ],
  checkpoints: [
    {
      id: "cp-unpark",
      before: "question-1",
      question: "Alex's PR #411 passes CI and is ready to merge. Does Sam's #402 unpark now?",
      choices: [
        "Yes, a green PR clears the blocker",
        "No: only when #411 is merged",
        "Only after Alex's Chief of Staff tells Sam's",
      ],
      correct: 1,
      why: "A teammate's blocker is cleared only by its merged PR, read with merged; no run talks to another.",
      refs: [TEAM + ":48"],
    },
    {
      id: "cp-conflict",
      before: "conflict-2",
      question: "Priya's verified branch conflicts with Alex's open PR #411. What happens?",
      choices: [
        "A Decision Request picks a merge order",
        "Shown on Priya's row; first merged wins",
        "Priya's Chief of Staff comments on #411",
      ],
      correct: 1,
      why: "A Chief of Staff rules only on its own branches; it never touches a teammate's PR.",
      refs: [TEAM + ":270-272"],
    },
    {
      id: "cp-reassign",
      before: "handoff-2",
      question:
        "Someone reassigns #403 from @priya to @sam mid-run. What does Priya's Chief of Staff do?",
      choices: [
        "Stops the Delegation at once",
        "Keeps it working, stops writing on #403, asks Priya",
        "Reassigns #403 back to Priya",
      ],
      correct: 1,
      why: "Assignee is the human's; work is never stopped unasked; only the Shared Board writes pause.",
      refs: [TEAM + ":5", TEAM + ":214", TEAM + ":218", TEAM + ":225"],
    },
  ],
  halts: [
    {
      id: "halt-alex-go",
      before: "first-writes-1",
      waitsOn:
        "Alex reads the Dispatch Plan. The go approves the routine write “Shared Board: row comment and state labels on my assigned tickets”, for Alex's own tickets only; the yes creates the labels.",
      gate: "Alex says go (and yes to create the labels)",
      refs: [TEAM + ":64", TEAM + ":73"],
    },
    {
      id: "halt-others-go",
      before: "others-write-1",
      waitsOn: "Sam and Priya each read their own plan. Each teammate's go is their own.",
      gate: "Sam and Priya each say go",
      refs: [TEAM + ":65"],
    },
    {
      id: "halt-answer",
      before: "question-4",
      waitsOn: "Priya answers the Decision Request, in her own run.",
      gate: "Priya answers the question",
      refs: [TEAM + ":126"],
    },
    {
      id: "halt-merge",
      before: "merge-1",
      waitsOn: "Alex, a person, merges #411. A Chief of Staff never merges.",
      gate: "Alex merges #411",
      refs: [SKILL + ":14"],
    },
    {
      id: "halt-handoff",
      before: "handoff-4",
      waitsOn:
        "Priya chooses. Meanwhile the Delegation keeps working; only the Shared Board writes on #403 pause.",
      gate: "Priya chooses Hand it off",
      refs: [TEAM + ":218-223", TEAM + ":225"],
    },
    {
      id: "halt-sam-resume",
      before: "handoff-7",
      waitsOn:
        "Sam resumes. A ticket newly assigned to Sam is shown in an amended Dispatch Plan, never added silently.",
      gate: "Sam resumes and says go to the amended plan",
      refs: [RUN + ":205"],
    },
  ],
  inspect: {},
};

// ---- inspector records for every zone entry (also printed statically, as "State records") -----
const teammateRecords = {
  run: {
    title: "Team Run line",
    shape:
      "Team Run: <tracker>, as <login>, on <remote>\nwith the tracker file's Support Level\na resumed run reads <remote> from it",
    refs: [TEAM + ":22", "GLOSSARY.md (Team Run)"],
  },
  go: {
    title: "The go, and Decision authority",
    shape:
      'routine write approved once, at go: "Shared Board: row comment and state labels on my assigned tickets"\n  covers only this teammate\'s own tickets\nDecision authority is per teammate: go (relay) or go autonomous, for this run only\ncreating a missing label: asked in the plan, never routine',
    refs: [TEAM + ":64", TEAM + ":65", TEAM + ":73"],
  },
  board: {
    title: "Local board row",
    shape:
      "fine state (the Delegation's, on the local board) → coarse state → the row's headline\nplanned → planned · parked → parked · running, reported, sent back, verified → running\nwaiting, stalled, crashed, analysed, awaiting Ruling Review → waiting\nready to merge → ready to merge · merged → merged\ndropped → no label · landed, reviewed, passed, failed, void → never shown\nthe board is the record; the row is its projection",
    refs: [TEAM + ":144-164", RUN + ":100", "GLOSSARY.md (Chief of Staff)"],
  },
  lists: {
    title: "The plan's three lists",
    shape:
      "Teammates' tickets (not run here): number, title, assignee, state\nunassigned: nobody runs these\nNeeds one assignee: nobody runs these until exactly one remains",
    refs: [TEAM + ":37-42"],
  },
  copies: {
    title: "shared-board/<n>.md",
    shape:
      "the copy of each row as last written, in the run folder\nthe next render is compared with it, never with the comment\nequal → nothing is written",
    refs: [TEAM + ":174", TEAM + ":182"],
  },
  waits: {
    title: "Open waits",
    shape:
      "teammate-blocker wait: step kind and cause teammate-blocker, class by-design\nneeds blocker and blocker_login\nnever in Needs you on board.html\na Decision Request: waits on this teammate, in this run only",
    refs: [REC + ":68", REC + ":530-538", RUN + ":156", TEAM + ":50"],
  },
};
for (const z of ["alex", "sam", "priya"])
  for (const [k, r] of Object.entries(teammateRecords)) DATA.inspect[`${z}:${k}`] = r;
const ticketRecord = {
  title: "Ticket: assignee, state label, row comments",
  shape:
    "state label: exactly one of the six; set only by set-state, after the row\n  team: planned · team: parked · team: running · team: waiting · team: ready to merge · team: merged\n✎ the row: by the current assignee's Chief of Staff, newest by updated_at\n⤳ an older or stale row comment: another author's; nothing deletes it\nmarker: <!-- orchestrate:shared-board-row ticket=<n> run=<run> author=@<login> -->",
  refs: [TEAM + ":166", CFG + ":298-305", CFG + ":345-347", TEAM + ":117", TEAM + ":247"],
};
for (const n of [401, 402, 403, 404, 405]) DATA.inspect[`tracker:t${n}`] = ticketRecord;
DATA.inspect["tracker:labels"] = {
  title: "Repository labels",
  shape:
    "the six names in team.labels, compared ignoring case and spaces at either end\nmissing ones: one ask in the plan, made with create-label only on a yes",
  refs: [TEAM + ":73", TRK + ":13"],
};
DATA.inspect["tracker:prs"] = {
  title: "Pull requests",
  shape:
    "one pull request per ticket; no integration branch shared between teammates\na teammate's blocker is cleared only when its pull request is merged (read with merged)",
  refs: [TEAM + ":58", TEAM + ":48"],
};
DATA.inspect["observer:tree"] = {
  title: "The blocking tree (illustrative output)",
  shape: [
    "Team Run · spec #400 · github · read 2026-12-01 15:20Z · blocking tree, in merge order",
    "",
    "Each teammate's last write: @alex 13:02Z, 2h 18m ago (run 2026-12-01-spec-400) · @sam 14:40Z, 40m ago (run 2026-12-01-spec-400) · @priya 14:20Z, 1h ago (run 2026-12-01-spec-400)",
    "",
    "#401 merged           @alex          #411   changed 2h 18m ago",
    " └─ #402 running      @sam           none   changed 2h 10m ago",
    "#403 running          @sam           #413   changed 40m ago     picked up from @priya at issue-403@f00ba12",
    "#404 no row yet       unassigned     none",
    "#405 no row yet       @alex @sam     none                      needs one assignee",
    "",
    "Next moves: someone assigns #404 · #405 needs one assignee",
  ].join("\n"),
  refs: [RUN + ":238-251", RUN + ":257", RUN + ":260", RUN + ":262"],
};
DATA.inspect["observer:next"] = {
  title: "Next moves",
  shape:
    "one line, in merge order: each move a person makes for the spec to go on\n@<login> merges #<pr> · @<login> answers <k> question(s) on #<n> · someone assigns #<n> · …",
  refs: [RUN + ":260"],
};

// ---- the manifest: facts the page asserts, each read from source by the page's checker -------
export const MANIFEST = {
  teamStates: ["planned", "parked", "running", "waiting", "ready_to_merge", "merged"],
  defaultTeamLabels: {
    planned: "team: planned",
    parked: "team: parked",
    running: "team: running",
    waiting: "team: waiting",
    ready_to_merge: "team: ready to merge",
    merged: "team: merged",
  },
  recentActivityDefault: 5,
  trackerValues: ["detect", "github", "gitlab"],
  trackerHosts: { "github.com": "github", "gitlab.com": "gitlab" },
  trackerOperations: {
    viewer: "read",
    "spec-tickets": "read",
    blockers: "read",
    merged: "read",
    public: "read",
    labels: "read",
    "create-label": "write as the human, asked",
    row: "read",
    "write-row": "routine write",
    "set-state": "routine write",
    "close-ticket": "routine write",
    "pull-head": "read",
    "pull-state": "read",
    "pull-closes": "read",
    "pull-merge-state": "read",
    "pull-threads": "read",
    "commit-checks": "read",
    "pull-comments": "read",
    "pull-checks": "read",
    "pull-description": "read",
    "pull-closed-issues": "read",
    "pull-approvals": "read",
  },
  rowMarkerPrefix: "<!-- orchestrate:shared-board-row ",
  fineToCoarseState: {
    planned: "planned",
    parked: "parked",
    running: "running",
    waiting: "waiting",
    reported: "running",
    "sent back": "running",
    verified: "running",
    stalled: "waiting",
    crashed: "waiting",
    analysed: "waiting",
    landed: "none",
    reviewed: "none",
    passed: "none",
    failed: "none",
    void: "none",
    "awaiting Ruling Review": "waiting",
    "ready to merge": "ready to merge",
    merged: "merged",
    dropped: "none",
  },
  teammateBlockerClass: "by-design",
};

// The States and labels table (fine state → its coarse state cell and its headline) and the
// milestone list, as TEAM.md gives them. Both are manifest keys, so the page's checker compares them
// with TEAM.md; the operations' "what it gives" is checked the same way.
export const FINE_STATE_ROWS = {
  planned: {
    coarse: "`planned`",
    headline: "Planned in @<login>'s Team Run, not started yet.",
  },
  parked: {
    coarse: "`parked`",
    headline:
      "Parked until #<blocker> is merged, then built on the base branch as it is then, or on the branch it was picked up or restarted from.",
  },
  running: {
    coarse: "`running`",
    headline:
      "Being built on `<branch>`, with no pull request yet; or, once there is one, #<pr> is being worked on.",
  },
  waiting: {
    coarse: "`waiting`",
    headline: "Waiting on @<login> to answer <k> question(s); work on it is paused until then.",
  },
  reported: {
    coarse: "`running`",
    headline: "Its work is reported, and @<login>'s Chief of Staff is checking it.",
  },
  "sent back": {
    coarse: "`running`",
    headline: "Sent back to be fixed after its check.",
  },
  verified: {
    coarse: "`running`",
    headline: "#<pr> is checked and waits on its QA.",
  },
  stalled: {
    coarse: "`waiting`",
    headline: "Stalled, and raised to @<login>.",
  },
  crashed: {
    coarse: "`waiting`",
    headline:
      "Its session ended without a report; its branch is kept, and it waits to be restarted from it.",
  },
  analysed: {
    coarse: "`waiting`",
    headline: "Its options are with @<login>, waiting on a choice.",
  },
  landed: {
    coarse: "none: a Team Run has no integration branch",
    headline: "Never shown.",
  },
  reviewed: {
    coarse: "none: a review Delegation's state, a milestone on its ticket",
    headline: "Never shown.",
  },
  passed: {
    coarse: "none: a QA Delegation's state, a milestone on its ticket",
    headline: "Never shown.",
  },
  failed: {
    coarse: "none: a QA Delegation's state, a milestone on its ticket",
    headline: "Never shown.",
  },
  void: {
    coarse: "none: a QA Delegation's state, a milestone on its ticket",
    headline: "Never shown.",
  },
  "awaiting Ruling Review": {
    coarse: "`waiting`",
    headline: "Waiting on @<login> to review <N> Ruling(s) before it can merge.",
  },
  "ready to merge": {
    coarse: "`ready to merge`",
    headline: "Ready to merge: #<pr> passed every check and merges cleanly into the base branch.",
  },
  merged: {
    coarse: "`merged`",
    headline: "Done: #<pr> was merged on <YYYY-MM-DD>.",
  },
  dropped: {
    coarse: "none: its state label is removed",
    headline: "Taken out of @<login>'s Team Run; nobody runs it here now.",
  },
};
export const MILESTONES = [
  "planned",
  "parked on #<blocker>",
  "unparked: #<blocker> merged",
  "spawned from <branch>@<head>",
  "reported",
  "verified",
  "sent back",
  "stalled",
  "pull request #<pr> opened",
  "pushed <head>",
  "stopped on a Decision Request",
  "question answered",
  "QA passed on <head>",
  "QA failed on <head>",
  "crashed, branch kept at <head>",
  "restarted from <head>",
  "ready to merge",
  "merged",
  "dropped",
  "handed off to @<login> at `<branch>@<head>`",
  "handed off to @<login>, not started",
  "picked up from @<login> at `<branch>@<head>`",
];
MANIFEST.fineStateRows = FINE_STATE_ROWS;
MANIFEST.milestones = MILESTONES;
MANIFEST.trackerOperationGives = Object.fromEntries(
  Object.entries(OPS).map(([op, { gives }]) => [op, gives]),
);
