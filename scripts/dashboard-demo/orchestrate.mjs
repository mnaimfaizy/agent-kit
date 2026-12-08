// The Orchestrate half of the dashboard demo: the past-runs dashboard and each run's live board,
// rendered by the real `records.mjs` commands from the run folders committed under
// `scripts/fixtures/dashboard-demo/orchestrate/` (its README lists them).
//
// The run folders are copied into a temp folder with an `orchestrate.config.yml` whose
// `run_dir` points at the copy. Then, as a Chief of Staff would: `derive` on each closed run
// (with that run's operator), the Factory's own builders for the Stage records, `board` on each
// run folder, and `dashboard` (with `--repo`, then with `--local-logs`). Every call goes through
// `main(argv, io)` with injected io: a fixed clock, no environment, and an `exec` that answers
// every `gh`/`glab`/`git` call with a failure, so nothing reaches the network or a real CLI.
//
// The pages name the records script they rebuild with. It sits outside the temp folder, so the
// command would print its absolute path; the demo writes it repository-relative instead, so the
// pages are the same bytes on every machine.
//
// States no fixture reaches, because the demo is offline with no sink and no server:
//   - anything read from a sink: the sink-read, cached and could-not-read lines, the "not
//     uploaded" badge, records whose source is the sink or both, "local and sink copies differ",
//     and the skipped sink paths list;
//   - qualified slugs and aliases for two runs that share an id (local records are keyed
//     `<id>.json`, so a second local copy is skipped as a repeated run id instead);
//   - the served live board (`serve`): its notify button, and its server-stopped and
//     server-trouble banners;
//   - "No run names its repository" on All repositories, which needs every record to lack one;
//   - a board's "No Ruling made yet." (both autonomous fixtures have Rulings);
//   - credential redaction and the 60,000-character cut of an Activity Log (no fixture holds a
//     token-shaped string or a log that long).

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildEngineRecord, runIdOf } from "../../cli/src/factory/records/engine-record.mjs";
import { buildStageRecord } from "../../cli/src/factory/records/record.mjs";
import { renderDashboard } from "../../skills/orchestrate/pages/dashboard.mjs";
import { CAUSES, STEP_KINDS, main } from "../../skills/orchestrate/records.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FIXTURES = join(ROOT, "scripts", "fixtures", "dashboard-demo", "orchestrate");
const RECORDS_SCRIPT = join(ROOT, "skills", "orchestrate", "records.mjs");
const RECORDS_SCRIPT_SHOWN = "skills/orchestrate/records.mjs";

/** When the dashboard was built: the end of every date range on the teammates panels. */
export const BUILT_AT = "2026-12-01T12:00:00Z";

const A = "github.com/demo-org/demo-repo";
const B = "github.com/demo-org/demo-api";
const GL = "gitlab.com/demo-group/platform/demo-web";
const FACTORY = "github.com/demo-org/demo-factory";

/**
 * Each run folder: who ran it (`operator`, the `ORCHESTRATE_OPERATOR` its `derive` sees; null for
 * none), whether it is closed (so derived), when its board is built, and what its board shows.
 */
