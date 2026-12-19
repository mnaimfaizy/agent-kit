// The merge gate over a fake tracker: the reads that become facts (a failed read
// is an unreadable fact), the actions the shell applies, the gate comment kept
// as one edited comment, the config's `merge` block, and the promise that `off`
// and `shadow` merge nothing (`on` is scripts/factory-gate-merge.static.test.mjs).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { parseGateComment, renderGateComment } from "../cli/src/factory/gate/comment.mjs";
import { mergeFromConfig } from "../cli/src/factory/gate/config.mjs";
import { attachGateFacts } from "../cli/src/factory/gate/reads.mjs";
import { renderPlanComment } from "../cli/src/factory/plan/comment.mjs";
import { runSweep } from "../cli/src/factory/sweep/shell.mjs";
import { kitBody } from "./fixtures/factory/gate/kit-body.mjs";

const BOT = "github-actions[bot]";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const H = "a".repeat(40);
const OLD = "b".repeat(40);
const NEW = "c".repeat(40);
const planFixture = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/factory/sweep/gate-shadow-with-every-fact-holding-would-merge.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const issue7 = planFixture.read.issues[0];
void renderPlanComment;

const ci = [{ name: "ci", state: "success" }];
function fakeTracker({ pullHead = H, behind = 0, fail = {}, comments = [], statuses = {} } = {}) {
  const calls = [];
  const rec = (name, ...args) => {
    calls.push([name, ...args]);
    if (fail[name]) throw new Error(`${name} refused`);
  };
  const stored = [...comments];
  return {
    calls,
    stored,
    readState: () => ({ issues: [structuredClone(issue7)], truncated: [] }),
    readHeadStatuses(shas) {
      rec("readHeadStatuses");
      return Object.fromEntries(shas.map((s) => [s, statuses[s] ?? planFixture.read.statuses[H]]));
    },
    readPull(n) {
      rec("readPull", n);
      return {
        number: n,
        state: "OPEN",
        head: pullHead,
        base: "main",
        mergeable: true,
        files: ["docs/x.md"],
        lines: 5,
        draft: false,
        body: kitBody({ head: pullHead }),
      };
    },
    readComments(n) {
      rec("readComments", n);
      return structuredClone(stored);
    },
    readFile(path, ref) {
      rec("readFile", path, ref);
      return readFileSync(new URL("../examples/factory/risk-rules.json", import.meta.url), "utf8");
    },
    readCompare(base, head) {
      rec("readCompare", base, head);
      return base === "main"
        ? { aheadBy: 1, behindBy: behind, files: [] }
        : { aheadBy: 1, behindBy: 0, files: ["README.md"] };
    },
    readRequiredContexts() {
      rec("readRequiredContexts");
      return ["ci"];
    },
    readChecks(expr) {
      rec("readChecks", expr);
      return { state: "success", contexts: ci };
    },
    postComment(n, body) {
      rec("postComment", n);
      stored.push({ id: 900, author: BOT, body });
      return { id: 900 };
    },
    editComment(id, body) {
      rec("editComment", id);
      stored.find((c) => c.id === id).body = body;
    },
    updateBranch(n, head) {
      rec("updateBranch", n, head);
    },
    writeStageCheck(sha, check) {
      rec("writeStageCheck", sha, check.context, check.description);
    },
    setState(n, from, to) {
      rec("setState", n, from, to);
    },
  };
}
const engine = { name: "workflow", identity: BOT };
const sweepOnce = (tracker, mode = "shadow") =>
  runSweep({
    tracker,
    engine,
    config: { merge: { mode } },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
  });
const names = (tracker) => tracker.calls.map((c) => c[0]);

test("a shadow sweep posts one gate comment on the pull request, and the next sweep edits nothing", () => {
  const tracker = fakeTracker();
  sweepOnce(tracker);
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "postComment"),
    [["postComment", 9]],
  );
  assert.match(tracker.stored[0].body, /Would merge at `a{40}`/);
  const writes = tracker.calls.length;
  sweepOnce(tracker);
  assert.deepEqual(
    names(tracker)
      .slice(writes)
      .filter((n) => ["postComment", "editComment", "updateBranch"].includes(n)),
    [],
  );
});

test("a changed decision edits the same comment, never a second one", () => {
  const tracker = fakeTracker({ statuses: { [H]: planFixture.read.statuses[H] } });
  sweepOnce(tracker, "off");
  assert.equal(tracker.stored.length, 1);
  sweepOnce(tracker, "shadow");
  assert.equal(tracker.stored.length, 1);
  assert.ok(names(tracker).includes("editComment"));
  assert.match(tracker.stored[0].body, /\(shadow\)/);
});

test("a behind branch is updated in shadow, with the head the gate read, and never in off", () => {
  const shadow = fakeTracker({ behind: 2 });
  sweepOnce(shadow, "shadow");
  assert.deepEqual(
    shadow.calls.filter((c) => c[0] === "updateBranch"),
    [["updateBranch", 9, H]],
  );
  assert.match(shadow.stored[0].body, /updating=1/);
  const off = fakeTracker({ behind: 2 });
  sweepOnce(off, "off");
  assert.equal(names(off).includes("updateBranch"), false);
});

