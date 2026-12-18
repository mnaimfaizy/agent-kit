// The tracker adapter's operations for the merge gate, over a fake `gh`: what
// each one asks GitHub, how it reads the answer, and that a partial answer
// throws rather than being judged.
import assert from "node:assert/strict";
import { test } from "node:test";

import { CONTROL_MARKER } from "../cli/src/factory/init/blueprint.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";
import {
  createGithubTracker,
  buildReadQuery,
  parseReadResponse,
} from "../cli/src/factory/tracker/github.mjs";

const out = (v) => ({
  status: 0,
  stdout: typeof v === "string" ? v : JSON.stringify(v),
  stderr: "",
});
const tracker = (answer) => {
  const calls = [];
  return {
    calls,
    t: createGithubTracker({
      repo: "o/r",
      gh: (args, input) => {
        calls.push({ args, input });
        return answer(args.join(" "), args);
      },
    }),
  };
};
const H = "a".repeat(40);

test("readPull gives the state, head, base, draft flag, body, every changed path and the lines", () => {
  const { t } = tracker((cmd) =>
    /files/.test(cmd)
      ? out([[{ filename: "a.md" }, { filename: "b.md", previous_filename: "old.md" }]])
      : out({
          number: 9,
          state: "open",
          merged: false,
          head: { sha: H },
          base: { ref: "main" },
          draft: true,
          body: "the body",
          mergeable: null,
          changed_files: 2,
          additions: 4,
          deletions: 3,
        }),
  );
  assert.deepEqual(t.readPull(9), {
    number: 9,
    state: "OPEN",
    head: H,
    base: "main",
    draft: true,
    body: "the body",
    mergeable: null,
    files: ["a.md", "b.md", "old.md"],
    lines: 7,
  });
});

test("a draft flag or body GitHub did not send reads as unknown, and an empty body as empty", () => {
  const { t } = tracker((cmd) =>
    /files/.test(cmd)
      ? out([[]])
      : out({
          number: 9,
          state: "open",
          merged: false,
          head: { sha: H },
          base: { ref: "main" },
          body: null,
          mergeable: true,
          changed_files: 0,
        }),
  );
  const pull = t.readPull(9);
  assert.equal(pull.draft, null);
  assert.equal(pull.body, "");
});

test("a pull request merged by a person reads MERGED, and a diff cut short throws", () => {
  const merged = tracker((cmd) =>
    /files/.test(cmd)
      ? out([[]])
      : out({
          number: 9,
          state: "closed",
          merged: true,
          head: { sha: H },
          base: { ref: "main" },
          mergeable: true,
          changed_files: 0,
        }),
  );
  assert.equal(merged.t.readPull(9).state, "MERGED");
  const short = tracker((cmd) =>
    /files/.test(cmd)
      ? out([[{ filename: "a" }]])
      : out({
          number: 9,
          state: "open",
          head: { sha: H },
          base: { ref: "main" },
          changed_files: 5,
        }),
  );
  assert.throws(() => short.t.readPull(9), /1 of 5 files/);
});