export const RUNS = Object.freeze([
  {
    id: "2026-11-24-spec-410",
    operator: "demo-alice",
    closed: true,
    boardAt: "2026-11-24T15:20:00Z",
    title: "Board: closed spec run, merged",
    description: `${A}, spec #410 on an integration branch, relay, by demo-alice. Closed and merged.`,
    shows: [
      "every card in Merged, Checking (sent back reads as Running) and Landed",
      "the link to the run's page in the dashboard",
      "nothing waits on you, no stale warning (closed)",
      "Activity Logs in the run drawer and in d411's drawer",
    ],
  },
  {
    id: "2026-11-26-12-14",
    operator: "demo-bob",
    closed: true,
    boardAt: "2026-11-26T13:30:00Z",
    title: "Board: closed autonomous run, with a Ruling Ledger",
    description: `${A}, tickets #12 and #14, go autonomous, by demo-bob. Closed partly merged, with a wait still open.`,
    shows: [
      "the Rulings section: R1 upheld, R2 overturned, R3 needs re-review (cites R2)",
      "Ruling drawers with question, options, choice, evidence, cites and verdict history",
      "a merge wait still open at close-out, in Needs you",
      "QA cards failed and passed; a dropped card",
    ],
  },
  {
    id: "2026-11-18-spec-520",
    operator: "demo-alice",
    closed: true,
    boardAt: "2026-11-18T12:10:00Z",
    title: "Board: closed Team Run, abandoned",
    description: `${A}, spec #520, demo-alice's first Team Run. Abandoned; taken over by demo-carol.`,
    shows: ["the Shared Board link (spec #520)", "a dropped card", "the dashboard link"],
  },
  {
    id: "2026-11-20-spec-520",
    operator: "demo-carol",
    closed: true,
    boardAt: "2026-11-20T14:00:00Z",
    title: "Board: closed Team Run, merged",
    description: `${A}, spec #520, demo-carol's run. Took over 2026-11-18-spec-520 and an id no record has; parked on demo-alice's #521.`,
    shows: ["Merged cards", "a teammate-blocker wait, closed, in d524's drawer"],
  },
  {
    id: "2026-11-21-spec-520",
    operator: "demo-alice",
    closed: true,
    boardAt: "2026-11-21T11:45:00Z",
    title: "Board: closed Team Run, partly merged",
    description: `${A}, spec #520, demo-alice's second run, parked on demo-carol's #524.`,
    shows: ["a landed card and a dropped card", "the Shared Board link"],
  },
  {
    id: "2026-10-05-77",
    operator: "demo-bob",
    closed: true,
    boardAt: "2026-10-05T16:25:00Z",
    title: "Board: closed tickets run (October)",
    description: `${B}, ticket #77, by demo-bob. In the 90-day range, not the 30-day one.`,
    shows: ["one Merged card", "a write in the human's name in the feed"],
  },
  {
    id: "2026-08-14-31",
    operator: "demo-alice",
    closed: true,
    boardAt: "2026-08-14T11:35:00Z",
    title: "Board: closed run with no plan approval (August)",
    description: `${B}, ticket #31, by demo-alice. Abandoned; only in the All range.`,
    shows: ["a dropped card", "no landing, no plan approval"],
  },
  {
    id: "2026-11-28-60-61",
    operator: "demo-bob",
    closed: true,
    boardAt: "2026-11-28T10:00:00Z",
    title: "Board: closed analysis-only run",
    description: `${B}, tickets #60 and #61, by demo-bob. Both Delegations analysis; closed analysed, with no pull request.`,
    shows: ["two Analysed cards", "the analysed outcome, left out of the merge rate"],
  },
  {
    id: "2026-11-12-90",
    operator: "demo-bob",
    closed: true,
    boardAt: "2026-11-12T11:30:00Z",
    title: "Board: closed run, two sub-agents",
    description: `${B}, tickets #90 and #91, by demo-bob. Merged.`,
    shows: ["two Merged cards", "a readiness-answer wait in the run drawer"],
  },
  {
    id: "2026-11-05-55",
    operator: null,
    closed: true,
    boardAt: "2026-11-05T12:00:00Z",
    title: "Board: closed run with no login",
    description: `${B}, ticket #55. Derived with no ORCHESTRATE_OPERATOR and no tracker CLI, so the record has no operator.`,
    shows: ["a Merged card", "a dashboard link keyed under no login (-)"],
  },
  {
    id: "2026-11-06-56",
    operator: "demo-bob",
    closed: true,
    boardAt: "2026-11-06T14:15:00Z",
    title: "Board: closed run with no repository",
    description:
      "Ticket #56, by demo-bob. Its run-opened names no repo and there is no git remote, so the record has none.",
    shows: ["a dropped card", "a dashboard link keyed on the run id alone"],
  },
  {
    id: "2026-11-10-spec-87",
    operator: "demo-alice",
    closed: true,
    boardAt: "2026-11-10T17:10:00Z",
    title: "Board: closed GitLab Team Run",
    description: `${GL} (a GitLab subgroup project), spec #87, by demo-alice.`,
    shows: ["the Shared Board link to a GitLab issue (/-/issues/87)", "a Merged card"],
  },
  {
    id: "2026-12-01-spec-600",
    operator: "demo-alice",
    closed: false,
    boardAt: "2026-12-01T11:00:00Z",
    title: "Board: run in progress, every state, fresh heartbeat",
    description: `${A}, spec #600, go autonomous, by demo-alice. Last heartbeat 3 minutes before the board was built.`,
    shows: [
      "every column: Planned, Needs you, Running, Checking, Landed",
      "board.md states no event carries: reported, verified, stalled, crashed, void, awaiting Ruling Review, ready to merge",
      "stalled and crashed in Needs you with no wait; a waiting card with a Decision Request; a run wait card (review label)",
      "the Verification cell on each card",
      "Rulings: unreviewed, upheld, overturned, needs re-review, and R5 with no Ledger entry",
      "no stale warning",
    ],
  },
  {
    id: "2026-12-01-33",
    operator: "demo-bob",
    closed: false,
    boardAt: "2026-12-01T11:00:00Z",
    title: "Board: run in progress, stale heartbeat",
    description: `${B}, tickets #33 and #34, by demo-bob. The last heartbeat was 50 minutes before the board was built; the heartbeat is every 10.`,
    shows: [
      "the stale warning",
      "a running card and a planned card",
      "no board.md and no Activity Log on this machine",
    ],
  },
  {
    id: "2026-12-01-spec-700",
    operator: "demo-carol",
    closed: false,
    boardAt: "2026-12-01T10:13:00Z",
    title: "Board: Team Run in progress, parked tickets",
    description: `${A}, spec #700, a Team Run by demo-carol, parked on demo-alice's tickets.`,
    shows: [
      "the Shared Board link",
      "a parked card (Parked on #705 (@demo-alice)), never in Needs you",
      "a parked card that then waits on you: waiting, in Needs you, with both waits",
      "a not-yet-started ticket that is parked: planned, with its parked chip",
    ],
  },
]);

