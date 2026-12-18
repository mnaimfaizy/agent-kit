// The rules for stopping before extra scope, replanning twice at most, reusing one active branch
// and recovering saved work (cli/src/plan/replan.mjs).
//
// See ADR 0064.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_REPLAN_LIMIT,
  decideScopeStop,
  findActiveBranch,
  humanCommits,
  planRecovery,
  recheckAttempt,
  replanLimit,
} from "../cli/src/plan/replan.mjs";

const ALLOWED = ["docs/a.md", "docs/b.md", "src/c.mjs"];
const sha = (c) => c.repeat(40);
const stop = (over = {}) =>
  decideScopeStop({
    requested: ["src/d.mjs"],
    isAllowed: (p) => ALLOWED.includes(p),
    isForbidden: (p) => p === ".env" || p.startsWith(".git/"),
    revisions: 0,
    limit: 2,
    riskBefore: "low",
    riskNow: "low",
    approvalNeeded: false,
    ...over,
  });

describe("a request for a fourth path", () => {
  it("stops before the edit and asks for a replan", () => {
    const verdict = stop();
    assert.equal(verdict.stop, true);
    assert.equal(verdict.action, "replan");
    assert.deepEqual(verdict.paths, ["src/d.mjs"]);
  });

  it("does not stop for a path the plan already allows", () => {
    assert.equal(stop({ requested: ["docs/a.md"] }).stop, false);
    assert.equal(stop({ requested: [] }).action, "continue");
  });

  it("refuses a path no plan can allow, whatever the budget", () => {
    const verdict = stop({ requested: [".env", "src/d.mjs"] });
    assert.equal(verdict.action, "refuse");
    assert.deepEqual(verdict.refused, [".env"]);
  });

  it("asks a person when the revised scope needs an approval", () => {
    const verdict = stop({ approvalNeeded: true });
    assert.equal(verdict.action, "ask");
    assert.match(verdict.reasons.join(" "), /approval/);
  });

  it("asks a person when risk rose, or is not known", () => {
    assert.equal(stop({ riskNow: "high" }).action, "ask");
    assert.equal(stop({ riskBefore: "high", riskNow: "low" }).action, "replan");
    assert.equal(stop({ riskNow: undefined }).action, "ask");
    assert.equal(stop({ riskNow: "extreme" }).action, "ask");
  });

  it("leaves the risk to the revised plan when the caller cannot assess it", () => {
    assert.equal(
      stop({ riskBefore: undefined, riskNow: undefined, deferRisk: true }).action,
      "replan",
    );
    assert.equal(stop({ riskBefore: undefined, riskNow: undefined }).action, "ask");
  });

  it("asks a person when policy does not permit resuming", () => {
    assert.equal(stop({ policyPermits: false }).action, "ask");
  });
});

describe("the automatic revision limit", () => {
  it("replans on the first and the second revision, and asks at the limit", () => {
    assert.equal(stop({ revisions: 0 }).action, "replan");
    assert.equal(stop({ revisions: 1 }).action, "replan");
    const atLimit = stop({ revisions: 2 });
    assert.equal(atLimit.action, "ask");
    assert.match(atLimit.reasons[0], /limit is 2/);
    assert.equal(stop({ revisions: 3 }).action, "ask");
  });

  it("defaults to two and takes a Consumer's own number", () => {
    assert.equal(DEFAULT_REPLAN_LIMIT, 2);
    assert.equal(stop({ limit: undefined, revisions: 2 }).action, "ask");
    assert.equal(stop({ limit: 3, revisions: 2 }).action, "replan");
    assert.equal(stop({ limit: 0, revisions: 0 }).action, "ask");
  });

  it("reads a limit that is no whole number from 0 to 10 as the default", () => {
    for (const bad of [-1, 11, 1.5, "x", null, NaN, "999"]) {
      assert.equal(replanLimit(bad), 2, String(bad));
    }
    assert.equal(replanLimit("3"), 3);
    assert.equal(replanLimit(0), 0);
  });

  it("asks when the count of revisions is not a number", () => {
    for (const revisions of [undefined, -1, 1.5, "1", NaN]) {
      assert.equal(stop({ revisions }).action, "ask", String(revisions));
    }
  });
});

describe("rechecking an Attempt", () => {
  const ok = {
    approvalNeeded: false,
    riskBefore: "low",
    riskNow: "low",
    verifiedHead: sha("a"),
    head: sha("a"),
  };

  it("proceeds when authority, risk and the head all stand", () => {
    assert.deepEqual(recheckAttempt(ok), { proceed: true, headMoved: false, reasons: [] });
  });

  it("does not proceed on a lapsed approval, a risk that rose or an unknown", () => {
    assert.equal(recheckAttempt({ ...ok, approvalNeeded: true }).proceed, false);
    assert.equal(recheckAttempt({ ...ok, approvalNeeded: true, grantValid: true }).proceed, true);
    assert.equal(recheckAttempt({ ...ok, riskNow: "medium" }).proceed, false);
    assert.equal(recheckAttempt({ ...ok, riskNow: undefined }).proceed, false);
    assert.equal(recheckAttempt({ ...ok, head: undefined }).proceed, false);
  });

  it("reports a head that moved, which is a person's push to keep", () => {
    assert.equal(recheckAttempt({ ...ok, head: sha("b") }).headMoved, true);
  });
});

