// The sweep core's contract suite: each fixture in scripts/fixtures/factory/sweep/
// is one tracker read, a config, a clock and the Kill switch, and the test
// asserts the action list. A new surprise in the field becomes a new fixture,
// not a new `if` in a shell (spec #500, Testing decisions).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  parseClaim,
  releaseClaimBody,
  renderClaimMarker,
} from "../cli/src/factory/sweep/markers.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

const DIR = new URL("./fixtures/factory/sweep/", import.meta.url);
const ENGINE = { name: "workflow", identity: "github-actions[bot]" };
// A fixture's `engineStages` is the Stage list its engine declares; none means every Stage runs.
const ctx = (engineStages) => ({
  engine: engineStages ? { ...ENGINE, stages: engineStages } : ENGINE,
  run: "1001",
  nonce: (issue, attempt) => `n${issue}a${attempt}`,
});

const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort();

test("there are fixtures", () => assert.ok(fixtures.length >= 20));

for (const file of fixtures) {
  const fixture = JSON.parse(readFileSync(new URL(file, DIR), "utf8"));
  test(`${file.replace(/\.json$/, "").replaceAll("-", " ")}`, () => {
    const input = {
      read: fixture.read,
      config: fixture.config,
      killSwitch: fixture.killSwitch ?? undefined,
      now: fixture.now,
      ctx: ctx(fixture.engineStages),
    };
    const before = JSON.stringify(input);
    assert.deepEqual(sweep(input), fixture.expect, fixture.note);
    assert.equal(JSON.stringify(input), before, "the sweep must not change its input");
  });
}

test("the same read swept twice gives the same actions", () => {
  const fixture = JSON.parse(readFileSync(new URL(fixtures[0], DIR), "utf8"));
  const run = () => sweep({ read: fixture.read, killSwitch: "true", now: fixture.now, ctx: ctx() });
  assert.deepEqual(run(), run());
});

test("a Claim comment is written with a versioned marker that reads back", () => {
  const claim = {
    engine: "workflow",
    claim: "abc123",
    stage: "plan",
    attempt: 2,
    run: "77",
    expires: "2026-12-02T10:45:00Z",
  };
  const marker = renderClaimMarker(claim);
  assert.equal(
    marker,
    "<!-- factory:claim v=1 engine=workflow claim=abc123 stage=plan attempt=2 run=77 expires=2026-12-02T10:45:00Z -->",
  );
  assert.deepEqual(parseClaim(`text\n${marker}\nmore`), claim);
  const released = releaseClaimBody(marker, "expired");
  assert.deepEqual(parseClaim(released), { ...claim, released: "expired" });
  assert.equal(
    releaseClaimBody(released, "done"),
    released,
    "a released Claim is not released again",
  );
});

test("a marker value that could break out of the comment is refused", () => {
  const claim = {
    engine: "workflow",
    claim: "x --> <script>",
    stage: "plan",
    attempt: 1,
    run: "1",
    expires: "2026-12-02T10:45:00Z",
  };
  assert.throws(() => renderClaimMarker(claim), /not a plain value/);
});

test("a body without a well-formed marker has no Claim", () => {
  for (const body of [
    "",
    "<!-- factory:claim engine=workflow -->",
    "<!-- factory:claim v=1 engine=workflow claim=a stage=plan attempt=0 run=1 expires=2026-12-02T10:45:00Z -->",
    "<!-- factory:claim v=1 engine=workflow claim=a stage=plan attempt=1 run=1 expires=not-a-date -->",
  ]) {
    assert.equal(parseClaim(body), null, body);
  }
});
