// The Outbox entry checker (#522): a pure function over fixtures, one accept and one
// refuse per kind, including a push outside the Allowed paths and a `pr` on another
// pull request. A new surprise becomes a new fixture in scripts/fixtures/factory/outbox/.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { checkOutbox, OUTBOX_KINDS } from "../cli/src/factory/outbox/check.mjs";

const DIR = new URL("./fixtures/factory/outbox/", import.meta.url);
const read = (f) => JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
const base = read("base-context.json");
const fixtures = readdirSync(DIR)
  .filter((f) => f.endsWith(".json") && f !== "base-context.json")
  .sort()
  .map((f) => ({ file: f.replace(/\.json$/, ""), ...read(f) }));

test("the eight kinds, and nothing that writes a label, a comment, a status or a merge", () => {
  assert.deepEqual(
    [...OUTBOX_KINDS],
    ["delegate", "message", "cancel", "push", "pr", "reply", "ruling", "result"],
  );
});

test("every kind has an accept and a refuse fixture", () => {
  for (const kind of OUTBOX_KINDS) {
    const accepted = fixtures.some(
      (f) =>
        f.entries.some((e) => e.kind === kind) &&
        f.expect.accepted.length &&
        f.file.startsWith(kind),
    );
    const refused = fixtures.some((f) => f.file.startsWith(`${kind}-refuse`));
    assert.ok(accepted, `${kind} accept`);
    assert.ok(refused, `${kind} refuse`);
  }
});

for (const fixture of fixtures) {
  test(`fixture ${fixture.file}`, () => {
    const context = structuredClone({ ...base, ...(fixture.context ?? {}) });
    const entries = structuredClone(fixture.entries);
    const before = JSON.stringify({ context, entries });
    const got = checkOutbox(entries, context);
    assert.deepEqual(
      got.accepted.map((a) => a.index),
      fixture.expect.accepted,
      fixture.note,
    );
    assert.equal(got.refused.length, fixture.expect.refused.length, fixture.note);
    fixture.expect.refused.forEach((want, i) => {
      assert.equal(got.refused[i].index, want.index);
      assert.equal(got.refused[i].kind, want.kind);
      assert.ok(
        got.refused[i].reason.includes(want.reason),
        `${got.refused[i].reason} ~ ${want.reason}`,
      );
    });
    assert.equal(JSON.stringify({ context, entries }), before, "the checker changes nothing");
  });
}

test("a refusal never throws, whatever the entry holds", () => {
  const junk = [
    null,
    1,
    "x",
    [],
    {},
    { kind: 7 },
    { kind: "push", bundle: {}, base: [] },
    { kind: "ruling", evidence: "x" },
    { kind: "result", result: "done", questions: 1 },
  ];
  const got = checkOutbox(junk, structuredClone(base));
  assert.equal(got.accepted.length, 0);
  assert.equal(got.refused.length, junk.length);
});