describe("the one active pull request", () => {
  const pull = (over = {}) => ({
    number: 10,
    headRef: "claude/issue-7-20261201-0000",
    headSha: sha("a"),
    headRepo: "owner/repo",
    author: "agent-kit[bot]",
    body: "## Issues\n\nCloses #7\n",
    ...over,
  });
  const find = (pulls, over = {}) =>
    findActiveBranch({ repo: "owner/repo", issue: 7, owners: ["agent-kit"], pulls, ...over });

  it("reuses the branch of the kit's open pull request for the issue", () => {
    const found = find([pull()]);
    assert.equal(found.status, "reuse");
    assert.equal(found.branch, "claude/issue-7-20261201-0000");
    assert.equal(found.head, sha("a"));
  });

  it("finds partial work, which says `Related to`", () => {
    assert.equal(find([pull({ body: "Related to #7\n" })]).status, "reuse");
  });

  it("opens beside nothing: none found means a new branch", () => {
    assert.equal(find([]).status, "none");
    assert.equal(find([pull({ body: "Closes #70" })]).status, "none");
    assert.equal(find([pull({ body: "see Closes #7 here" })]).status, "none");
  });

  it("refuses another author's pull request, a fork's and a bad head", () => {
    assert.equal(find([pull({ author: "someone" })]).status, "foreign");
    assert.equal(find([pull({ headRepo: "fork/repo" })]).status, "foreign");
    assert.equal(find([pull({ headSha: "abc" })]).status, "foreign");
  });

  it("takes the oldest of several and lists the rest", () => {
    const found = find([
      pull({ number: 12, headRef: "b" }),
      pull({ number: 10 }),
      pull({ number: 11, headRef: "c" }),
    ]);
    assert.equal(found.number, 10);
    assert.deepEqual(found.duplicates, [11, 12]);
  });

  it("reads an issue that is no number as an error", () => {
    for (const issue of ["", "0", "7x", undefined, -1]) {
      assert.throws(() => find([], { issue }), /issue/, String(issue));
    }
  });
});

describe("recovering saved work", () => {
  const person = { sha: sha("c"), paths: ["docs/z.md"] };
  const recover = (over = {}) =>
    planRecovery({
      checkpoint: { sha: sha("a") },
      branch: { head: sha("a"), holdsCheckpoint: true },
      humans: [],
      workPaths: ["src/c.mjs"],
      ...over,
    });

  it("starts fresh with nothing saved", () => {
    assert.equal(recover({ checkpoint: null, branch: null }).action, "start");
  });

  it("restores a checkpoint when the branch is gone", () => {
    assert.equal(recover({ branch: null }).action, "restore");
  });

  it("restarts from the revised plan when the checkpoint is missing", () => {
    const verdict = recover({ checkpoint: null });
    assert.equal(verdict.action, "restart");
    assert.match(verdict.reasons[0], /no checkpoint/);
  });

  it("asks when the checkpoint is missing and a person has committed", () => {
    assert.equal(recover({ checkpoint: null, humans: [person] }).action, "ask");
  });

  it("resumes on top of a person's commits that touch nothing it changes", () => {
    const verdict = recover({ humans: [person] });
    assert.equal(verdict.action, "resume");
    assert.deepEqual(verdict.preserve, [person.sha]);
  });

  it("asks when a person's commits touch a path the work changes", () => {
    const verdict = recover({ humans: [{ sha: sha("d"), paths: ["src/c.mjs"] }] });
    assert.equal(verdict.action, "ask");
    assert.deepEqual(verdict.conflicts, ["src/c.mjs"]);
    assert.deepEqual(verdict.preserve, [sha("d")]);
  });

  it("asks when the branch no longer holds the checkpoint", () => {
    assert.equal(recover({ branch: { head: sha("b"), holdsCheckpoint: false } }).action, "ask");
  });

  it("reads a commit by a person as one whose author is not the kit's", () => {
    const commits = [
      { sha: sha("1"), author: "agent-kit[bot]", paths: [] },
      { sha: sha("2"), author: "Dana", paths: [] },
    ];
    assert.deepEqual(
      humanCommits({ commits, owners: ["Agent-Kit"] }).map((c) => c.sha),
      [sha("2")],
    );
    assert.deepEqual(humanCommits({ commits: undefined, owners: [] }), []);
  });
});