/** The one transport: every tracker CLI and git call fails, as on a machine with neither. */
function offlineExec(command) {
  return { code: 1, out: "", err: `the dashboard demo runs no ${command}` };
}

const io = (cwd, extra = {}) => ({ cwd, env: {}, exec: offlineExec, ...extra });
const at = (iso) => () => new Date(iso);

async function must(argv, options) {
  const result = await main(argv, options);
  if (result.code !== 0)
    throw new Error(`records.mjs ${argv.join(" ")} failed (${result.code}):\n${result.out}`);
  return result;
}

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

/** The Stage records (`run-record/2`), from `stage-runs.json`, by the Factory's own builders. */
export function stageRecords() {
  const inputs = JSON.parse(readFileSync(join(FIXTURES, "stage-runs.json"), "utf8"));
  const usageText = (usage) => (usage ? JSON.stringify(usage) : "");
  const workflow = inputs.workflow.map(({ usage, now, ...rest }) =>
    buildStageRecord({ ...rest, usageText: usageText(usage), now: new Date(now) }),
  );
  const engine = inputs.orchestrate.map(({ claim, usage, now, ...rest }) =>
    buildEngineRecord({
      ...rest,
      runId: runIdOf(claim),
      usageText: usageText(usage) || null,
      now: new Date(now),
    }),
  );
  return [...workflow, ...engine];
}

/**
 * Lay the demo out in `work`: the config, the run folders, the derived Run Records, the Stage
 * records, and the records the dashboard must skip. Returns the derived records.
 */
async function prepare(work) {
  writeFileSync(join(work, "orchestrate.config.yml"), "run_dir: runs\n");
  const runs = join(work, "runs");
  const records = join(runs, "records");
  mkdirSync(records, { recursive: true });
  for (const r of RUNS) cpSync(join(FIXTURES, r.id), join(runs, r.id), { recursive: true });

  const derived = [];
  for (const r of RUNS.filter((x) => x.closed)) {
    const env = r.operator ? { ORCHESTRATE_OPERATOR: r.operator } : {};
    await must(["derive", `runs/${r.id}`], io(work, { env }));
    derived.push(JSON.parse(readFileSync(join(records, `${r.id}.json`), "utf8")));
  }

  const stages = stageRecords();
  for (const record of stages) writeJson(join(records, `${record.run.id}.json`), record);

  // What the dashboard skips, each with its warning. A hand-edit: a derived record given a prose field.
  const edited = structuredClone(derived.find((d) => d.run.id === "2026-11-12-90"));
  edited.run.id = "2026-11-12-90-edited";
  edited.run.note = "merged after a long review";
  writeJson(join(records, "zz-hand-edited.json"), edited);
  // A record cut short by a crash mid-write: not JSON.
  cpSync(join(FIXTURES, "skipped", "truncated.txt"), join(records, "zz-truncated.json"));
  // A second copy of a record under another name: its run id is already shown.
  cpSync(join(records, "2026-11-24-spec-410.json"), join(records, "zz-copy-of-410.json"));
  // A folder where a record should be: not readable.
  mkdirSync(join(records, "zz-unreadable.json"));
  return { derived, stages };
}

