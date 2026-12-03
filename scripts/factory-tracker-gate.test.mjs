// The tracker adapter's operations for the merge gate, over a fake `gh`: what
// each one asks GitHub, how it reads the answer, and that a partial answer
// throws rather than being judged.
import assert from "node:assert/strict";
import { test } from "node:test";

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

test("readPull gives the state, head, base, every changed path and the lines", () => {
  const { t } = tracker((cmd) =>
    /files/.test(cmd)
      ? out([[{ filename: "a.md" }, { filename: "b.md", previous_filename: "old.md" }]])
      : out({
          number: 9,
          state: "open",
          merged: false,
          head: { sha: H },
          base: { ref: "main" },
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
    mergeable: null,
    files: ["a.md", "b.md", "old.md"],
    lines: 7,
  });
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

test("readRequiredContexts gathers the ruleset's contexts and never a factory one", () => {
  const { t } = tracker(() =>
    out([
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "ci" }, { context: "factory/qa" }] },
      },
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "lint" }, { context: "ci" }] },
      },
      { type: "pull_request", parameters: {} },
    ]),
  );
  assert.deepEqual(t.readRequiredContexts("main"), ["ci", "lint"]);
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
  assert.equal((q.match(/states: OPEN/g) ?? []).length, 8);
  assert.match(q, /includeClosedPrs: true/);
  const field = { pageInfo: { hasNextPage: false }, nodes: [] };
  const repository = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i}`, field]));
  repository.s6 = {
    ...field,
    nodes: [{ number: 3, state: "CLOSED", labels: { nodes: [] }, comments: { nodes: [] } }],
  };
  assert.equal(parseReadResponse({ data: { repository } }).issues[0].state, "CLOSED");
});
