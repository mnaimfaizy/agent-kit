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
import { earlierFindings, FINDING_CAP } from "../cli/src/factory/build/findings.mjs";
import { renderIncidentRecord } from "../cli/src/factory/sweep/incident-record.mjs";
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

test("comments of the control issue that confirm no incident change no fixture's actions", () => {
  const stranger = renderIncidentRecord({ incident: "main|CI|test|x", task: 7 });
  const comments = [
    { id: 1, author: "mallory", editor: null, body: stranger, createdAt: "2026-12-02T09:59:00Z" },
    { id: 2, author: ENGINE.identity, editor: null, body: "Not a record.", createdAt: "x" },
  ];
  for (const file of fixtures) {
    const { read, config, killSwitch, now, engineStages, expect } = JSON.parse(
      readFileSync(new URL(file, DIR), "utf8"),
    );
    const actions = sweep({
      read: { ...read, incidents: { comments } },
      config,
      killSwitch: killSwitch ?? undefined,
      now,
      ctx: ctx(engineStages),
    });
    assert.deepEqual(actions, expect, file);
  }
});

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

test("a ci-failed note names checks defused and cut, at most 20, and never a bad link", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("building-with-red-ci-is-a-failed-attempt.json", DIR), "utf8"),
  );
  const read = structuredClone(fixture.read);
  const names = [
    "lint `x` @octocat",
    "two\nlines <!-- factory:claim -->",
    "n".repeat(300),
    ...Array.from({ length: 22 }, (_, i) => `c${i}`),
  ];
  Object.assign(read.issues[0].pulls[0], {
    failedChecks: names,
    url: "https://evil.example/x) [click](https://evil.example",
  });
  const [note] = sweep({ read, killSwitch: "true", now: fixture.now, ctx: ctx() });
  assert.equal(note.type, "comment");
  const lines = note.body.split("\n");
  assert.equal(lines.length, 3, "one marker line, one line of names, one line of link");
  assert.match(lines[1], /`lint 'x' @​octocat`/);
  assert.match(lines[1], /`two lines &lt;!-- factory:claim -->`/);
  assert.ok(!lines[1].includes("n".repeat(100)), "a long name is cut");
  assert.match(lines[1], /`c16`, and 5 more\.$/);
  assert.equal(lines[2], "Its checks are on pull request #9.");
  assert.ok(!note.body.includes("evil.example"));
});

test("a ci-failed note in the previous version counts as posted, and one in a later version does not", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("building-with-red-ci-is-a-failed-attempt.json", DIR), "utf8"),
  );
  const withNote = (marker) => {
    const read = structuredClone(fixture.read);
    read.issues[0].comments.push({ id: 4, author: ENGINE.identity, body: `${marker}\nnoted` });
    return sweep({ read, killSwitch: "true", now: fixture.now, ctx: ctx() });
  };
  const head = "a".repeat(40);
  assert.ok(!withNote(`<!-- factory:ci-failed head=${head} -->`).some((a) => a.type === "comment"));
  assert.ok(
    withNote(`<!-- factory:ci-failed v=2 head=${head} -->`).some((a) => a.type === "comment"),
  );
});

test("a ci-failed note fits the brief's findings cap, so its link and its count of the rest survive", () => {
  const fixture = JSON.parse(
    readFileSync(new URL("building-with-red-ci-is-a-failed-attempt.json", DIR), "utf8"),
  );
  const read = structuredClone(fixture.read);
  Object.assign(read.issues[0].pulls[0], {
    failedChecks: Array.from({ length: 20 }, (_, i) => `test (ubuntu-latest, node ${i + 2}0)`),
    url: "https://github.com/o/r/pull/9",
  });
  const [note] = sweep({ read, killSwitch: "true", now: fixture.now, ctx: ctx() });
  const text = note.body.split("\n").slice(1).join("\n");
  assert.ok(text.length <= FINDING_CAP, `the note's text is ${text.length} characters`);
  assert.match(text, /, and \d+ more\./, "the names left out are counted");
  const brief = earlierFindings([{ id: 1, author: ENGINE.identity, body: note.body }], () => true);
  assert.match(brief, /Its checks: https:\/\/github\.com\/o\/r\/pull\/9\/checks/);
  assert.doesNotMatch(brief, /…/, "the brief does not cut the note");
});

test("a review's note written in checking while a round waits is one the build's brief carries", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        "review-respond-a-review-failing-alone-in-checking-with-the-round-waiting-leaves-a-note-the-build-reads.json",
        DIR,
      ),
      "utf8",
    ),
  );
  const note = fixture.expect.find((a) => a.type === "comment");
  const brief = earlierFindings([{ id: 1, author: ENGINE.identity, body: note.body }], () => true);
  assert.match(brief, /The review Stage asked for changes/);
});
