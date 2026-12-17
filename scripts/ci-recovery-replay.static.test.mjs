import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  ENGINES,
  LIVE_SWITCH,
  loadScenario,
  replay,
  replayOnEngines,
  sanitiseLog,
  scenarioNames,
} from "./ci-recovery-replay.mjs";

const statuses = (run) => run.outcomes.map((o) => o.reason ?? o.action ?? o.status);

test("every scenario replays to the same decisions on both engines", () => {
  assert.deepEqual(scenarioNames(), [
    "mixed-failure",
    "registry-outage",
    "simultaneous-writes",
    "stale-head",
    "unsafe-logs",
  ]);
  for (const name of scenarioNames()) {
    const scenario = loadScenario(name);
    assert.deepEqual(scenario.engines, ENGINES, name);
    assert.equal(replayOnEngines(scenario).length, ENGINES.length);
  }
});

test("a mixed failure repairs only the introduced error, and a duplicate delivery adds nothing", () => {
  const run = replay(loadScenario("mixed-failure"), { engine: "workflow" });
  assert.deepEqual(statuses(run), ["repair-code", "repair-code", "repair-code"]);
  assert.deepEqual(
    run.outcomes.map((o) => o.status),
    ["decided", "replayed", "decided"],
  );
  assert.equal(run.publications.length, 1);
});

test("a registry outage is retried once on the same head", () => {
  const run = replay(loadScenario("registry-outage"), { engine: "orchestrate" });
  assert.deepEqual(statuses(run), ["retry-job", "investigate"]);
});

test("a failure for a head the author has since replaced is rejected", () => {
  const run = replay(loadScenario("stale-head"), { engine: "workflow" });
  assert.deepEqual(statuses(run), ["head-moved", "stale-head", "repair-code"]);
});

test("one writer at a time: a repair waits for an implementation write to release", () => {
  const run = replay(loadScenario("simultaneous-writes"), { engine: "orchestrate" });
  assert.deepEqual(statuses(run), [
    "locked",
    "writer-busy",
    "writer-busy",
    "released",
    "repair-code",
  ]);
  assert.equal(run.publications.length, 1);
});

test("an unsafe log reaches the evidence only as plain failure lines", () => {
  const { excerpts, withheld } = sanitiseLog(loadScenario("unsafe-logs").log);
  assert.deepEqual(excerpts, ["not ok 3 - parses a pull request"]);
  assert.deepEqual(withheld, { credential: 2, instruction: 3, uncertain: 1 });
});

test("an unknown engine is refused", () => {
  assert.throws(() => replay(loadScenario("stale-head"), { engine: "other" }), /engine/);
});

test("live runs stay out of ordinary tests", () => {
  const scripts = readdirSync(new URL(".", import.meta.url));
  const live = scripts.filter((f) => /^ci-recovery-replay.*live/.test(f));
  assert.deepEqual(live, ["ci-recovery-replay-live.mjs"]);
  const source = readFileSync(new URL("./ci-recovery-replay-live.mjs", import.meta.url), "utf8");
  assert.match(source, /liveEnabled\(\)/);
  assert.ok(
    !scripts.some((f) => /live.*\.test\.mjs$/.test(f) && f.startsWith("ci-recovery-replay")),
  );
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
