// The red build head, end to end through one `sweep()` over inline reads: off by default,
// a handoff when opted in and supported, and every crash point of the handoff resumed by identifier.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderHandoffNote, renderRepairLink } from "../cli/src/factory/sweep/markers.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const HEAD = "a".repeat(40);
const LIVE = "2026-12-02T11:00:00Z";
const PLAN =
  '<!-- agent-kit-plan plan=1 claim=c7 -->**Plan 1**\n```agent-kit-plan\n{\n  "plan_version": 1,\n  "risk": "low",\n  "risk_reason": "Docs only.",\n  "allowed_paths": ["docs/**"],\n  "size": "s",\n  "qa": "none",\n  "test_plan": [{ "criterion": "The page exists", "check": "manual", "how": "Open it." }]\n}\n```\n\n## Agent plan\n\nDo it.';
const marker = (c, stage, attempt, expires, released) =>
  `<!-- factory:claim v=1 engine=workflow claim=${c} stage=${stage} attempt=${attempt} run=9 expires=${expires}${released ? ` released=${released}` : ""} -->`;
const comment = (id, body) => ({ id, author: BOT, body, createdAt: "2026-12-02T08:00:00Z" });
const link = renderRepairLink({ origin: "b1", head: HEAD });
const repairBody = `${marker("r1", "ci-repair", 1, LIVE)}\n${link}\nFactory claim: ci-repair`;

const task = (labels, comments, ci = "FAILURE") => ({
  number: 7,
  title: "Issue 7",
  labels,
  comments: [
    comment(1, marker("c7", "plan", 1, "2026-12-02T07:00:00Z", "done")),
    comment(2, PLAN),
    ...comments,
  ],
  pulls: [{ number: 12, state: "OPEN", branch: "factory/7/attempt-1", ci, head: HEAD }],
});
const run = (issue, { config = {}, capabilities } = {}) =>
  sweep({
    read: { issues: [issue] },
    config,
    killSwitch: "true",
    now: "2026-12-02T10:00:00Z",
    ctx: {
      engine: { name: "workflow", identity: BOT },
      run: "1",
      nonce: (i, a) => `n${i}a${a}`,
      capabilities,
    },
  });
const kinds = (actions) =>
  actions.filter((a) => a.type !== "notice").map((a) => a.type + (a.reason ? `:${a.reason}` : ""));
const building = (...more) =>
  task(["factory:building"], [comment(3, marker("b1", "build", 1, LIVE)), ...more]);
const ON = { config: { ci_repair: { enabled: true } }, capabilities: { ciRepair: true } };

test("with nothing configured a red head still costs one Attempt and goes back to planned", () => {
  const k = kinds(run(building()));
  assert.ok(k.includes("set-state:ci-failed"));
  assert.ok(!k.includes("claim") && !k.includes("set-state:repair-handoff"));
});

test("opted in but the engine cannot run the Stage: the same bounded rebuild", () => {
  const k = kinds(run(building(), { ...ON, capabilities: {} }));
  assert.ok(k.includes("set-state:ci-failed"));
});

test("opted in and supported: repair Claim, note, deferred release, then the move", () => {
  const k = kinds(run(building(), ON));
  assert.deepEqual(k, ["claim", "comment", "release:deferred", "set-state:repair-handoff"]);
});

test("crash after the repair Claim: the next sweep writes the rest and no second Claim", () => {
  const k = kinds(run(building(comment(4, repairBody)), ON));
  assert.deepEqual(k, ["comment", "release:deferred", "set-state:repair-handoff"]);
});

test("crash after the note: the release and the move", () => {
  const k = kinds(
    run(
      building(
        comment(4, repairBody),
        comment(5, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
      ),
      ON,
    ),
  );
  assert.deepEqual(k, ["release:deferred", "set-state:repair-handoff"]);
});

test("crash after the deferred release: the label is moved, nothing rebuilds", () => {
  const issue = task(
    ["factory:building"],
    [
      comment(3, marker("b1", "build", 1, LIVE, "deferred")),
      comment(4, repairBody),
      comment(5, renderHandoffNote({ claim: "b1", repair: "r1", head: HEAD })),
    ],
  );
  assert.deepEqual(kinds(run(issue, ON)), ["set-state:repair-handoff"]);
  assert.deepEqual(kinds(run(issue)), ["set-state:repair-handoff"], "even once the switch is off");
});

test("a green head is never handed off", () => {
  const k = kinds(
    run(task(["factory:building"], [comment(3, marker("b1", "build", 1, LIVE))], "SUCCESS"), ON),
  );
  assert.ok(!k.includes("claim"));
});