test("readCompare gives ahead, behind and the files, and refuses a 300 file list", () => {
  const { t, calls } = tracker(() =>
    out({ ahead_by: 2, behind_by: 1, files: [{ filename: "x" }] }),
  );
  assert.deepEqual(t.readCompare("main", H), { aheadBy: 2, behindBy: 1, files: ["x"] });
  assert.match(calls[0].args[1], /compare\/main\.\.\.a{40}$/);
  const big = tracker(() =>
    out({
      ahead_by: 1,
      behind_by: 0,
      files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` })),
    }),
  );
  assert.throws(() => big.t.readCompare("main", H), /300 files/);
});

test("readRequiredContexts gathers the ruleset's contexts and never a factory one, over every page", () => {
  const { t, calls } = tracker(() =>
    out([
      [
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "ci" }, { context: "factory/qa" }] },
        },
        { type: "pull_request", parameters: {} },
      ],
      [
        {
          type: "required_status_checks",
          parameters: { required_status_checks: [{ context: "lint" }, { context: "ci" }] },
        },
      ],
    ]),
  );
  assert.deepEqual(t.readRequiredContexts("main"), ["ci", "lint"]);
  assert.deepEqual(calls[0].args.slice(-2), ["--paginate", "--slurp"], "past 30 rules too");
  assert.throws(
    () => tracker(() => out({ message: "x" })).t.readRequiredContexts("main"),
    /not a list/,
  );
});

test("readChecks names each check run and status, and refuses a tip with none or too many", () => {
  const node = (n) => out({ data: { repository: { object: { statusCheckRollup: n } } } });
  const { t } = tracker(() =>
    node({
      state: "PENDING",
      contexts: {
        pageInfo: { hasNextPage: false },
        nodes: [
          { __typename: "CheckRun", name: "ci", status: "COMPLETED", conclusion: "SUCCESS" },
          { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS", conclusion: null },
          { __typename: "CheckRun", name: "e2e", status: "COMPLETED", conclusion: "FAILURE" },
          { __typename: "StatusContext", context: "ext", state: "SUCCESS" },
        ],
      },
    }),
  );
  assert.deepEqual(t.readChecks("refs/heads/main"), {
    state: "pending",
    contexts: [
      { name: "ci", state: "success" },
      { name: "lint", state: "pending" },
      { name: "e2e", state: "failure" },
      { name: "ext", state: "success" },
    ],
  });
  assert.throws(() => tracker(() => node(null)).t.readChecks(H), /no checks/);
  assert.throws(
    () =>
      tracker(() =>
        node({ state: "SUCCESS", contexts: { pageInfo: { hasNextPage: true }, nodes: [] } }),
      ).t.readChecks(H),
    /more than 100/,
  );
});

test("updateBranch names the head it read, and writeStageCheck goes through the shared writer", () => {
  const { t, calls } = tracker(() => out(""));
  t.updateBranch(9, H);
  assert.deepEqual(calls[0].args, [
    "api",
    "repos/o/r/pulls/9/update-branch",
    "-X",
    "PUT",
    "-f",
    `expected_head_sha=${H}`,
  ]);
  t.writeStageCheck(H, {
    context: "factory/qa",
    state: "success",
    description: "passed (carried from bbbbbbb)",
  });
  assert.ok(calls[1].args.includes("description=passed (carried from bbbbbbb)"));
  assert.throws(
    () => t.writeStageCheck(H, { context: "ci", state: "success", description: "x" }),
    /not a valid Stage check/,
  );
});

test("the read also asks for closed ready-to-merge issues and closed pull requests, and carries each issue's state", () => {
  const q = buildReadQuery();
  assert.match(q, /states: \[OPEN, CLOSED\][^)]*"factory:ready-to-merge"/);
  // The states but the one that is closed, and the marked specs, read open issues alone.
  assert.equal((q.match(/states: OPEN/g) ?? []).length, STATES.length);
  assert.match(q, /includeClosedPrs: true/);
  const field = { pageInfo: { hasNextPage: false }, nodes: [] };
  const repository = Object.fromEntries(
    Array.from({ length: STATES.length }, (_, i) => [`s${i}`, field]),
  );
  repository.s7 = {
    ...field,
    nodes: [{ number: 3, state: "CLOSED", labels: { nodes: [] }, comments: { nodes: [] } }],
  };
  assert.equal(parseReadResponse({ data: { repository } }).issues[0].state, "CLOSED");
});

test("readControl finds the control issue by its marker and reads each comment's last editor", () => {
  const { t, calls } = tracker((cmd) =>
    /collaborators\/maintainer\/permission/.test(cmd)
      ? out("write")
      : /graphql/.test(cmd)
        ? out({
            data: {
              repository: {
                issue: {
                  comments: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes: [
                      {
                        databaseId: 7,
                        author: { login: "github-actions" },
                        editor: { login: "maintainer" },
                        body: "b",
                        createdAt: "t",
                      },
                      { databaseId: 8, author: null, editor: null, body: null, createdAt: "t" },
                    ],
                  },
                },
              },
            },
          })
        : out([
            [
              { number: 2, body: "no marker" },
              { number: 3, pull_request: {}, body: "<!-- factory:control -->" },
              { number: 4, user: { login: "maintainer" }, body: "x <!-- factory:control --> y" }, // the previous version, with no `v`
            ],
          ]),
  );
  assert.equal(
    CONTROL_MARKER,
    "<!-- factory:control v=1 -->",
    "the marker setup writes is the one read",
  );
  assert.deepEqual(t.readControl(), {
    number: 4,
    comments: [
      { id: 7, author: "github-actions", editor: "maintainer", body: "b", createdAt: "t" },
      { id: 8, author: "", editor: null, body: "", createdAt: "t" },
    ],
  });
  assert.ok(
    calls.every((c) => !c.args.includes("-X")),
    "reads only",
  );
  assert.ok(calls.at(-1).args.includes("number=4"));
});

test("readControl is null with no control issue, and a failed or partial read throws", () => {
  assert.equal(tracker(() => out([[{ number: 2, body: "x" }]])).t.readControl(), null);
  assert.throws(
    () => tracker(() => ({ status: 1, stdout: "", stderr: "HTTP 403" })).t.readControl(),
    /HTTP 403/,
  );
  const partial = tracker((cmd) =>
    /graphql/.test(cmd)
      ? out({ data: null })
      : /permission/.test(cmd)
        ? out("write")
        : out([[{ number: 4, user: { login: "maintainer" }, body: "<!-- factory:control -->" }]]),
  );
  assert.throws(() => partial.t.readControl(), /could not be read/);
});

const controlIssues = out([
  [{ number: 4, user: { login: "maintainer" }, body: "<!-- factory:control v=1 -->" }],
]);
const node = (id) => ({
  databaseId: id,
  author: { login: "github-actions" },
  editor: null,
  body: `c${id}`,
  createdAt: "t",
});
// (The cursor is a fake: the count of comments already served.)
// A control issue holding `total` comments, served 100 to a page by cursor.
const pagedControl =
  (total, { failAt = null } = {}) =>
  (cmd, args) => {
    if (/permission/.test(cmd)) return out("write");
    if (!/graphql/.test(cmd)) return controlIssues;
    const after = args.find((a) => a.startsWith("after="))?.slice(6);
    const start = after ? Number(after) : 0;
    if (failAt !== null && start >= failAt) return { status: 1, stdout: "", stderr: "HTTP 502" };
    const end = Math.min(start + 100, total);
    return out({
      data: {
        repository: {
          issue: {
            comments: {
              pageInfo: { hasNextPage: end < total, endCursor: String(end) },
              nodes: Array.from({ length: end - start }, (_, i) => node(start + i + 1)),
            },
          },
        },
      },
    });
  };

test("readControl pages the comments in full: a marker beyond the newest 100 is read", () => {
  const { t } = tracker(pagedControl(250));
  const control = t.readControl();
  assert.equal(control.comments.length, 250);
  assert.equal(control.comments[0].id, 1, "the oldest comment, past the newest 100, is read");
  assert.equal(control.comments.at(-1).id, 250);
});

test("readControl throws, and never returns a partial list, when a later page cannot be read", () => {
  assert.throws(() => tracker(pagedControl(250, { failAt: 100 })).t.readControl(), /HTTP 502/);
});

test("readControl throws when the issue has more comments than the cap, never a truncated list", () => {
  assert.throws(() => tracker(pagedControl(10_001)).t.readControl(), /more than/);
});

test("readControl throws on a page that says nothing about a next page", () => {
  const { t } = tracker((cmd) =>
    /permission/.test(cmd)
      ? out("write")
      : /graphql/.test(cmd)
        ? out({ data: { repository: { issue: { comments: { nodes: [node(1)] } } } } })
        : controlIssues,
  );
  assert.throws(() => t.readControl(), /in full/);
});

test("a trip marker beyond the newest 100 comments, past 30 days of evidence, still trips the gate", async () => {
  const { tripState } = await import("../cli/src/factory/gate/trip.mjs");
  const answer = pagedControl(250);
  const { t } = tracker((cmd, args) => {
    const res = answer(cmd, args);
    if (!/graphql/.test(cmd)) return res;
    const body = JSON.parse(res.stdout);
    const first = body.data.repository.issue.comments.nodes[0];
    if (first.databaseId === 1) {
      first.body = "<!-- factory:trip v=1 at=2026-01-01T00:00:00Z state=tripped -->";
    }
    return out(body);
  });
  const { comments } = t.readControl();
  const state = tripState({
    evidenceAt: null,
    comments,
    writers: [],
    isEngine: (l) => l === "github-actions",
    barMet: null,
  });
  assert.equal(state.state, "tripped");
});

test("a truncated control read makes the trip unreadable, so the gate is shadow, never on", async () => {
  const { attachTrip } = await import("../cli/src/factory/gate/trip-reads.mjs");
  const { t } = tracker(pagedControl(10_001));
  const read = {};
  attachTrip(read, {
    tracker: t,
    engine: { identity: "github-actions" },
    readEvidence: () => ({ issues: [] }),
    autoTiers: [],
    now: Date.now(),
    log: () => {},
  });
  assert.equal(read.trip.state, "unreadable");
});

test("readControl ignores a marker issue opened by someone without write access, and takes the oldest of the writers'", () => {
  const permission = { mallory: "read", alice: "write", bob: "admin" };
  const answer = (cmd, args) => {
    const who = /collaborators\/(\w+)\/permission/.exec(cmd)?.[1];
    if (who) return out(permission[who]);
    if (/graphql/.test(cmd))
      return out({
        data: {
          repository: { issue: { comments: { pageInfo: { hasNextPage: false }, nodes: [] } } },
        },
      });
    return out([
      [
        { number: 2, user: { login: "mallory" }, body: "<!-- factory:control v=1 -->" },
        { number: 9, user: { login: "bob" }, body: "<!-- factory:control v=1 -->" },
        { number: 5, user: { login: "alice" }, body: "<!-- factory:control v=1 -->" },
      ],
    ]);
  };
  const { t } = tracker(answer);
  assert.equal(t.readControl().number, 5, "mallory's #2 is older but not a writer's");
  const onlyPlanted = tracker((cmd) =>
    /permission/.test(cmd)
      ? out("read")
      : out([[{ number: 2, user: { login: "mallory" }, body: "<!-- factory:control v=1 -->" }]]),
  );
  assert.equal(onlyPlanted.t.readControl(), null);
});

test("readChecks keeps when each check started, so the newest of a name can be told", () => {
  const { t, calls } = tracker(() =>
    out({
      data: {
        repository: {
          object: {
            statusCheckRollup: {
              state: "SUCCESS",
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "ci",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    startedAt: "2026-12-02T09:00:00Z",
                  },
                  {
                    __typename: "CheckRun",
                    name: "ci",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                    startedAt: "2026-12-02T09:30:00Z",
                  },
                  {
                    __typename: "StatusContext",
                    context: "ext",
                    state: "SUCCESS",
                    createdAt: "2026-12-02T09:10:00Z",
                  },
                ],
              },
            },
          },
        },
      },
    }),
  );
  assert.deepEqual(t.readChecks(H).contexts, [
    { name: "ci", state: "failure", at: "2026-12-02T09:00:00Z" },
    { name: "ci", state: "success", at: "2026-12-02T09:30:00Z" },
    { name: "ext", state: "success", at: "2026-12-02T09:10:00Z" },
  ]);
  assert.match(calls[0].args.join(" "), /startedAt/);
  assert.match(calls[0].args.join(" "), /createdAt/);
});

test("readFailedChecks names only the failed checks and statuses of a head, the newest of each name, and nothing they say", () => {
  const secret = "ghp_" + "A".repeat(36);
  const { t, calls } = tracker(() =>
    out({
      data: {
        repository: {
          object: {
            statusCheckRollup: {
              state: "FAILURE",
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  {
                    __typename: "CheckRun",
                    name: "test",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    startedAt: "2026-12-02T09:00:00Z",
                    summary: `token ${secret}`,
                    text: `leaked ${secret}`,
                  },
                  {
                    __typename: "CheckRun",
                    name: "test",
                    status: "COMPLETED",
                    conclusion: "TIMED_OUT",
                    startedAt: "2026-12-02T09:20:00Z",
                  },
                  {
                    __typename: "CheckRun",
                    name: "lint",
                    status: "COMPLETED",
                    conclusion: "FAILURE",
                    startedAt: "2026-12-02T09:00:00Z",
                  },
                  {
                    __typename: "CheckRun",
                    name: "lint",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                    startedAt: "2026-12-02T09:30:00Z",
                  },
                  {
                    __typename: "CheckRun",
                    name: "build",
                    status: "COMPLETED",
                    conclusion: "SUCCESS",
                  },
                  { __typename: "CheckRun", name: "e2e", status: "IN_PROGRESS", conclusion: null },
                  {
                    __typename: "StatusContext",
                    context: "ci/external",
                    state: "ERROR",
                    description: secret,
                  },
                  { __typename: "StatusContext", context: "deploy", state: "SUCCESS" },
                ],
              },
            },
          },
        },
      },
    }),
  );
  const names = t.readFailedChecks(H);
  assert.deepEqual(names, ["test", "ci/external"]);
  assert.ok(!JSON.stringify(names).includes(secret), "no check output reaches the names");
  assert.ok(calls[0].args.includes(`expr=${H}`), "the head is read by its sha");
  assert.throws(() => t.readFailedChecks("main"), /not a commit sha/);
  assert.throws(
    () =>
      tracker(() =>
        out({ data: { repository: { object: { statusCheckRollup: null } } } }),
      ).t.readFailedChecks(H),
    /no checks/,
  );
});

test("readFailedChecks tells same-named checks of different workflows apart, and a status from a check run", () => {
  const run = (name, suite, conclusion, startedAt) => ({
    __typename: "CheckRun",
    name,
    status: "COMPLETED",
    conclusion,
    startedAt,
    checkSuite: { id: suite },
  });
  const { t, calls } = tracker(() =>
    out({
      data: {
        repository: {
          object: {
            statusCheckRollup: {
              state: "FAILURE",
              contexts: {
                pageInfo: { hasNextPage: false },
                nodes: [
                  // Workflow A's `build` failed; workflow B's later `build` passed.
                  run("build", "suite-a", "FAILURE", "2026-12-02T10:00:00Z"),
                  run("build", "suite-b", "SUCCESS", "2026-12-02T10:01:00Z"),
                  // A re-run in the same suite: only the newest counts.
                  run("lint", "suite-a", "FAILURE", "2026-12-02T10:00:00Z"),
                  run("lint", "suite-a", "SUCCESS", "2026-12-02T10:05:00Z"),
                  // A status that shares a check run's name is its own check.
                  run("deploy", "suite-c", "SUCCESS", "2026-12-02T10:00:00Z"),
                  {
                    __typename: "StatusContext",
                    context: "deploy",
                    state: "FAILURE",
                    createdAt: "2026-12-02T09:00:00Z",
                  },
                ],
              },
            },
          },
        },
      },
    }),
  );
  assert.deepEqual(t.readFailedChecks(H), ["build", "deploy"]);
  assert.match(calls[0].args.join(" "), /checkSuite \{ id \}/, "each check run's suite is read");
});
