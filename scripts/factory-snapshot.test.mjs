// The Snapshot writer (#522): a pure function from what the engine read to the files a
// factory-mode Chief of Staff reads. Texts a person wrote sit in fences; the facts the
// engine vouches for sit in snapshot.json; a refusal comes back in it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buildSnapshot,
  MARKER_FILE,
  SNAPSHOT_FILE,
  untrustedFence,
} from "../cli/src/factory/snapshot/write.mjs";

const DIR = new URL("./fixtures/factory/snapshot/", import.meta.url);
for (const f of readdirSync(DIR)
  .filter((n) => n.endsWith(".json"))
  .sort()) {
  const fixture = JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
  test(`fixture ${f.replace(/\.json$/, "")}`, () => {
    const before = JSON.stringify(fixture.input);
    const files = buildSnapshot(fixture.input);
    assert.deepEqual(Object.keys(files).sort(), fixture.expect_files, fixture.note);
    assert.equal(JSON.stringify(fixture.input), before, "the writer changes nothing");
    const marker = JSON.parse(files[MARKER_FILE]);
    assert.equal(marker.engine, "orchestrate");
    assert.equal(marker.claim, fixture.input.task.claim);
    const facts = JSON.parse(files[SNAPSHOT_FILE]);
    assert.equal(facts.task.branch, fixture.input.task.branch);
    assert.deepEqual(
      facts.refusals.map((r) => r.kind),
      fixture.input.refusals.map((r) => r.kind),
    );
    // No person's text is in the facts file.
    assert.ok(
      !files[SNAPSHOT_FILE].includes(fixture.input.issue.body.slice(0, 20)) ||
        fixture.input.issue.body.length < 20,
    );
  });
}

test("a refusal names the Outbox file it came from", () => {
  const base = JSON.parse(
    readFileSync(new URL("a-later-sweep-with-a-refusal.json", DIR), "utf8"),
  ).input;
  const facts = JSON.parse(buildSnapshot(base)[SNAPSHOT_FILE]);
  assert.equal(facts.refusals[0].file, "003-push.json");
  const unnamed = JSON.parse(
    buildSnapshot({ ...base, refusals: [{ index: 0, kind: "push", reason: "r", sweep: 1 }] })[
      SNAPSHOT_FILE
    ],
  );
  assert.equal(unnamed.refusals[0].file, null);
});

test("a text cannot close its own fence", () => {
  const out = untrustedFence("Issue", "a\n```\nmore\n````\nb", 1000);
  const fence = /^(`+)text$/m.exec(out)[1];
  assert.ok(fence.length >= 5);
  assert.equal(out.split("\n").filter((l) => l === fence).length, 1);
});

test("an over-long text is cut and says so", () => {
  assert.match(untrustedFence("x", "y".repeat(50), 10), /cut by agent-kit at 10/);
});

test("the open threads are named in the facts and cut past the cap", () => {
  const base = JSON.parse(
    readFileSync(new URL("a-later-sweep-with-a-refusal.json", DIR), "utf8"),
  ).input;
  const threads = Array.from({ length: 45 }, (_, i) => ({
    id: `T${i}`,
    path: "a",
    line: 1,
    author: "r",
    resolved: false,
    body: "x",
  }));
  const facts = JSON.parse(buildSnapshot({ ...base, threads })[SNAPSHOT_FILE]);
  assert.equal(facts.threads.length, 40);
  assert.equal(facts.threads_cut, 5);
});
