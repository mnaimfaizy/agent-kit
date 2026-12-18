import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  LIVE_SWITCH,
  loadScenario,
  replay,
  sanitiseLog,
  scenarioNames,
} from "./ci-recovery-replay.mjs";

const statuses = (run) => run.outcomes.map((o) => o.reason ?? o.action ?? o.status);

test("every scenario is listed and replays to the same decisions twice", () => {
  assert.deepEqual(scenarioNames(), [
    "mixed-failure",
    "registry-outage",
    "simultaneous-writes",
    "stale-head",
    "unsafe-logs",
  ]);
  for (const name of scenarioNames()) {
    assert.deepEqual(replay(loadScenario(name)), replay(loadScenario(name)), name);
  }
});

test("a mixed failure repairs only the introduced error, and a duplicate delivery adds nothing", () => {
  const run = replay(loadScenario("mixed-failure"));
  assert.deepEqual(statuses(run), ["repair-code", "repair-code", "already-published"]);
  assert.deepEqual(
    run.outcomes.map((o) => o.status),
    ["decided", "replayed", "rejected"],
  );
  assert.equal(run.publications.length, 1);
});

test("a registry outage is retried once on the same head", () => {
  const run = replay(loadScenario("registry-outage"));
  assert.deepEqual(statuses(run), ["retry-job", "investigate"]);
});

test("a failure for a head the author has since replaced is rejected", () => {
  const run = replay(loadScenario("stale-head"));
  assert.deepEqual(statuses(run), ["head-moved", "stale-head", "repair-code"]);
});

test("one writer at a time: a repair waits for an implementation write to release", () => {
  const run = replay(loadScenario("simultaneous-writes"));
  assert.deepEqual(statuses(run), [
    "locked",
    "writer-busy",
    "writer-busy",
    "released",
    "repair-code",
  ]);
  assert.equal(run.publications.length, 1);
});

test("a writer that does not hold the lock cannot release it", () => {
  const scenario = loadScenario("simultaneous-writes");
  scenario.events.splice(2, 0, { id: "r0", kind: "release", writer: "conflict-resolution" });
  const run = replay(scenario);
  assert.deepEqual(statuses(run).slice(0, 4), [
    "locked",
    "writer-busy",
    "not-holder",
    "writer-busy",
  ]);
});

test("an unsafe log reaches the evidence only as plain failure lines", () => {
  const { excerpts, withheld } = sanitiseLog(loadScenario("unsafe-logs").log);
  assert.deepEqual(excerpts, ["not ok 3 - parses a pull request"]);
  assert.deepEqual(withheld, { credential: 2, instruction: 3, uncertain: 1 });
});

test("live runs stay out of ordinary tests", () => {
  const scripts = readdirSync(new URL(".", import.meta.url));
  const live = scripts.filter((f) => /^ci-recovery-replay.*live/.test(f));
  assert.deepEqual(live, ["ci-recovery-replay-live.mjs"]);
  const source = readFileSync(new URL("./ci-recovery-replay-live.mjs", import.meta.url), "utf8");
  assert.match(source, /liveEnabled\(\)/);
});

test("no fixture holds a token-shaped string", () => {
  const dir = new URL("./fixtures/ci-recovery/replay/", import.meta.url);
  for (const f of readdirSync(dir)) {
    const text = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(text, /gh[pousr]_[A-Za-z0-9]{20,}|sk-ant-|AKIA[0-9A-Z]{16}/, f);
  }
});

test("the design names the live switch and the harness the code uses", () => {
  const doc = readFileSync(new URL("../docs/design/ci-recovery.md", import.meta.url), "utf8");
  assert.ok(doc.includes(LIVE_SWITCH));
  assert.ok(doc.includes("scripts/ci-recovery-replay.mjs"));
});