/** The pages name the records script by its repository path, never this machine's. */
function portable(text, work) {
  const shown = text
    .replaceAll(`&quot;${RECORDS_SCRIPT}&quot;`, RECORDS_SCRIPT_SHOWN)
    .replaceAll(`"${RECORDS_SCRIPT}"`, RECORDS_SCRIPT_SHOWN)
    .replaceAll(RECORDS_SCRIPT, RECORDS_SCRIPT_SHOWN);
  if (shown.includes(work) || shown.includes(ROOT))
    throw new Error("a demo page names a path on this machine");
  return shown;
}

/** The derived Run Records and the Stage records of the demo, built in a temp folder and returned. */
export async function demoRecords() {
  const work = mkdtempSync(join(tmpdir(), "orchestrate-demo-"));
  try {
    return await prepare(work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Write the Orchestrate pages under `<outDir>/orchestrate/`: the dashboards and each run's board.
 * Returns the scenarios, `{file, scenario, title, description, shows}`, `file` relative to `outDir`.
 */
export async function buildOrchestrateDemo(outDir) {
  const out = join(outDir, "orchestrate");
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "orchestrate-demo-"));
  const put = (name, text) => {
    const path = join(out, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, portable(text, work));
  };
  const take = (path) => readFileSync(join(work, path), "utf8");
  const scenarios = [];
  try {
    await prepare(work);

    // The boards: each run folder's, on the clock its run says.
    for (const r of RUNS) {
      await must(["board", `runs/${r.id}`], io(work, { now: at(r.boardAt) }));
      put(`${r.id}/board.html`, take(`runs/${r.id}/board.html`));
    }
    const stale = RUNS.find((r) => r.id === "2026-12-01-33");
    await must(
      ["board", `runs/${stale.id}`, "--heartbeat", "none"],
      io(work, { now: at(stale.boardAt) }),
    );
    put(`${stale.id}/board-no-heartbeat.html`, take(`runs/${stale.id}/board.html`));

    // The dashboards: one opened on a repository, then the whole one and its local-logs twin.
    const now = at(BUILT_AT);
    await must(["dashboard", "--repo", B], io(work, { now }));
    put("dashboard-repo-demo-api.html", take("runs/dashboard.html"));
    await must(["dashboard", "--local-logs"], io(work, { now }));
    put("dashboard.html", take("runs/dashboard.html"));
    put("dashboard.local.html", take("runs/dashboard.local.html"));

    // A run_dir holding only Stage records.
    const only = join(work, "stages-only");
    mkdirSync(join(only, "runs", "records"), { recursive: true });
    writeFileSync(join(only, "orchestrate.config.yml"), "run_dir: runs\n");
    for (const record of stageRecords().filter((s) => s.run.repo === FACTORY))
      writeJson(join(only, "runs", "records", `${record.run.id}.json`), record);
    await must(["dashboard"], io(only, { now }));
    put("dashboard-stages-only.html", readFileSync(join(only, "runs", "dashboard.html"), "utf8"));

    // No records at all: the command refuses and writes no page, so the page module draws the empty one.
    const empty = join(work, "empty");
    mkdirSync(empty);
    writeFileSync(join(empty, "orchestrate.config.yml"), "run_dir: runs\n");
    const refused = await main(["dashboard"], io(empty, { now }));
    if (refused.code !== 1 || existsSync(join(empty, "runs", "dashboard.html")))
      throw new Error("the dashboard with no records was expected to refuse and write nothing");
    put(
      "dashboard-empty.html",
      renderDashboard([], {
        vocabulary: { causes: CAUSES, stepKinds: STEP_KINDS },
        builtAt: BUILT_AT,
        rebuild: {
          slash: "/orchestrate --dashboard",
          node: `node ${RECORDS_SCRIPT_SHOWN} dashboard`,
        },
      }),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  scenarios.push(
    {
      file: "orchestrate/dashboard.html",
      scenario: "orchestrate-dashboard",
      title: "Past-runs dashboard",
      // Counted from the fixtures, so the index never names a number the build no longer has.
      description: `records.mjs dashboard over ${RUNS.filter((r) => r.closed).length} derived Run Records and ${stageRecords().length} Stage records, in GitHub repositories and a GitLab subgroup project, built offline with no sink. Pages are reached by the hash; the routes below.`,
      shows: [
        "#/ All repositories: four skipped-record warnings (a hand-edited record, one that is not JSON, a repeated run id, one not readable); the KPI tiles; the avoidable trend over August, October and November; the per-repository chart",
        "#/ People by host, in the ranges 30 days, 90 days and All, each with data: demo-alice on github.com (two repositories) and on gitlab.com is two people; a run with no repository and one with no login are noted, not shown",
        "#/ the Namespaces tree, with (no login); the Repository switcher",
        `#/repo/${A}: human steps stacked by cause, People, Spec pages, and Stage runs grouped by task (every Stage, every exit, every Stage check, both engines)`,
        `#/repo/${A}/spec/520: the Spec page: three Team Runs by two teammates on one clock, teammate-blocker bands, superseded by, a took-over id not shown, tickets built, time parked`,
        `#/repo/${A}/person/demo-alice: a Person page`,
        `#/repo/${B}/person/demo-alice: a Person page with no runs in 30 or 90 days`,
        `#/repo/${FACTORY}: a repository with only Stage runs`,
        "#/run/2026-11-24-spec-410/summary: every Delegation kind and Executor; the Timeline, Delegations, Human steps, Reviews & CI (a failed CI), Log and Record tabs; Delegation and step pages",
        "#/run/2026-11-26-12-14/steps: every QA step kind, a step by the Chief of Staff and one by a Delegation, a wait still open at close, Rulings made, upheld and overturned",
        "#/key: every cause, step kind and timeline mark",
      ],
    },
    {
      file: "orchestrate/dashboard.local.html",
      scenario: "orchestrate-dashboard-local",
      title: "Past-runs dashboard with --local-logs",
      description:
        "records.mjs dashboard --local-logs: the same records, with each run folder's Activity Log on its Log tab.",
      shows: [
        "the 'contains private prose' banner",
        "#/run/2026-11-24-spec-410/log: the Activity Log (local only) panel",
        "#/run/2026-11-12-90/log: the 'no prose for this run' panel",
      ],
    },
    {
      file: "orchestrate/dashboard-repo-demo-api.html",
      scenario: "orchestrate-dashboard-repo",
      title: "Past-runs dashboard with --repo",
      description: `records.mjs dashboard --repo ${B}: the page opens on that repository.`,
      shows: ["the --repo home", "the rebuild command with --repo"],
    },
    {
      file: "orchestrate/dashboard-stages-only.html",
      scenario: "orchestrate-dashboard-stages-only",
      title: "Past-runs dashboard with only Stage records",
      description: `A run_dir holding only ${FACTORY}'s Stage records.`,
      shows: ["All repositories with no tiles, charts or people: only Namespaces"],
    },
    {
      file: "orchestrate/dashboard-empty.html",
      scenario: "orchestrate-dashboard-empty",
      title: "Past-runs dashboard with zero records",
      description:
        "records.mjs dashboard refuses with no records ('no Run Records in …: derive one at close-out') and writes no page; this is the page module's own rendering of zero entries.",
      shows: ["0 Run Records, n/a merge rate, no top cause, empty tables"],
    },
    ...RUNS.map((r) => ({
      file: `orchestrate/${r.id}/board.html`,
      scenario: `orchestrate-board-${r.id}`,
      title: r.title,
      description: r.description,
      shows: r.shows,
    })),
    {
      file: "orchestrate/2026-12-01-33/board-no-heartbeat.html",
      scenario: "orchestrate-board-no-heartbeat",
      title: "Board: no heartbeat armed",
      description: "The stale run's board again, built with --heartbeat none.",
      shows: [
        "no stale warning: with no heartbeat armed nothing is stale",
        "--heartbeat none in the rebuild command",
      ],
    },
  );
  return scenarios;
}