test("after the update, a clean base-only head gets the three checks copied with the old head's sha7", () => {
  const marker = renderGateComment({
    mode: "shadow",
    decision: { decision: "update", tier: "low", tierReasons: [] },
    head: OLD,
    updating: true,
  });
  const ok = (sha) =>
    ["review", "qa", "security"]
      .map((s) => ({
        context: `factory/${s}`,
        state: "success",
        creator: BOT,
        description: s === "review" ? "review passed" : "passed",
      }))
      .map((c) => ({ ...c, sha }));
  const tracker = fakeTracker({
    pullHead: NEW,
    comments: [{ id: 5, author: BOT, body: marker }],
    statuses: { [OLD]: ok(OLD), [NEW]: [] },
  });
  const read = tracker.readState();
  read.issues[0].pulls[0].head = NEW;
  tracker.readState = () => structuredClone(read);
  sweepOnce(tracker);
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "writeStageCheck").map((c) => c.slice(1)),
    [
      [NEW, "factory/review", "review passed (carried from bbbbbbb)"],
      [NEW, "factory/qa", "passed (carried from bbbbbbb)"],
      [NEW, "factory/security", "passed (carried from bbbbbbb)"],
    ],
  );
  assert.match(tracker.stored.at(-1).body, /carried-from=b{40}/);
});

test("a sweep with a failing read holds on that fact instead of failing", () => {
  const tracker = fakeTracker({ fail: { readRequiredContexts: true } });
  const logs = [];
  const { results } = runSweep({
    tracker,
    engine,
    config: { merge: { mode: "shadow" } },
    killSwitch: "true",
    clock: () => NOW,
    run: "1",
    nonce: () => "n",
    log: (l) => logs.push(l),
  });
  assert.ok(results.every((r) => r.status === "done"));
  assert.match(tracker.stored[0].body, /Held: required CI unreadable/);
  assert.ok(logs.some((l) => /could not read the ruleset/.test(l)));
});

test("the facts of a task whose pull request cannot be read stay unread", () => {
  const tracker = fakeTracker({ fail: { readPull: true } });
  const read = tracker.readState();
  attachGateFacts(read, tracker, engine, () => {});
  assert.equal(read.gate.byIssue[7].pull, null);
  assert.equal(names(tracker).includes("readCompare"), false);
});

test("a hand merge is recorded as merged", () => {
  const tracker = fakeTracker();
  const read = tracker.readState();
  read.issues[0].state = "CLOSED";
  read.issues[0].pulls[0].state = "MERGED";
  tracker.readState = () => structuredClone(read);
  sweepOnce(tracker);
  assert.deepEqual(
    tracker.calls.filter((c) => c[0] === "setState"),
    [["setState", 7, "ready-to-merge", "merged"]],
  );
});

test("a gate comment reads back its marker, and a forged shape reads as none", () => {
  const body = renderGateComment({
    mode: "shadow",
    decision: { decision: "merge", head: H, tier: "low", tierReasons: [] },
    head: H,
    carriedFrom: OLD,
  });
  assert.deepEqual(parseGateComment(body), { head: H, updating: false, carriedFrom: OLD });
  assert.equal(parseGateComment("<!-- factory:gate v=1 head=zz -->"), null);
  assert.equal(parseGateComment(""), null);
});

test("merge.mode defaults to off, and a config the gate cannot read keeps it off", () => {
  assert.equal(mergeFromConfig(null).value.mode, "off");
  assert.equal(mergeFromConfig("{}").value.mode, "off");
  assert.equal(mergeFromConfig('{"merge":{"mode":"shadow"}}').value.mode, "shadow");
  assert.deepEqual(
    mergeFromConfig('{"merge":{"auto_tiers":["low","medium","high"]}}').value.auto_tiers,
    ["low", "medium"],
  );
  for (const bad of [
    "{nope",
    "[]",
    '{"merge":[]}',
    '{"merge":{"mode":"ON"}}',
    '{"merge":{"auto_tiers":"low"}}',
  ]) {
    const got = mergeFromConfig(bad);
    assert.equal(got.value.mode, "off", bad);
    assert.ok(got.problem, bad);
  }
  assert.equal(mergeFromConfig(Symbol("x")).value.mode, "off");
});

test("nothing in this slice can merge: no merge action, call or flag exists", () => {
  for (const dir of ["gate", "sweep", "tracker"]) {
    for (const f of readdirSync(new URL(`../cli/src/factory/${dir}/`, import.meta.url))) {
      const text = readFileSync(new URL(`../cli/src/factory/${dir}/${f}`, import.meta.url), "utf8");
      assert.doesNotMatch(
        text,
        /pulls\/[^"`]*\/merge|match-head-commit|pr merge|"gate-merge"|--admin/,
        f,
      );
    }
  }
});
